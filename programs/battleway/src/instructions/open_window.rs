use anchor_lang::prelude::*;

use crate::constants::{MAX_ROUND_SECS, MIN_MOVE_SECS, PREDICT_SECS};
use crate::errors::BattlewayError;
use crate::events::WindowOpened;
use crate::state::{Game, GameStatus, Phase};

#[derive(Accounts)]
pub struct OpenWindow<'info> {
    #[account(
        mut,
        seeds = [b"game", game.lobby.as_ref()],
        bump = game.bump,
    )]
    pub game: Account<'info, Game>,
}

pub fn handler(ctx: Context<OpenWindow>) -> Result<()> {
    let game = &mut ctx.accounts.game;
    let now = Clock::get()?.unix_timestamp;
    let window_index = begin_window(game, now)?;

    emit!(WindowOpened {
        game: game.key(),
        window_index,
        commit_deadline: game.commit_deadline,
    });

    Ok(())
}

/// Open the next prediction window, transitioning Created → Live on the first call.
pub(crate) fn begin_window(game: &mut Game, now: i64) -> Result<u32> {
    require!(
        matches!(game.status, GameStatus::Created | GameStatus::Live),
        BattlewayError::GameNotLive
    );
    require!(game.phase == Phase::Idle, BattlewayError::WrongPhase);

    if game.status == GameStatus::Created {
        game.started_at = now;
        game.round_ends_at = now
            .checked_add(MAX_ROUND_SECS)
            .ok_or(BattlewayError::MathOverflow)?;
        game.status = GameStatus::Live;
    }

    let window_index = game
        .window_index
        .checked_add(1)
        .ok_or(BattlewayError::MathOverflow)?;
    let commit_deadline = now
        .checked_add(PREDICT_SECS)
        .ok_or(BattlewayError::MathOverflow)?;
    // A window needs PREDICT_SECS plus at least MIN_MOVE_SECS before the round cap.
    require!(
        commit_deadline
            .checked_add(MIN_MOVE_SECS)
            .map(|deadline| deadline <= game.round_ends_at)
            .unwrap_or(false),
        BattlewayError::RoundTimeUp
    );

    game.window_index = window_index;
    game.phase = Phase::Committing;
    game.commit_deadline = commit_deadline;
    game.predictions = [0; 5];

    Ok(window_index)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn game() -> Game {
        Game {
            lobby: Pubkey::new_unique(),
            status: GameStatus::Created,
            phase: Phase::Idle,
            players: std::array::from_fn(|_| Pubkey::new_unique()),
            lives: [3; 5],
            predictions: [0; 5],
            winners_mask: 0,
            window_index: 0,
            interval_secs: 5,
            commit_deadline: 0,
            settle_at: 0,
            started_at: 0,
            round_ends_at: 0,
            open_price: 0,
            settle_price: 0,
            bump: 255,
            created_at: 0,
        }
    }

    #[test]
    fn first_open_transitions_created_to_live() {
        let mut g = game();
        let index = begin_window(&mut g, 1_000).unwrap();

        assert_eq!(index, 1);
        assert_eq!(g.window_index, 1);
        assert_eq!(g.status, GameStatus::Live);
        assert_eq!(g.phase, Phase::Committing);
        assert_eq!(g.started_at, 1_000);
        assert_eq!(g.round_ends_at, 1_060);
        assert_eq!(g.commit_deadline, 1_002);
        assert_eq!(g.predictions, [0; 5]);
    }

    #[test]
    fn later_window_keeps_round_start_and_clears_predictions() {
        let mut g = game();
        begin_window(&mut g, 1_000).unwrap();
        g.phase = Phase::Idle;
        g.predictions = [1, 2, 1, 2, 1];

        let index = begin_window(&mut g, 1_020).unwrap();

        assert_eq!(index, 2);
        assert_eq!(g.window_index, 2);
        assert_eq!(g.started_at, 1_000);
        assert_eq!(g.round_ends_at, 1_060);
        assert_eq!(g.commit_deadline, 1_022);
        assert_eq!(g.predictions, [0; 5]);
    }

    #[test]
    fn rejects_non_idle_phase() {
        let mut g = game();
        begin_window(&mut g, 1_000).unwrap();

        assert_eq!(
            begin_window(&mut g, 1_001),
            Err(error!(BattlewayError::WrongPhase))
        );
    }

    #[test]
    fn rejects_non_live_status() {
        for status in [GameStatus::Finished, GameStatus::Settled] {
            let mut g = game();
            g.status = status;
            assert_eq!(
                begin_window(&mut g, 1_000),
                Err(error!(BattlewayError::GameNotLive))
            );
        }
    }

    #[test]
    fn enforces_minimum_move_time_and_round_cap() {
        let mut g = game();
        begin_window(&mut g, 1_000).unwrap();

        // 1_055 + PREDICT_SECS(2) + MIN_MOVE_SECS(1) = 1_058 <= 1_060: allowed.
        g.phase = Phase::Idle;
        let mut at_limit = g.clone();
        assert_eq!(begin_window(&mut g, 1_056).unwrap(), 2);
        assert_eq!(
            begin_window(&mut at_limit, 1_055).unwrap(),
            2,
            "boundary now + PREDICT_SECS + MIN_MOVE_SECS == round_ends_at is allowed"
        );

        at_limit.phase = Phase::Idle;
        at_limit.predictions = [0; 5];
        assert_eq!(
            begin_window(&mut at_limit, 1_058),
            Err(error!(BattlewayError::RoundTimeUp))
        );
    }
}
