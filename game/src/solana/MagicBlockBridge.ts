import { BRAWL_DURATION, GATE_DURATION, LEVELS, MAX_HP, PLAYER_COLORS } from '../game/constants';
import type {
    AttackType,
    GameCallbacks,
    MarketDirection,
    MatchPhase,
    PowerUpType,
    RoomSnapshot,
} from '../game/types';
import type {
    AnchorGateOutcome,
    AnchorMarketDirection,
    AnchorMatchPhase,
    AnchorPowerUpType,
    OnChainRoomAccount,
} from './BattlewayProgramTypes';

function mapPhase(phase: AnchorMatchPhase): MatchPhase {
    if ('brawl' in phase) return 'BRAWL';
    if ('candleGate' in phase) return 'CANDLE_GATE';
    if ('finished' in phase) return 'FINISHED';
    return 'LOBBY';
}

function mapPowerUp(pu: AnchorPowerUpType | null): PowerUpType | null {
    if (!pu) return null;
    if ('shockwave' in pu) return 'SHOCKWAVE';
    if ('shield' in pu) return 'SHIELD';
    return 'BOOST_2X';
}

function mapDirection(dir: AnchorMarketDirection | null): MarketDirection | null {
    if (!dir) return null;
    return 'higher' in dir ? 'HIGHER' : 'LOWER';
}

function mapGateOutcome(outcome: AnchorGateOutcome): 'PENDING' | 'SURVIVED' | 'LIQUIDATED' {
    if ('survived' in outcome) return 'SURVIVED';
    if ('liquidated' in outcome) return 'LIQUIDATED';
    return 'PENDING';
}

/**
 * Converts an on-chain `RoomAccount` (from Solana / MagicBlock Ephemeral Rollup)
 * into a `RoomSnapshot` that `GameEngine.syncRoomState(snapshot)` consumes directly.
 */
export function mapOnChainRoomToSnapshot(
    room: OnChainRoomAccount,
    localPlayerPubkey: string,
    nowMs = Date.now()
): RoomSnapshot {
    const phase = mapPhase(room.phase);
    const elapsedTime = room.startedAtMs > 0 ? Math.max(0, (nowMs - room.startedAtMs) / 1000) : 0;
    const levelCfg = LEVELS[Math.max(0, Math.min(LEVELS.length - 1, room.level - 1))];

    const phaseTimeRemaining =
        phase === 'LOBBY'
            ? BRAWL_DURATION
            : phase === 'BRAWL'
                ? Math.max(0, BRAWL_DURATION - elapsedTime)
                : phase === 'CANDLE_GATE'
                    ? Math.max(0, BRAWL_DURATION + GATE_DURATION - elapsedTime)
                    : 0;

    const gateProgress =
        phase === 'BRAWL' || phase === 'LOBBY'
            ? 0
            : phase === 'CANDLE_GATE'
                ? Math.min(1, Math.max(0, (elapsedTime - BRAWL_DURATION) / GATE_DURATION))
                : 1;

    return {
        roomId: room.roomId,
        level: levelCfg.level,
        levelName: levelCfg.name,
        tickerPair: levelCfg.pair,
        phase,
        elapsedTime,
        phaseTimeRemaining,
        startPrice: room.startPriceE6 / 1_000_000,
        currentPrice: room.currentPriceE6 / 1_000_000,
        gateProgress,
        crates: [],
        hazards: [],
        projectiles: [],
        players: room.players.map((p, idx) => ({
            id: p.authority,
            name: p.name,
            isLocal: p.authority === localPlayerPubkey,
            isBot: p.isBot,
            lane: p.lane,
            targetLane: p.lane,
            hp: p.hp,
            maxHp: MAX_HP,
            alive: p.alive,
            activePowerUp: mapPowerUp(p.activePowerUp),
            powerUpExpiresAt: 0,
            hasShield: p.hasShield,
            score: p.score,
            kills: p.kills,
            marketCall: mapDirection(p.marketCall),
            gateOutcome: mapGateOutcome(p.gateOutcome),
            color: PLAYER_COLORS[idx % PLAYER_COLORS.length],
        })),
    };
}

/**
 * Interface your Anchor / MagicBlock Ephemeral Rollup client implements.
 */
export interface MagicBlockSender {
    moveLane: (roomId: string, targetLane: number) => Promise<void>;
    playerAction: (roomId: string, action: 'JUMP' | 'SLIDE') => Promise<void>;
    playerAttack: (roomId: string, attackType: AttackType) => Promise<void>;
    submitMarketCall: (roomId: string, direction: MarketDirection) => Promise<void>;
    pickupCrate: (roomId: string, crateId: string) => Promise<void>;
}

/**
 * Builds `GameCallbacks` wired directly to your Solana / MagicBlock transaction sender.
 */
export function createMagicBlockCallbacks(
    roomId: string,
    sender: MagicBlockSender
): GameCallbacks {
    return {
        onLaneMove: (targetLane) => {
            void sender.moveLane(roomId, targetLane);
        },
        onPlayerAction: (action) => {
            void sender.playerAction(roomId, action);
        },
        onPlayerAttack: (attackType) => {
            void sender.playerAttack(roomId, attackType);
        },
        onMarketCall: (direction) => {
            void sender.submitMarketCall(roomId, direction);
        },
        onCratePickup: (crateId) => {
            void sender.pickupCrate(roomId, crateId);
        },
    };
}
