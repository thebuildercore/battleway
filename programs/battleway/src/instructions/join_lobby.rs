use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, TransferChecked};

use crate::constants::MAX_PLAYERS;
use crate::errors::BattlewayError;
use crate::events::PlayerJoined;
use crate::state::{Config, Lobby, LobbyStatus};

#[derive(Accounts)]
pub struct JoinLobby<'info> {
    #[account(mut)]
    pub player: Signer<'info>,

    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,

    #[account(
        mut,
        seeds = [b"lobby", lobby.id.to_le_bytes().as_ref()],
        bump = lobby.bump,
    )]
    pub lobby: Account<'info, Lobby>,

    #[account(constraint = mint.key() == config.mint @ BattlewayError::WrongMint)]
    pub mint: Account<'info, Mint>,

    #[account(
        mut,
        constraint = player_ata.mint == config.mint @ BattlewayError::WrongMint,
        constraint = player_ata.owner == player.key() @ BattlewayError::Unauthorized,
    )]
    pub player_ata: Account<'info, TokenAccount>,

    #[account(
        mut,
        associated_token::mint = mint,
        associated_token::authority = lobby,
    )]
    pub vault: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

pub fn handler(ctx: Context<JoinLobby>) -> Result<()> {
    let lobby = &mut ctx.accounts.lobby;
    let player_key = ctx.accounts.player.key();

    require!(
        lobby.status == LobbyStatus::Waiting,
        BattlewayError::LobbyNotWaiting
    );
    let joined = lobby.joined as usize;
    require!(joined < MAX_PLAYERS, BattlewayError::LobbyFull);
    require!(
        !lobby.players[..joined].contains(&player_key),
        BattlewayError::AlreadyJoined
    );

    let stake_amount = lobby.stake_amount;
    token::transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.player_ata.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.player.to_account_info(),
            },
        ),
        stake_amount,
        ctx.accounts.mint.decimals,
    )?;

    lobby.players[joined] = player_key;
    lobby.joined = (joined + 1) as u8;
    if lobby.joined as usize == MAX_PLAYERS {
        lobby.status = LobbyStatus::Active;
    }

    emit!(PlayerJoined {
        lobby: lobby.key(),
        player: player_key,
        joined: lobby.joined,
    });

    Ok(())
}
