use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::ephemeral;

pub mod constants;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod oracle;
pub mod state;

use instructions::*;

declare_id!("9wesReTBZH3HYvPKsowdCshZacyVpcmXufg6jhm4Wgg7");

#[ephemeral]
#[program]
pub mod battleway {
    use super::*;

    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        mint: Pubkey,
        fee_recipient: Pubkey,
        fee_bps: u16,
        stake_amount: u64,
    ) -> Result<()> {
        instructions::initialize_config::handler(ctx, mint, fee_recipient, fee_bps, stake_amount)
    }

    pub fn create_lobby(ctx: Context<CreateLobby>) -> Result<()> {
        instructions::create_lobby::handler(ctx)
    }

    pub fn join_lobby(ctx: Context<JoinLobby>) -> Result<()> {
        instructions::join_lobby::handler(ctx)
    }

    pub fn start_game(ctx: Context<StartGame>, interval_secs: u32) -> Result<()> {
        instructions::start_game::handler(ctx, interval_secs)
    }

    pub fn delegate_game(ctx: Context<DelegateGame>) -> Result<()> {
        instructions::delegate_game::handler(ctx)
    }

    pub fn open_window(ctx: Context<OpenWindow>) -> Result<()> {
        instructions::open_window::handler(ctx)
    }

    pub fn predict(ctx: Context<Predict>, direction: u8) -> Result<()> {
        instructions::predict::handler(ctx, direction)
    }

    pub fn lock_window(ctx: Context<LockWindow>) -> Result<()> {
        instructions::lock_window::handler(ctx)
    }

    pub fn settle_window(ctx: Context<SettleWindow>) -> Result<()> {
        instructions::settle_window::handler(ctx)
    }

    pub fn finish_timeout(ctx: Context<FinishTimeout>) -> Result<()> {
        instructions::finish_timeout::handler(ctx)
    }

    pub fn finalize_game(ctx: Context<FinalizeGame>) -> Result<()> {
        instructions::finalize_game::handler(ctx)
    }

    pub fn settle_payout<'a>(ctx: Context<'a, SettlePayout<'a>>) -> Result<()> {
        instructions::settle_payout::handler(ctx)
    }
}
