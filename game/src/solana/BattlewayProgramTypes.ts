/**
 * TypeScript types matching the deployed Battleway Anchor program
 * (`9wesReTBZH3HYvPKsowdCshZacyVpcmXufg6jhm4Wgg7`).
 */

export type LobbyStatusName = 'Waiting' | 'Active' | 'Settled' | 'Cancelled';
export type GameStatusName = 'Created' | 'Live' | 'Finished' | 'Settled';
export type GamePhaseName = 'Idle' | 'Committing' | 'Moving';

/** Direction encoding on-chain: 0 = none, 1 = Up (jump), 2 = Down (slide). */
export type PredictionDirection = 0 | 1 | 2;
export const DIRECTION_NONE: PredictionDirection = 0;
export const DIRECTION_UP: PredictionDirection = 1;
export const DIRECTION_DOWN: PredictionDirection = 2;

export interface BattlewayConfigAccount {
  address: string;
  admin: string;
  mint: string;
  feeRecipient: string;
  stakeAmount: bigint;
  feeBps: number;
  lobbyCount: bigint;
  bump: number;
}

export interface BattlewayLobbyAccount {
  address: string;
  id: bigint;
  creator: string;
  mint: string;
  stakeAmount: bigint;
  status: LobbyStatusName;
  players: string[]; // length 5
  joined: number;
  bump: number;
  createdAt: number; // unix seconds
  game: string; // default pubkey before start_game
}

export interface BattlewayGameAccount {
  address: string;
  lobby: string;
  status: GameStatusName;
  phase: GamePhaseName;
  players: string[]; // length 5
  lives: number[]; // length 5
  predictions: PredictionDirection[]; // length 5
  winnersMask: number;
  windowIndex: number;
  intervalSecs: number;
  commitDeadline: number; // unix seconds
  settleAt: number; // unix seconds
  startedAt: number; // unix seconds
  roundEndsAt: number; // unix seconds
  openPrice: bigint; // raw i64 (exp -8)
  settlePrice: bigint; // raw i64 (exp -8)
  bump: number;
  createdAt: number; // unix seconds
}

export interface OraclePriceData {
  feed: string;
  rawPrice: bigint;
  priceUsd: number;
  publishTime: number; // unix seconds
  postedSlot: bigint;
}

export interface DelegationStatus {
  isDelegated: boolean;
  fqdn: string | null;
  erRpcUrl: string | null;
}

export interface WalletInfo {
  connected: boolean;
  providerName: string | null;
  publicKey: string | null;
  solBalance: number;
  usdcBalance: bigint;
}

export interface OnChainTxRecord {
  label: string;
  signature: string;
  layer: 'BASE' | 'ER';
  timestamp: number;
}

export interface OnChainViewState {
  wallet: WalletInfo;
  config: BattlewayConfigAccount | null;
  lobbies: BattlewayLobbyAccount[];
  selectedLobbyId: string | null;
  selectedLobby: BattlewayLobbyAccount | null;
  game: BattlewayGameAccount | null;
  gameBaseOwner: string | null;
  delegation: DelegationStatus;
  oraclePrice: OraclePriceData | null;
  pendingAction: string | null;
  autoKeeper: boolean;
  sessionActive: boolean;
  sessionValidUntil: number | null;
  sessionSignerPubkey: string | null;
  selectedIntervalSecs: 5 | 10;
  lastError: string | null;
  lastTx: OnChainTxRecord | null;
  statusText: string;
  /** Live estimated unix timestamp in seconds synced against browser clock. */
  nowSecs: number;
}

export const BATTLEWAY_ERROR_MESSAGES: Record<number, string> = {
  6000: 'Fee bps exceeds the maximum allowed (1000).',
  6001: 'Stake amount must be greater than zero.',
  6002: 'Mint does not match config.',
  6003: 'Arithmetic overflow.',
  6004: 'Unauthorized wallet.',
  6005: 'Lobby is not waiting for players.',
  6006: 'Lobby is full (5/5).',
  6007: 'You already joined this lobby.',
  6008: 'Interval must be 5 or 10 seconds.',
  6009: 'Connected wallet is not a player in this lobby.',
  6010: 'Lobby is not ready (needs 2-5 joined players and no started game).',
  6011: 'Game already started for this lobby.',
  6012: 'Game has not started for this lobby.',
  6013: 'Oracle feed account is not SOL/USD.',
  6014: 'Oracle feed owner is not the MagicBlock oracle program.',
  6015: 'Invalid oracle feed data.',
  6016: 'Oracle price is stale or not yet posted.',
  6017: 'Oracle price must be positive.',
  6018: 'Game is not live.',
  6019: 'Game is not in the required phase.',
  6020: 'Prediction window has closed.',
  6021: 'You already predicted this window.',
  6022: 'Player has no lives left.',
  6023: 'Direction must be 1 (UP) or 2 (DOWN).',
  6024: 'Round time cap reached — call Finish Timeout.',
  6025: 'Window timing condition is not met yet.',
  6026: 'Round time cap has not been reached yet.',
  6027: 'Game is not finished yet.',
  6028: 'Game or lobby is already settled.',
  6029: 'Invalid payout accounts (requires one ATA per joined player plus fee ATA).',
};
