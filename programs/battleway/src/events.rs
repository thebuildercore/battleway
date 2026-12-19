use anchor_lang::prelude::*;

#[event]
pub struct LobbyCreated {
    pub lobby: Pubkey,
    pub creator: Pubkey,
    pub id: u64,
}

#[event]
pub struct PlayerJoined {
    pub lobby: Pubkey,
    pub player: Pubkey,
    pub joined: u8,
}

#[event]
pub struct GameStarted {
    pub lobby: Pubkey,
    pub game: Pubkey,
    pub interval_secs: u32,
}

#[event]
pub struct WindowOpened {
    pub game: Pubkey,
    pub window_index: u32,
    pub commit_deadline: i64,
}

#[event]
pub struct PredictionPlaced {
    pub game: Pubkey,
    pub player_index: u8,
    pub direction: u8,
}

#[event]
pub struct WindowLocked {
    pub game: Pubkey,
    pub window_index: u32,
    pub open_price: i64,
    pub settle_at: i64,
}

#[event]
pub struct WindowSettled {
    pub game: Pubkey,
    pub window_index: u32,
    pub result: u8,
    pub open_price: i64,
    pub settle_price: i64,
    pub lives: [u8; 5],
    pub eliminated_mask: u8,
}

#[event]
pub struct GameFinished {
    pub game: Pubkey,
    pub winners_mask: u8,
    pub timed_out: bool,
}

#[event]
pub struct PayoutSettled {
    pub lobby: Pubkey,
    pub winners_mask: u8,
    pub winners: u8,
    pub fee: u64,
    pub share: u64,
}
