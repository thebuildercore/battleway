/**
 * Core types for the Battleway 3D Game Engine.
 * Zero blockchain/wallet dependencies so external apps (Next.js/Solana/MagicBlock)
 * can drive or sync state cleanly via RoomSnapshot and GameCallbacks.
 */

export type MatchPhase = 'LOBBY' | 'BRAWL' | 'CANDLE_GATE' | 'FINISHED';

export type PowerUpType = 'SHOCKWAVE' | 'SHIELD' | 'BOOST_2X';

export type MarketDirection = 'HIGHER' | 'LOWER';

export type AttackType = 'STRIKE' | 'SHOT';

export interface LevelConfig {
  level: number;
  name: string;
  pair: string;
  startPrice: number;
  speed: number;
  volatility: number;
  hazardInterval: number;
  crateInterval: number;
  botAggression: number; // 0..1
  accentColor: string;
  railLeftColor: string;
  railRightColor: string;
  fogColor: string;
}

export interface ProjectileState {
  id: string;
  ownerId: string;
  lane: number;
  z: number;
  active: boolean;
  color: string;
}

export interface PlayerState {
  id: string;
  name: string;
  isLocal: boolean;
  isBot?: boolean;
  lane: number; // 0 to 4
  targetLane: number; // 0 to 4
  hp: number; // 0 to 3
  maxHp: number;
  alive: boolean;
  /** Visual/combat state */
  activePowerUp: PowerUpType | null;
  powerUpExpiresAt: number; // match time in seconds when temporary boost expires, or 0
  hasShield: boolean;
  score: number;
  kills: number;
  /** Candle Gate choice during 0:30 - 0:33 */
  marketCall: MarketDirection | null;
  /** Outcome after Candle Gate resolution */
  gateOutcome: 'PENDING' | 'SURVIVED' | 'LIQUIDATED';
  /** Neon accent color hex */
  color: string;
  /** Optional z-offset for subtle pack depth */
  zOffset?: number;
  /** Active Jump/Slide pose during Brawl */
  actionPose?: 'NONE' | 'JUMP' | 'SLIDE';
  actionExpiresAt?: number;
  /** Cooldown timestamps (match elapsed seconds) */
  strikeReadyAt?: number;
  shotReadyAt?: number;
}

export interface CrateState {
  id: string;
  lane: number;
  z: number; // distance along track (negative = ahead, 0 = player line)
  collected: boolean;
}

export interface HazardState {
  id: string;
  lane: number;
  z: number;
  active: boolean;
}

export interface RoomSnapshot {
  roomId?: string;
  level: number;
  levelName: string;
  tickerPair: string;
  phase: MatchPhase;
  /** Elapsed match time in seconds (0.0 to 33.0+) */
  elapsedTime: number;
  /** Remaining time in current phase */
  phaseTimeRemaining: number;
  players: PlayerState[];
  crates: CrateState[];
  hazards: HazardState[];
  projectiles: ProjectileState[];
  startPrice: number;
  currentPrice: number;
  /** Progress of the approaching Candle Gate (0 = far, 1 = impact at 0:33) */
  gateProgress: number;
}

export interface GameCallbacks {
  onLaneMove?: (targetLane: number) => void;
  onPlayerAction?: (action: 'JUMP' | 'SLIDE') => void;
  onPlayerHit?: (targetPlayerId: string, damage: number) => void;
  onCratePickup?: (crateId: string) => void;
  onMarketCall?: (direction: MarketDirection) => void;
  onPlayerAttack?: (attackType: AttackType) => void;
}

export interface CombatEvent {
  type:
    | 'SHOULDER_CHECK'
    | 'STRIKE_HIT'
    | 'SHOT_HIT'
    | 'STRIKE_SWING'
    | 'LASER_HIT'
    | 'SHOCKWAVE'
    | 'SHIELD_BREAK'
    | 'CRATE_PICKUP'
    | 'ELIMINATION'
    | 'GATE_PASS'
    | 'GATE_LIQUIDATE';
  playerId: string;
  targetId?: string;
  lane: number;
  powerUp?: PowerUpType;
}
