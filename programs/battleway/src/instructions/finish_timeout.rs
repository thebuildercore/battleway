use anchor_lang::prelude::*;

use crate::errors::BattlewayError;
use crate::events::GameFinished;
use crate::state::{Game, GameStatus, Phase};

#[derive(Accounts)]
pub struct FinishTimeout<'info> {
    #[account(
        mut,
        seeds = [b"game", game.lobby.as_ref()],
        bump = game.bump,
    )]
    pub game: Account<'info, Game>,
}

pub fn handler(ctx: Context<FinishTimeout>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let game = &mut ctx.accounts.game;
    let winners_mask = apply_timeout(game, now)?;

    emit!(GameFinished {
        game: game.key(),
        winners_mask,
        timed_out: true,
    });

    Ok(())
}

/// End the round at the time cap: the player(s) with the most lives win.
/// Only valid after all opened windows are resolved (`phase == Idle`) and
/// `now >= round_ends_at`.
pub(crate) fn apply_timeout(game: &mut Game, now: i64) -> Result<u8> {
    require!(game.status == GameStatus::Live, BattlewayError::GameNotLive);
    require!(game.phase == Phase::Idle, BattlewayError::WrongPhase);
    require!(now >= game.round_ends_at, BattlewayError::RoundNotOver);

    let max_lives = game.lives.iter().copied().max().unwrap_or(0);
    let mut winners_mask = 0u8;
    if max_lives > 0 {
        for i in 0..5 {
            if game.lives[i] == max_lives {
                winners_mask |= 1u8 << i;
            }
        }
    }

    game.winners_mask = winners_mask;
    game.status = GameStatus::Finished;

    Ok(winners_mask)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn live_idle_game() -> Game {
        Game {
            lobby: Pubkey::new_unique(),
            status: GameStatus::Live,
            phase: Phase::Idle,
            players: std::array::from_fn(|_| Pubkey::new_unique()),
            lives: [3; 5],
            predictions: [0; 5],
            winners_mask: 0,
            window_index: 1,
            interval_secs: 5,
            commit_deadline: 1_002,
            settle_at: 1_007,
            started_at: 1_000,
            round_ends_at: 1_060,
            open_price: 100,
            settle_price: 100,
            bump: 255,
            created_at: 1_000,
        }
    }

    #[test]
    fn single_leader_wins() {
        let mut g = live_idle_game();
        g.lives = [1, 2, 3, 0, 1];
        let mask = apply_timeout(&mut g, 1_060).unwrap();

        assert_eq!(mask, 0b0000_0100);
        assert_eq!(g.winners_mask, 0b0000_0100);
        assert_eq!(g.status, GameStatus::Finished);
        assert_eq!(g.phase, Phase::Idle);
    }

    #[test]
    fn tied_leaders_get_mask() {
        let mut g = live_idle_game();
        g.lives = [3, 1, 1, 3, 2];
        let mask = apply_timeout(&mut g, 1_070).unwrap();

        assert_eq!(mask, 0b0000_1001);
        assert_eq!(g.winners_mask, 0b0000_1001);
        assert_eq!(g.status, GameStatus::Finished);
    }

    #[test]
    fn five_way_tie_gets_full_mask() {
        let mut g = live_idle_game();
        let mask = apply_timeout(&mut g, 1_060).unwrap();

        assert_eq!(mask, 0b0001_1111);
        assert_eq!(g.winners_mask, 0b0001_1111);
        assert_eq!(g.status, GameStatus::Finished);
    }

    #[test]
    fn all_zero_lives_finishes_with_zero_mask() {
        let mut g = live_idle_game();
        g.lives = [0; 5];
        let mask = apply_timeout(&mut g, 1_060).unwrap();

        assert_eq!(mask, 0);
        assert_eq!(g.winners_mask, 0);
        assert_eq!(g.status, GameStatus::Finished);
    }

    #[test]
    fn two_player_tie_ignores_inactive_zero_life_slots() {
        let mut g = live_idle_game();
        g.lives = [2, 2, 0, 0, 0];
        let mask = apply_timeout(&mut g, 1_060).unwrap();

        assert_eq!(mask, 0b0000_0011);
        assert_eq!(g.winners_mask, 0b0000_0011);
        assert_eq!(g.status, GameStatus::Finished);
    }

    #[test]
    fn rejects_early_timeout_wrong_phase_and_non_live() {
        let mut g = live_idle_game();
        assert_eq!(
            apply_timeout(&mut g, 1_059),
            Err(error!(BattlewayError::RoundNotOver))
        );
        assert_eq!(g.status, GameStatus::Live);
        assert_eq!(g.winners_mask, 0);

        for phase in [Phase::Committing, Phase::Moving] {
            let mut g = live_idle_game();
            g.phase = phase;
            // WrongPhase is checked before the time cap.
            assert_eq!(
                apply_timeout(&mut g, 1_000),
                Err(error!(BattlewayError::WrongPhase))
            );
            assert_eq!(g.status, GameStatus::Live);
        }

        for status in [
            GameStatus::Created,
            GameStatus::Finished,
            GameStatus::Settled,
        ] {
            let mut g = live_idle_game();
            g.status = status;
            assert_eq!(
                apply_timeout(&mut g, 1_060),
                Err(error!(BattlewayError::GameNotLive))
            );
        }
    }

    #[test]
    fn second_timeout_is_rejected() {
        let mut g = live_idle_game();
        apply_timeout(&mut g, 1_060).unwrap();
        assert_eq!(
            apply_timeout(&mut g, 1_061),
            Err(error!(BattlewayError::GameNotLive))
        );
    }
}
