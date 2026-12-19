use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub mint: Pubkey,
    pub fee_recipient: Pubkey,
    pub stake_amount: u64,
    pub fee_bps: u16,
    pub lobby_count: u64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, PartialEq, Eq)]
pub enum LobbyStatus {
    Waiting,
    Active,
    Settled,
    Cancelled,
}

#[account]
#[derive(InitSpace)]
pub struct Lobby {
    pub id: u64,
    pub creator: Pubkey,
    pub mint: Pubkey,
    pub stake_amount: u64,
    pub status: LobbyStatus,
    pub players: [Pubkey; 5],
    pub joined: u8,
    pub bump: u8,
    pub created_at: i64,
    pub game: Pubkey,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, PartialEq, Eq, Debug)]
pub enum GameStatus {
    Created,
    Live,
    Finished,
    Settled,
}

#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Phase {
    Idle,
    Committing,
    Moving,
}

#[account]
#[derive(InitSpace)]
pub struct Game {
    pub lobby: Pubkey,
    pub status: GameStatus,
    pub phase: Phase,
    pub players: [Pubkey; 5],
    pub lives: [u8; 5],
    pub predictions: [u8; 5],
    pub winners_mask: u8,
    pub window_index: u32,
    pub interval_secs: u32,
    pub commit_deadline: i64,
    pub settle_at: i64,
    pub started_at: i64,
    pub round_ends_at: i64,
    pub open_price: i64,
    pub settle_price: i64,
    pub bump: u8,
    pub created_at: i64,
}
