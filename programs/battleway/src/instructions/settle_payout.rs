use anchor_lang::prelude::*;
use anchor_spl::token::{self, CloseAccount, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::{ASSOCIATED_TOKEN_PROGRAM_ID, MAX_PLAYERS, MIN_PLAYERS};
use crate::errors::BattlewayError;
use crate::events::PayoutSettled;
use crate::state::{Config, Game, GameStatus, Lobby, LobbyStatus};

#[derive(Accounts)]
pub struct SettlePayout<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,

    #[account(
        mut,
        seeds = [b"lobby", lobby.id.to_le_bytes().as_ref()],
        bump = lobby.bump,
        constraint = lobby.game == game.key() @ BattlewayError::GameNotStarted,
    )]
    pub lobby: Account<'info, Lobby>,

    #[account(
        mut,
        seeds = [b"game", lobby.key().as_ref()],
        bump = game.bump,
    )]
    pub game: Account<'info, Game>,

    #[account(constraint = mint.key() == config.mint @ BattlewayError::WrongMint)]
    pub mint: Account<'info, Mint>,

    /// CHECK: Must be the lobby vault ATA; validated in the handler after status
    /// checks so a closed vault on an already-settled game reports `AlreadySettled`.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
}

/// Pay out a finished game on the base layer and close the vault.
/// `remaining_accounts` = one ATA for each joined player in slot order, then the fee recipient ATA.
pub fn handler<'info>(ctx: Context<'info, SettlePayout<'info>>) -> Result<()> {
    let plan = {
        let config = &ctx.accounts.config;
        let lobby = &ctx.accounts.lobby;
        let game = &ctx.accounts.game;

        require!(
            game.status != GameStatus::Settled && lobby.status != LobbyStatus::Settled,
            BattlewayError::AlreadySettled
        );
        require!(
            game.status == GameStatus::Finished,
            BattlewayError::GameNotFinished
        );
        require!(
            lobby.status == LobbyStatus::Active,
            BattlewayError::LobbyNotActive
        );

        let expected_vault = Pubkey::find_program_address(
            &[
                lobby.key().as_ref(),
                ctx.accounts.token_program.key().as_ref(),
                config.mint.as_ref(),
            ],
            &ASSOCIATED_TOKEN_PROGRAM_ID,
        )
        .0;
        require_keys_eq!(
            ctx.accounts.vault.key(),
            expected_vault,
            BattlewayError::InvalidPayoutAccounts
        );

        compute_payout(
            game.winners_mask,
            lobby.stake_amount,
            config.fee_bps,
            lobby.joined,
        )?
    };

    let vault_info = ctx.accounts.vault.to_account_info();
    let mint_info = ctx.accounts.mint.to_account_info();
    let lobby_info = ctx.accounts.lobby.to_account_info();
    let caller_info = ctx.accounts.caller.to_account_info();

    let config = &ctx.accounts.config;
    let lobby = &ctx.accounts.lobby;
    let mint_decimals = ctx.accounts.mint.decimals;
    let players = lobby.joined as usize;
    let remaining = ctx.remaining_accounts;
    require!(
        remaining.len() >= players + 1,
        BattlewayError::InvalidPayoutAccounts
    );

    let lobby_id = lobby.id.to_le_bytes();
    let lobby_bump = [lobby.bump];
    let seeds: &[&[u8]] = &[b"lobby", lobby_id.as_ref(), lobby_bump.as_ref()];
    let signer_seeds: &[&[&[u8]]] = &[seeds];

    for i in 0..players {
        let ata_info = &remaining[i];
        let ata = Account::<TokenAccount>::try_from(ata_info)
            .map_err(|_| error!(BattlewayError::InvalidPayoutAccounts))?;
        require_keys_eq!(ata.mint, config.mint, BattlewayError::WrongMint);
        require_keys_eq!(ata.owner, lobby.players[i], BattlewayError::Unauthorized);

        if plan.shares[i] == 0 {
            continue;
        }
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: vault_info.clone(),
                    mint: mint_info.clone(),
                    to: ata_info.clone(),
                    authority: lobby_info.clone(),
                },
                signer_seeds,
            ),
            plan.shares[i],
            mint_decimals,
        )?;
    }

    let fee_info = &remaining[players];
    let fee_ata = Account::<TokenAccount>::try_from(fee_info)
        .map_err(|_| error!(BattlewayError::InvalidPayoutAccounts))?;
    require_keys_eq!(fee_ata.mint, config.mint, BattlewayError::WrongMint);
    require_keys_eq!(
        fee_ata.owner,
        config.fee_recipient,
        BattlewayError::Unauthorized
    );

    if plan.fee_to_recipient > 0 {
        token::transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: vault_info.clone(),
                    mint: mint_info.clone(),
                    to: fee_info.clone(),
                    authority: lobby_info.clone(),
                },
                signer_seeds,
            ),
            plan.fee_to_recipient,
            mint_decimals,
        )?;
    }

    token::close_account(CpiContext::new_with_signer(
        ctx.accounts.token_program.key(),
        CloseAccount {
            account: vault_info,
            destination: caller_info,
            authority: lobby_info,
        },
        signer_seeds,
    ))?;

    ctx.accounts.game.status = GameStatus::Settled;
    ctx.accounts.lobby.status = LobbyStatus::Settled;

    emit!(PayoutSettled {
        lobby: ctx.accounts.lobby.key(),
        winners_mask: ctx.accounts.game.winners_mask,
        winners: plan.winners,
        fee: plan.fee_to_recipient,
        share: plan.share,
    });

    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct PayoutPlan {
    /// Payout per player slot; zero for non-winners.
    pub shares: [u64; 5],
    /// Total sent to the fee recipient (protocol fee + dust).
    pub fee_to_recipient: u64,
    /// Number of winning slots.
    pub winners: u8,
    /// Payout per winning slot (for events).
    pub share: u64,
}

/// Section 6 payout rules for `players` (2–5) joined players:
/// - one winner: `pot - fee`, fee = ceil(losing_pool * fee_bps / 10_000);
/// - tied leaders: `pot / N` each, remainder to the fee recipient, no fee;
/// - all eliminated: `pot / players` each (stake back), remainder to the fee recipient.
pub(crate) fn compute_payout(
    winners_mask: u8,
    stake_amount: u64,
    fee_bps: u16,
    players: u8,
) -> Result<PayoutPlan> {
    require!(
        (MIN_PLAYERS as u8..=MAX_PLAYERS as u8).contains(&players),
        BattlewayError::InvalidPayoutAccounts
    );
    let player_count = players as u64;
    let pot = stake_amount
        .checked_mul(player_count)
        .ok_or(BattlewayError::MathOverflow)?;
    let mask = winners_mask & ((1u8 << players) - 1);
    let winners = mask.count_ones() as u8;

    let mut plan = PayoutPlan {
        shares: [0; 5],
        fee_to_recipient: 0,
        winners,
        share: 0,
    };

    if winners == 0 {
        let share = pot / player_count;
        for i in 0..players as usize {
            plan.shares[i] = share;
        }
        plan.share = share;
        plan.fee_to_recipient = pot % player_count;
    } else if winners == 1 {
        let slot = mask.trailing_zeros() as usize;
        let losing_pool = pot
            .checked_sub(stake_amount)
            .ok_or(BattlewayError::MathOverflow)?;
        let numerator = (losing_pool as u128) * (fee_bps as u128);
        let fee_u128 = (numerator + 9_999) / 10_000;
        let fee = u64::try_from(fee_u128).map_err(|_| error!(BattlewayError::MathOverflow))?;
        let payout = pot.checked_sub(fee).ok_or(BattlewayError::MathOverflow)?;

        plan.shares[slot] = payout;
        plan.share = payout;
        plan.fee_to_recipient = fee;
    } else {
        let share = pot / winners as u64;
        for i in 0..players as usize {
            if mask & (1u8 << i) != 0 {
                plan.shares[i] = share;
            }
        }
        plan.share = share;
        plan.fee_to_recipient = pot % winners as u64;
    }

    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;

    const STAKE: u64 = 1_000_000;

    #[test]
    fn single_winner_gets_pot_minus_fee() {
        let plan = compute_payout(0b0000_0100, STAKE, 100, 5).unwrap();

        assert_eq!(plan.winners, 1);
        assert_eq!(plan.shares, [0, 0, 4_960_000, 0, 0]);
        assert_eq!(plan.share, 4_960_000);
        assert_eq!(plan.fee_to_recipient, 40_000);
        assert_eq!(plan.share + plan.fee_to_recipient, STAKE * 5);
    }

    #[test]
    fn single_winner_with_zero_fee() {
        let plan = compute_payout(0b0000_0001, STAKE, 0, 5).unwrap();

        assert_eq!(plan.shares, [5_000_000, 0, 0, 0, 0]);
        assert_eq!(plan.fee_to_recipient, 0);
    }

    #[test]
    fn single_winner_fee_rounds_up() {
        // pot = 5_000_005, losing_pool = 4_000_004, fee = ceil(40_000.04) = 40_001.
        let plan = compute_payout(0b0001_0000, 1_000_001, 100, 5).unwrap();

        assert_eq!(plan.shares, [0, 0, 0, 0, 4_960_004]);
        assert_eq!(plan.fee_to_recipient, 40_001);
        assert_eq!(plan.share + plan.fee_to_recipient, 5_000_005);
    }

    #[test]
    fn two_player_single_winner_uses_two_player_pot_and_fee() {
        let plan = compute_payout(0b0000_0001, STAKE, 100, 2).unwrap();

        assert_eq!(plan.winners, 1);
        assert_eq!(plan.shares, [1_990_000, 0, 0, 0, 0]);
        assert_eq!(plan.share, 1_990_000);
        assert_eq!(plan.fee_to_recipient, 10_000);
        assert_eq!(plan.share + plan.fee_to_recipient, STAKE * 2);
    }

    #[test]
    fn four_player_single_winner_uses_four_player_pot_and_fee() {
        let plan = compute_payout(0b0000_1000, STAKE, 100, 4).unwrap();

        assert_eq!(plan.winners, 1);
        assert_eq!(plan.shares, [0, 0, 0, 3_970_000, 0]);
        assert_eq!(plan.fee_to_recipient, 30_000);
        assert_eq!(plan.share + plan.fee_to_recipient, STAKE * 4);
    }

    #[test]
    fn two_way_tie_splits_pot_without_fee() {
        let plan = compute_payout(0b0000_1001, STAKE, 100, 5).unwrap();

        assert_eq!(plan.winners, 2);
        assert_eq!(plan.shares, [2_500_000, 0, 0, 2_500_000, 0]);
        assert_eq!(plan.share, 2_500_000);
        assert_eq!(plan.fee_to_recipient, 0);
    }

    #[test]
    fn three_way_tie_sends_dust_to_fee_recipient() {
        let plan = compute_payout(0b0000_0111, STAKE, 100, 5).unwrap();

        assert_eq!(plan.winners, 3);
        assert_eq!(plan.shares, [1_666_666, 1_666_666, 1_666_666, 0, 0]);
        assert_eq!(plan.fee_to_recipient, 2);
        assert_eq!(
            plan.shares.iter().sum::<u64>() + plan.fee_to_recipient,
            STAKE * 5
        );
    }

    #[test]
    fn three_player_two_way_tie_splits_entrant_pot_and_sends_dust() {
        // pot = 3_000_003; two winners get 1_500_001 each; 1 dust unit to fee recipient.
        let plan = compute_payout(0b0000_0011, 1_000_001, 100, 3).unwrap();

        assert_eq!(plan.winners, 2);
        assert_eq!(plan.shares, [1_500_001, 1_500_001, 0, 0, 0]);
        assert_eq!(plan.fee_to_recipient, 1);
        assert_eq!(
            plan.shares.iter().sum::<u64>() + plan.fee_to_recipient,
            3_000_003
        );
    }

    #[test]
    fn all_eliminated_refunds_stake_each() {
        let plan = compute_payout(0, STAKE, 100, 5).unwrap();

        assert_eq!(plan.winners, 0);
        assert_eq!(plan.shares, [STAKE; 5]);
        assert_eq!(plan.share, STAKE);
        assert_eq!(plan.fee_to_recipient, 0);
    }

    #[test]
    fn two_player_all_eliminated_refunds_only_joined_slots() {
        let plan = compute_payout(0, STAKE, 100, 2).unwrap();

        assert_eq!(plan.winners, 0);
        assert_eq!(plan.shares, [STAKE, STAKE, 0, 0, 0]);
        assert_eq!(plan.share, STAKE);
        assert_eq!(plan.fee_to_recipient, 0);
    }

    #[test]
    fn five_way_tie_splits_evenly() {
        let plan = compute_payout(0b0001_1111, STAKE, 100, 5).unwrap();

        assert_eq!(plan.winners, 5);
        assert_eq!(plan.shares, [STAKE; 5]);
        assert_eq!(plan.fee_to_recipient, 0);
    }

    #[test]
    fn ignores_winner_bits_outside_joined_slots() {
        // Slots 0 and 3 set, but only 2 players joined: only slot 0 counts.
        let plan = compute_payout(0b0000_1001, STAKE, 100, 2).unwrap();

        assert_eq!(plan.winners, 1);
        assert_eq!(plan.shares, [1_990_000, 0, 0, 0, 0]);
        assert_eq!(plan.fee_to_recipient, 10_000);
    }

    #[test]
    fn rejects_player_counts_outside_two_to_five() {
        for players in [0, 1, 6, 255] {
            assert_eq!(
                compute_payout(0b0000_0001, STAKE, 100, players),
                Err(error!(BattlewayError::InvalidPayoutAccounts))
            );
        }
    }

    #[test]
    fn rejects_pot_overflow() {
        assert_eq!(
            compute_payout(0b0000_0001, u64::MAX, 100, 5),
            Err(error!(BattlewayError::MathOverflow))
        );
    }
}
