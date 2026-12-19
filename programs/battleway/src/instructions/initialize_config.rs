use anchor_lang::prelude::*;

use crate::constants::MAX_FEE_BPS;
use crate::errors::BattlewayError;
use crate::state::Config;

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        init,
        payer = admin,
        space = 8 + Config::INIT_SPACE,
        seeds = [b"config"],
        bump
    )]
    pub config: Account<'info, Config>,

    pub system_program: Program<'info, System>,
}

pub fn handler(
    ctx: Context<InitializeConfig>,
    mint: Pubkey,
    fee_recipient: Pubkey,
    fee_bps: u16,
    stake_amount: u64,
) -> Result<()> {
    require!(fee_bps <= MAX_FEE_BPS, BattlewayError::InvalidFeeBps);
    require!(stake_amount > 0, BattlewayError::InvalidStakeAmount);

    let config = &mut ctx.accounts.config;
    config.admin = ctx.accounts.admin.key();
    config.mint = mint;
    config.fee_recipient = fee_recipient;
    config.stake_amount = stake_amount;
    config.fee_bps = fee_bps;
    config.lobby_count = 0;
    config.bump = ctx.bumps.config;

    Ok(())
}
