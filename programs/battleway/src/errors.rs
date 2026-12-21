use anchor_lang::prelude::*;

#[error_code]
pub enum BattlewayError {
    #[msg("fee bps exceeds the maximum allowed")]
    InvalidFeeBps,
    #[msg("stake amount must be greater than zero")]
    InvalidStakeAmount,
    #[msg("mint does not match config")]
    WrongMint,
    #[msg("arithmetic overflow")]
    MathOverflow,
    #[msg("unauthorized")]
    Unauthorized,
    #[msg("lobby is not waiting for players")]
    LobbyNotWaiting,
    #[msg("lobby is full")]
    LobbyFull,
    #[msg("player already joined this lobby")]
    AlreadyJoined,
    #[msg("interval must be 5 or 10 seconds")]
    InvalidInterval,
    #[msg("signer is not a player in this lobby")]
    NotAPlayer,
    #[msg("lobby is not active")]
    LobbyNotActive,
    #[msg("game already started for this lobby")]
    GameAlreadyStarted,
    #[msg("game has not started for this lobby")]
    GameNotStarted,
    #[msg("oracle feed account is not SOL/USD")]
    WrongOracleFeed,
    #[msg("oracle feed owner is not the MagicBlock oracle program")]
    WrongOracleOwner,
    #[msg("invalid oracle feed data")]
    InvalidOracleData,
    #[msg("oracle price is stale or not yet posted")]
    StaleOraclePrice,
    #[msg("oracle price must be positive")]
    InvalidOraclePrice,
    #[msg("game is not live")]
    GameNotLive,
    #[msg("game is not in the required phase")]
    WrongPhase,
    #[msg("prediction deadline has passed")]
    PredictionClosed,
    #[msg("player already predicted this window")]
    AlreadyPredicted,
    #[msg("player has no lives left")]
    NotAlive,
    #[msg("direction must be 1 (up) or 2 (down)")]
    InvalidDirection,
    #[msg("round time cap does not allow another window")]
    RoundTimeUp,
    #[msg("window timing condition is not met yet")]
    WindowNotReady,
    #[msg("round time cap has not been reached yet")]
    RoundNotOver,
    #[msg("game is not finished")]
    GameNotFinished,
    #[msg("game or lobby is already settled")]
    AlreadySettled,
    #[msg("expected one ATA per joined player in slot order plus the fee recipient ATA")]
    InvalidPayoutAccounts,
}
