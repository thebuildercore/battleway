use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::errors::BattlewayError;
use crate::events::LobbyCreated;
use crate::state::{Config, Lobby, LobbyStatus};

#[derive(Accounts)]
pub struct CreateLobby<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,

    #[account(
        init,
        payer = creator,
        space = 8 + Lobby::INIT_SPACE,
        seeds = [b"lobby", config.lobby_count.to_le_bytes().as_ref()],
        bump,
    )]
    pub lobby: Account<'info, Lobby>,

    #[account(constraint = mint.key() == config.mint @ BattlewayError::WrongMint)]
    pub mint: Account<'info, Mint>,

    #[account(
        init,
        payer = creator,
        associated_token::mint = mint,
        associated_token::authority = lobby,
    )]
    pub vault: Account<'info, TokenAccount>,

    pub associated_token_program: Program<'info, AssociatedToken>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<CreateLobby>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    let id = config.lobby_count;
    config.lobby_count = id
        .checked_add(1)
        .ok_or(BattlewayError::MathOverflow)?;

    let lobby = &mut ctx.accounts.lobby;
    lobby.id = id;
    lobby.creator = ctx.accounts.creator.key();
    lobby.mint = config.mint;
    lobby.stake_amount = config.stake_amount;
    lobby.status = LobbyStatus::Waiting;
    lobby.players = [Pubkey::default(); 5];
    lobby.joined = 0;
    lobby.bump = ctx.bumps.lobby;
    lobby.created_at = Clock::get()?.unix_timestamp;
    lobby.game = Pubkey::default();

    emit!(LobbyCreated {
        lobby: lobby.key(),
        creator: lobby.creator,
        id,
    });

    Ok(())
}
