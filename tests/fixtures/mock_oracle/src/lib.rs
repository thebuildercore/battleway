//! Local-test-only mock of the MagicBlock Pricing Oracle program.
//!
//! Loaded at the real oracle program ID in the local validator (`Anchor.toml`
//! `[[test.genesis]]`) so the SOL/USD fixture account is owned by it and tests
//! can move the price between `lock_window` and `settle_window`.
//! Never deployed to devnet/mainnet.
//!
//! Instruction data: `[0u8][price: i64 LE]`.
//! Patches `price` (offset 73) and keeps `publish_time` (offset 93) far in the
//! future (2_000_000_000) so the 10 s freshness check always passes locally.

use solana_program::{
    account_info::AccountInfo, entrypoint, entrypoint::ProgramResult, msg,
    program_error::ProgramError, pubkey::Pubkey,
};

solana_program::declare_id!("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");

/// `PriceUpdateV2` layout offsets in the fixture account data
/// (8-byte discriminator + write_authority + verification_level + price_message).
pub const PRICE_OFFSET: usize = 73;
pub const PUBLISH_TIME_OFFSET: usize = 93;
pub const FAR_FUTURE_PUBLISH_TIME: i64 = 2_000_000_000;

entrypoint!(process_instruction);

pub fn process_instruction(
    _program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    let feed = accounts.first().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if instruction_data.len() != 9 || instruction_data[0] != 0 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let price = i64::from_le_bytes(instruction_data[1..9].try_into().unwrap());
    if price <= 0 {
        return Err(ProgramError::InvalidInstructionData);
    }

    let mut data = feed.try_borrow_mut_data()?;
    if data.len() < PUBLISH_TIME_OFFSET + 8 {
        return Err(ProgramError::AccountDataTooSmall);
    }
    data[PRICE_OFFSET..PRICE_OFFSET + 8].copy_from_slice(&price.to_le_bytes());
    data[PUBLISH_TIME_OFFSET..PUBLISH_TIME_OFFSET + 8]
        .copy_from_slice(&FAR_FUTURE_PUBLISH_TIME.to_le_bytes());
    msg!("mock-oracle: price={}", price);

    Ok(())
}
