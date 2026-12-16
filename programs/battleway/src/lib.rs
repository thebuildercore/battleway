use anchor_lang::prelude::*;

declare_id!("59EzMKfyRwBQbnnXr7wRPNovJ54WSAx1hxZyBu7iLx4m");

#[program]
pub mod battleway {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        msg!("Greetings from: {:?}", ctx.program_id);
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize {}
