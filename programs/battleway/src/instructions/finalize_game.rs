use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::commit;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};

use crate::errors::BattlewayError;
use crate::state::{Game, GameStatus};

#[commit]
#[derive(Accounts)]
pub struct FinalizeGame<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [b"game", game.lobby.as_ref()],
        bump = game.bump,
    )]
    pub game: Account<'info, Game>,
}

/// Commit the finished game state back to the base layer and undelegate it so
/// `settle_payout` can move the vault funds.
pub fn handler(ctx: Context<FinalizeGame>) -> Result<()> {
    require!(
        ctx.accounts.game.status == GameStatus::Finished,
        BattlewayError::GameNotFinished
    );

    MagicIntentBundleBuilder::new(
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&[ctx.accounts.game.to_account_info()])
    .build_and_invoke()?;

    Ok(())
}
