use anchor_lang::prelude::*;

use crate::errors::BattlewayError;
use crate::events::WindowLocked;
use crate::oracle::read_sol_usd;
use crate::state::{Game, GameStatus, Phase};

#[derive(Accounts)]
pub struct LockWindow<'info> {
    #[account(
        mut,
        seeds = [b"game", game.lobby.as_ref()],
        bump = game.bump,
    )]
    pub game: Account<'info, Game>,

    /// CHECK: SOL/USD price feed account; key, owner, and data are validated in `read_sol_usd`.
    pub price_feed: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<LockWindow>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let open_price = read_sol_usd(&ctx.accounts.price_feed.to_account_info(), now)?;
    let game = &mut ctx.accounts.game;
    let settle_at = apply_lock(game, now, open_price)?;

    emit!(WindowLocked {
        game: game.key(),
        window_index: game.window_index,
        open_price,
        settle_at,
    });

    Ok(())
}

/// Lock the window after predictions close: store the opening price and set the
/// settle deadline (`min(now + interval_secs, round_ends_at)`).
pub(crate) fn apply_lock(game: &mut Game, now: i64, open_price: i64) -> Result<i64> {
    require!(game.status == GameStatus::Live, BattlewayError::GameNotLive);
    require!(game.phase == Phase::Committing, BattlewayError::WrongPhase);
    require!(now >= game.commit_deadline, BattlewayError::WindowNotReady);

    let settle_at = now
        .checked_add(game.interval_secs as i64)
        .ok_or(BattlewayError::MathOverflow)?
        .min(game.round_ends_at);

    game.open_price = open_price;
    game.settle_at = settle_at;
    game.phase = Phase::Moving;

    Ok(settle_at)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn live_game() -> Game {
        Game {
            lobby: Pubkey::new_unique(),
            status: GameStatus::Live,
            phase: Phase::Committing,
            players: std::array::from_fn(|_| Pubkey::new_unique()),
            lives: [3; 5],
            predictions: [0; 5],
            winners_mask: 0,
            window_index: 1,
            interval_secs: 5,
            commit_deadline: 1_002,
            settle_at: 0,
            started_at: 1_000,
            round_ends_at: 1_060,
            open_price: 0,
            settle_price: 0,
            bump: 255,
            created_at: 1_000,
        }
    }

    #[test]
    fn locks_at_or_after_deadline_and_moves_phase() {
        let mut g = live_game();
        let settle_at = apply_lock(&mut g, 1_002, 5_000).unwrap();

        assert_eq!(settle_at, 1_007);
        assert_eq!(g.open_price, 5_000);
        assert_eq!(g.settle_at, 1_007);
        assert_eq!(g.phase, Phase::Moving);
        assert_eq!(g.status, GameStatus::Live);
    }

    #[test]
    fn rejects_lock_before_commit_deadline() {
        let mut g = live_game();
        assert_eq!(
            apply_lock(&mut g, 1_001, 5_000),
            Err(error!(BattlewayError::WindowNotReady))
        );
        assert_eq!(g.phase, Phase::Committing);
        assert_eq!(g.open_price, 0);
        assert_eq!(g.settle_at, 0);
    }

    #[test]
    fn settle_at_is_capped_at_round_end() {
        let mut g = live_game();
        // 1_056 + 5 = 1_061 -> capped to 1_060.
        let settle_at = apply_lock(&mut g, 1_056, 5_000).unwrap();
        assert_eq!(settle_at, 1_060);
        assert_eq!(g.settle_at, 1_060);

        // Locking after the round cap: settle_at = cap (already due).
        let mut g = live_game();
        let settle_at = apply_lock(&mut g, 1_065, 5_000).unwrap();
        assert_eq!(settle_at, 1_060);
        assert_eq!(g.settle_at, 1_060);
    }

    #[test]
    fn uses_interval_secs_10() {
        let mut g = live_game();
        g.interval_secs = 10;
        assert_eq!(apply_lock(&mut g, 1_010, 5_000).unwrap(), 1_020);
    }

    #[test]
    fn rejects_non_live_and_wrong_phase() {
        for status in [
            GameStatus::Created,
            GameStatus::Finished,
            GameStatus::Settled,
        ] {
            let mut g = live_game();
            g.status = status;
            assert_eq!(
                apply_lock(&mut g, 1_010, 5_000),
                Err(error!(BattlewayError::GameNotLive))
            );
        }
        for phase in [Phase::Idle, Phase::Moving] {
            let mut g = live_game();
            g.phase = phase;
            assert_eq!(
                apply_lock(&mut g, 1_010, 5_000),
                Err(error!(BattlewayError::WrongPhase))
            );
        }
    }
}
