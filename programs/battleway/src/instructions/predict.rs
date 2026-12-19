use anchor_lang::prelude::*;
use session_keys::{session_auth_or, Session, SessionError, SessionTokenV2};

use crate::constants::{DIRECTION_DOWN, DIRECTION_UP};
use crate::errors::BattlewayError;
use crate::events::PredictionPlaced;
use crate::state::{Game, GameStatus, Phase};

#[derive(Accounts, Session)]
pub struct Predict<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [b"game", game.lobby.as_ref()],
        bump = game.bump,
    )]
    pub game: Account<'info, Game>,

    /// CHECK: Player wallet; matches `payer` directly or the session token authority.
    pub player: UncheckedAccount<'info>,

    #[session(signer = payer, authority = player.key())]
    pub session_token: Option<Account<'info, SessionTokenV2>>,
}

#[session_auth_or(
    ctx.accounts.player.key() == ctx.accounts.payer.key(),
    BattlewayError::Unauthorized
)]
pub fn handler(ctx: Context<Predict>, direction: u8) -> Result<()> {
    let game = &mut ctx.accounts.game;
    let now = Clock::get()?.unix_timestamp;
    let player = ctx.accounts.player.key();
    let player_index = apply_prediction(game, player, direction, now)?;

    emit!(PredictionPlaced {
        game: game.key(),
        player_index,
        direction,
    });

    Ok(())
}

/// Validate the prediction rules and store the direction, returning the player slot.
pub(crate) fn apply_prediction(
    game: &mut Game,
    player: Pubkey,
    direction: u8,
    now: i64,
) -> Result<u8> {
    let player_index = game
        .players
        .iter()
        .position(|p| *p == player)
        .ok_or(BattlewayError::NotAPlayer)?;

    require!(game.status == GameStatus::Live, BattlewayError::GameNotLive);
    require!(game.phase == Phase::Committing, BattlewayError::WrongPhase);
    require!(now < game.commit_deadline, BattlewayError::PredictionClosed);
    require!(game.lives[player_index] > 0, BattlewayError::NotAlive);
    require!(
        game.predictions[player_index] == 0,
        BattlewayError::AlreadyPredicted
    );
    require!(
        direction == DIRECTION_UP || direction == DIRECTION_DOWN,
        BattlewayError::InvalidDirection
    );

    game.predictions[player_index] = direction;
    Ok(player_index as u8)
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
            created_at: 0,
        }
    }

    #[test]
    fn stores_up_and_down_for_valid_players() {
        let mut g = live_game();
        let p0 = g.players[0];
        let p1 = g.players[1];

        assert_eq!(apply_prediction(&mut g, p0, DIRECTION_UP, 1_001).unwrap(), 0);
        assert_eq!(
            apply_prediction(&mut g, p1, DIRECTION_DOWN, 1_001).unwrap(),
            1
        );
        assert_eq!(g.predictions, [1, 2, 0, 0, 0]);
    }

    #[test]
    fn rejects_non_player() {
        let mut g = live_game();
        assert_eq!(
            apply_prediction(&mut g, Pubkey::new_unique(), DIRECTION_UP, 1_001),
            Err(error!(BattlewayError::NotAPlayer))
        );
    }

    #[test]
    fn rejects_not_live_and_wrong_phase() {
        let mut g = live_game();
        g.status = GameStatus::Created;
        let p = g.players[0];
        assert_eq!(
            apply_prediction(&mut g, p, DIRECTION_UP, 1_001),
            Err(error!(BattlewayError::GameNotLive))
        );

        let mut g = live_game();
        g.phase = Phase::Moving;
        let p = g.players[0];
        assert_eq!(
            apply_prediction(&mut g, p, DIRECTION_UP, 1_001),
            Err(error!(BattlewayError::WrongPhase))
        );
    }

    #[test]
    fn rejects_at_or_after_deadline() {
        let mut g = live_game();
        let p = g.players[0];

        assert_eq!(
            apply_prediction(&mut g, p, DIRECTION_UP, 1_002),
            Err(error!(BattlewayError::PredictionClosed))
        );
        assert_eq!(g.predictions, [0; 5]);
    }

    #[test]
    fn rejects_dead_player_and_double_prediction() {
        let mut g = live_game();
        g.lives[0] = 0;
        let p = g.players[0];
        assert_eq!(
            apply_prediction(&mut g, p, DIRECTION_UP, 1_001),
            Err(error!(BattlewayError::NotAlive))
        );

        let mut g = live_game();
        g.predictions[0] = DIRECTION_DOWN;
        let p = g.players[0];
        assert_eq!(
            apply_prediction(&mut g, p, DIRECTION_UP, 1_001),
            Err(error!(BattlewayError::AlreadyPredicted))
        );
    }

    #[test]
    fn rejects_invalid_direction() {
        let mut g = live_game();
        let p = g.players[0];

        for direction in [0, 3, 255] {
            assert_eq!(
                apply_prediction(&mut g, p, direction, 1_001),
                Err(error!(BattlewayError::InvalidDirection))
            );
        }
        assert_eq!(g.predictions, [0; 5]);
    }
}
