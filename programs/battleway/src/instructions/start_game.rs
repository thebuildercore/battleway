use anchor_lang::prelude::*;

use crate::constants::{INITIAL_LIVES, MAX_PLAYERS, MIN_PLAYERS};
use crate::errors::BattlewayError;
use crate::events::GameStarted;
use crate::state::{Game, GameStatus, Lobby, LobbyStatus, Phase};

#[derive(Accounts)]
pub struct StartGame<'info> {
    #[account(mut)]
    pub player: Signer<'info>,

    #[account(
        mut,
        seeds = [b"lobby", lobby.id.to_le_bytes().as_ref()],
        bump = lobby.bump,
    )]
    pub lobby: Account<'info, Lobby>,

    #[account(
        init,
        payer = player,
        space = 8 + Game::INIT_SPACE,
        seeds = [b"game", lobby.key().as_ref()],
        bump,
    )]
    pub game: Account<'info, Game>,

    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<StartGame>, interval_secs: u32) -> Result<()> {
    let lobby = &mut ctx.accounts.lobby;
    let player_key = ctx.accounts.player.key();
    let joined = lobby.joined as usize;

    require!(
        matches!(lobby.status, LobbyStatus::Waiting | LobbyStatus::Active)
            && (MIN_PLAYERS..=MAX_PLAYERS).contains(&joined),
        BattlewayError::LobbyNotActive
    );
    require!(
        interval_secs == 5 || interval_secs == 10,
        BattlewayError::InvalidInterval
    );
    require!(
        lobby.game == Pubkey::default(),
        BattlewayError::GameAlreadyStarted
    );
    require!(
        lobby.players[..joined].contains(&player_key),
        BattlewayError::NotAPlayer
    );

    let game = &mut ctx.accounts.game;
    game.lobby = lobby.key();
    game.status = GameStatus::Created;
    game.phase = Phase::Idle;
    game.players = lobby.players;
    game.lives = [0; MAX_PLAYERS];
    game.lives[..joined].fill(INITIAL_LIVES);
    game.predictions = [0; MAX_PLAYERS];
    game.winners_mask = 0;
    game.window_index = 0;
    game.interval_secs = interval_secs;
    game.commit_deadline = 0;
    game.settle_at = 0;
    game.started_at = 0;
    game.round_ends_at = 0;
    game.open_price = 0;
    game.settle_price = 0;
    game.bump = ctx.bumps.game;
    game.created_at = Clock::get()?.unix_timestamp;

    lobby.game = game.key();
    // Active means the lobby is closed to new joins and the game has started.
    lobby.status = LobbyStatus::Active;

    emit!(GameStarted {
        lobby: lobby.key(),
        game: game.key(),
        interval_secs,
    });

    Ok(())
}
