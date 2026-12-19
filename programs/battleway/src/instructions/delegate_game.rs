use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::delegate;
use ephemeral_rollups_sdk::cpi::DelegateConfig;

use crate::errors::BattlewayError;
use crate::state::{Lobby, LobbyStatus};

#[delegate]
#[derive(Accounts)]
pub struct DelegateGame<'info> {
    #[account(mut)]
    pub player: Signer<'info>,

    #[account(
        seeds = [b"lobby", lobby.id.to_le_bytes().as_ref()],
        bump = lobby.bump,
    )]
    pub lobby: Account<'info, Lobby>,

    /// CHECK: Game PDA to delegate; validated by seeds and lobby.game.
    #[account(
        mut,
        del,
        seeds = [b"game", lobby.key().as_ref()],
        bump,
    )]
    pub game: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<DelegateGame>) -> Result<()> {
    let lobby = &ctx.accounts.lobby;

    require!(
        lobby.status == LobbyStatus::Active,
        BattlewayError::LobbyNotActive
    );
    require!(
        lobby.game == ctx.accounts.game.key(),
        BattlewayError::GameNotStarted
    );
    require!(
        lobby.players[..lobby.joined as usize].contains(&ctx.accounts.player.key()),
        BattlewayError::NotAPlayer
    );

    ctx.accounts.delegate_game(
        &ctx.accounts.player,
        &[b"game", lobby.key().as_ref()],
        DelegateConfig::default(),
    )?;

    Ok(())
}
