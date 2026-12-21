use anchor_lang::prelude::*;

/// Maximum protocol fee, in basis points (10%).
pub const MAX_FEE_BPS: u16 = 1_000;

/// Minimum players required to start a lobby.
pub const MIN_PLAYERS: usize = 2;

/// Maximum players per lobby.
pub const MAX_PLAYERS: usize = 5;

/// Initial lives per player.
pub const INITIAL_LIVES: u8 = 3;

/// Duration of the prediction phase per window, in seconds.
pub const PREDICT_SECS: i64 = 2;

/// Hard round cap from the first `open_window`, in seconds.
pub const MAX_ROUND_SECS: i64 = 60;

/// Minimum move window duration after `lock_window`, in seconds.
pub const MIN_MOVE_SECS: i64 = 1;

/// Direction encoding for predictions and window results.
pub const DIRECTION_UP: u8 = 1;
pub const DIRECTION_DOWN: u8 = 2;
/// Result code for a void (price unchanged) window.
pub const RESULT_TIE: u8 = 0;

/// SPL Associated Token Account program.
pub const ASSOCIATED_TOKEN_PROGRAM_ID: Pubkey =
    pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
