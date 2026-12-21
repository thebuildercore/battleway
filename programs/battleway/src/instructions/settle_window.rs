use anchor_lang::prelude::*;

use crate::constants::{DIRECTION_DOWN, DIRECTION_UP, RESULT_TIE};
use crate::errors::BattlewayError;
use crate::events::{GameFinished, WindowSettled};
use crate::oracle::read_sol_usd;
use crate::state::{Game, GameStatus, Phase};

#[derive(Accounts)]
pub struct SettleWindow<'info> {
    #[account(
        mut,
        seeds = [b"game", game.lobby.as_ref()],
        bump = game.bump,
    )]
    pub game: Account<'info, Game>,

    /// CHECK: SOL/USD price feed account; key, owner, and data are validated in `read_sol_usd`.
    pub price_feed: UncheckedAccount<'info>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct SettlementOutcome {
    pub result: u8,
    pub eliminated_mask: u8,
}

pub fn handler(ctx: Context<SettleWindow>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let settle_price = read_sol_usd(&ctx.accounts.price_feed.to_account_info(), now)?;
    let game = &mut ctx.accounts.game;
    let outcome = apply_settlement(game, now, settle_price)?;

    emit!(WindowSettled {
        game: game.key(),
        window_index: game.window_index,
        result: outcome.result,
        open_price: game.open_price,
        settle_price,
        lives: game.lives,
        eliminated_mask: outcome.eliminated_mask,
    });

    if game.status == GameStatus::Finished {
        emit!(GameFinished {
            game: game.key(),
            winners_mask: game.winners_mask,
            timed_out: false,
        });
    }

    Ok(())
}

/// Resolve the moving window against `settle_price` and update lives/status.
pub(crate) fn apply_settlement(
    game: &mut Game,
    now: i64,
    settle_price: i64,
) -> Result<SettlementOutcome> {
    require!(game.status == GameStatus::Live, BattlewayError::GameNotLive);
    require!(game.phase == Phase::Moving, BattlewayError::WrongPhase);
    require!(now >= game.settle_at, BattlewayError::WindowNotReady);

    let result = if settle_price > game.open_price {
        DIRECTION_UP
    } else if settle_price < game.open_price {
        DIRECTION_DOWN
    } else {
        RESULT_TIE
    };

    let mut eliminated_mask = 0u8;
    if result != RESULT_TIE {
        for i in 0..5 {
            if game.lives[i] == 0 || game.predictions[i] == result {
                continue;
            }
            game.lives[i] -= 1;
            if game.lives[i] == 0 {
                eliminated_mask |= 1u8 << i;
            }
        }
    }

    game.settle_price = settle_price;
    game.phase = Phase::Idle;

    let mut alive = 0u8;
    let mut last_alive = 0u8;
    for i in 0..5 {
        if game.lives[i] > 0 {
            alive += 1;
            last_alive = i as u8;
        }
    }
    if alive <= 1 {
        game.winners_mask = if alive == 1 {
            1u8 << last_alive
        } else {
            0
        };
        game.status = GameStatus::Finished;
    }

    Ok(SettlementOutcome {
        result,
        eliminated_mask,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn moving_game() -> Game {
        Game {
            lobby: Pubkey::new_unique(),
            status: GameStatus::Live,
            phase: Phase::Moving,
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
            settle_price: 0,
            bump: 255,
            created_at: 1_000,
        }
    }

    #[test]
    fn up_result_keeps_correct_and_penalizes_wrong_or_missing() {
        let mut g = moving_game();
        g.predictions = [
            DIRECTION_UP,
            DIRECTION_DOWN,
            DIRECTION_UP,
            0,
            DIRECTION_DOWN,
        ];
        let out = apply_settlement(&mut g, 1_007, 101).unwrap();

        assert_eq!(out.result, DIRECTION_UP);
        assert_eq!(out.eliminated_mask, 0);
        assert_eq!(g.lives, [3, 2, 3, 2, 2]);
        assert_eq!(g.settle_price, 101);
        assert_eq!(g.phase, Phase::Idle);
        assert_eq!(g.status, GameStatus::Live);
        assert_eq!(g.winners_mask, 0);
    }

    #[test]
    fn down_result_penalizes_up_and_missing() {
        let mut g = moving_game();
        g.predictions = [
            DIRECTION_UP,
            DIRECTION_DOWN,
            0,
            DIRECTION_DOWN,
            DIRECTION_UP,
        ];
        let out = apply_settlement(&mut g, 1_007, 99).unwrap();

        assert_eq!(out.result, DIRECTION_DOWN);
        assert_eq!(out.eliminated_mask, 0);
        assert_eq!(g.lives, [2, 3, 2, 3, 2]);
        assert_eq!(g.phase, Phase::Idle);
    }

    #[test]
    fn tie_is_void_for_everyone_including_no_shows() {
        let mut g = moving_game();
        g.lives = [3, 2, 1, 3, 2];
        g.predictions = [DIRECTION_UP, DIRECTION_DOWN, 0, 0, 0];
        let out = apply_settlement(&mut g, 1_007, 100).unwrap();

        assert_eq!(out.result, RESULT_TIE);
        assert_eq!(out.eliminated_mask, 0);
        assert_eq!(g.lives, [3, 2, 1, 3, 2]);
        assert_eq!(g.settle_price, 100);
        assert_eq!(g.phase, Phase::Idle);
        assert_eq!(g.status, GameStatus::Live);
    }

    #[test]
    fn eliminates_at_zero_lives_and_skips_already_dead() {
        let mut g = moving_game();
        g.lives = [2, 1, 0, 1, 3];
        g.predictions = [
            DIRECTION_UP,
            DIRECTION_DOWN,
            DIRECTION_UP,
            0,
            DIRECTION_UP,
        ];
        let out = apply_settlement(&mut g, 1_007, 101).unwrap();

        // p1 (wrong) and p3 (missed) hit zero; dead p2 ignored; p0/p4 correct.
        assert_eq!(out.result, DIRECTION_UP);
        assert_eq!(out.eliminated_mask, 0b0000_1010);
        assert_eq!(g.lives, [2, 0, 0, 0, 3]);
        assert_eq!(g.status, GameStatus::Live);
        assert_eq!(g.winners_mask, 0);
    }

    #[test]
    fn single_survivor_sets_winners_mask_and_finishes() {
        let mut g = moving_game();
        g.lives = [1, 1, 0, 0, 2];
        g.predictions = [
            DIRECTION_UP,
            DIRECTION_DOWN,
            0,
            0,
            DIRECTION_DOWN,
        ];
        let out = apply_settlement(&mut g, 1_007, 101).unwrap();

        // p1 eliminated; p0 correct; p4 wrong loses one life (still alive).
        assert_eq!(out.result, DIRECTION_UP);
        assert_eq!(out.eliminated_mask, 0b0000_0010);
        assert_eq!(g.lives, [1, 0, 0, 0, 1]);
        assert_eq!(g.status, GameStatus::Live);
        assert_eq!(g.winners_mask, 0);

        // Next window: p4 wrong is eliminated, p0 is the sole survivor (slot 0).
        g.phase = Phase::Moving;
        g.open_price = 200;
        g.settle_at = 1_016;
        g.predictions = [DIRECTION_UP, 0, 0, 0, DIRECTION_DOWN];
        let out = apply_settlement(&mut g, 1_016, 201).unwrap();
        assert_eq!(out.result, DIRECTION_UP);
        assert_eq!(out.eliminated_mask, 0b0001_0000);
        assert_eq!(g.lives, [1, 0, 0, 0, 0]);
        assert_eq!(g.status, GameStatus::Finished);
        assert_eq!(g.phase, Phase::Idle);
        assert_eq!(g.winners_mask, 0b0000_0001);
    }

    #[test]
    fn all_eliminated_finishes_with_zero_winners_mask() {
        let mut g = moving_game();
        g.lives = [1, 1, 0, 0, 0];
        g.predictions = [DIRECTION_DOWN, 0, 0, 0, 0];
        let out = apply_settlement(&mut g, 1_007, 101).unwrap();

        assert_eq!(out.result, DIRECTION_UP);
        assert_eq!(out.eliminated_mask, 0b0000_0011);
        assert_eq!(g.lives, [0; 5]);
        assert_eq!(g.status, GameStatus::Finished);
        assert_eq!(g.phase, Phase::Idle);
        assert_eq!(g.winners_mask, 0);
    }

    #[test]
    fn two_player_game_finishes_with_sole_survivor() {
        let mut g = moving_game();
        g.lives = [1, 1, 0, 0, 0];
        g.predictions = [DIRECTION_UP, DIRECTION_DOWN, 0, 0, 0];
        let out = apply_settlement(&mut g, 1_007, 101).unwrap();

        assert_eq!(out.result, DIRECTION_UP);
        assert_eq!(out.eliminated_mask, 0b0000_0010);
        assert_eq!(g.lives, [1, 0, 0, 0, 0]);
        assert_eq!(g.status, GameStatus::Finished);
        assert_eq!(g.phase, Phase::Idle);
        assert_eq!(g.winners_mask, 0b0000_0001);
    }

    #[test]
    fn rejects_non_live_wrong_phase_and_before_settle_at() {
        let mut g = moving_game();
        assert_eq!(
            apply_settlement(&mut g, 1_006, 101),
            Err(error!(BattlewayError::WindowNotReady))
        );
        assert_eq!(g.phase, Phase::Moving);
        assert_eq!(g.settle_price, 0);

        for status in [
            GameStatus::Created,
            GameStatus::Finished,
            GameStatus::Settled,
        ] {
            let mut g = moving_game();
            g.status = status;
            assert_eq!(
                apply_settlement(&mut g, 1_010, 101),
                Err(error!(BattlewayError::GameNotLive))
            );
        }
        for phase in [Phase::Idle, Phase::Committing] {
            let mut g = moving_game();
            g.phase = phase;
            assert_eq!(
                apply_settlement(&mut g, 1_010, 101),
                Err(error!(BattlewayError::WrongPhase))
            );
        }
    }
}
