import { LEVELS, MAX_HP, PLAYER_COLORS } from '../game/constants';
import type { MarketDirection, MatchPhase, PlayerState, RoomSnapshot } from '../game/types';
import { BATTLEWAY_CONFIG, shortKey } from './config';
import { DEFAULT_PUBKEY_STR } from './BattlewayClient';
import {
  DIRECTION_DOWN,
  DIRECTION_UP,
  type BattlewayGameAccount,
  type BattlewayLobbyAccount,
  type OraclePriceData,
} from './BattlewayProgramTypes';

function mapOnChainPhase(game: BattlewayGameAccount): MatchPhase {
  if (game.status === 'Finished' || game.status === 'Settled') return 'FINISHED';
  if (game.status === 'Created') return 'LOBBY';
  if (game.phase === 'Committing') return 'CANDLE_GATE';
  return 'BRAWL';
}

function mapPrediction(pred: number): MarketDirection | null {
  if (pred === DIRECTION_UP) return 'HIGHER';
  if (pred === DIRECTION_DOWN) return 'LOWER';
  return null;
}

function computeGateOutcome(
  game: BattlewayGameAccount,
  slotIndex: number,
  alive: boolean
): 'PENDING' | 'SURVIVED' | 'LIQUIDATED' {
  if (game.status === 'Finished' || game.status === 'Settled') {
    const isWinner = (game.winnersMask & (1 << slotIndex)) !== 0;
    if (isWinner) return 'SURVIVED';
    if (!alive) return 'LIQUIDATED';
    return 'LIQUIDATED';
  }
  if (!alive) return 'LIQUIDATED';
  return 'PENDING';
}

export interface LocalVisualOverrides {
  lane?: number | null;
  actionPose?: 'NONE' | 'JUMP' | 'SLIDE';
  optimisticPred?: 0 | 1 | 2;
}

/**
 * Converts a live on-chain `Game` account (plus optional `Lobby` and `OraclePriceData`)
 * into a `RoomSnapshot` consumed directly by `GameEngine.syncRoomState()`.
 */
export function mapOnChainGameToSnapshot(
  game: BattlewayGameAccount | null,
  lobby: BattlewayLobbyAccount | null,
  oraclePrice: OraclePriceData | null,
  localPlayerPubkey: string | null,
  nowSecs = Math.floor(Date.now() / 1000),
  localOverrides: LocalVisualOverrides = {}
): RoomSnapshot {
  const levelCfg = LEVELS[0]; // Level 1 = SOL/USD matching deployed MagicBlock oracle feed

  if (!game) {
    const joined = Math.min(lobby?.joined ?? 0, BATTLEWAY_CONFIG.maxPlayers);
    const players: PlayerState[] = [];
    for (let i = 0; i < joined; i++) {
      const pk = lobby?.players[i] ?? DEFAULT_PUBKEY_STR;
      if (pk === DEFAULT_PUBKEY_STR) continue;
      players.push({
        id: pk,
        name: pk === localPlayerPubkey ? `YOU (${shortKey(pk, 3)})` : shortKey(pk, 3),
        isLocal: pk === localPlayerPubkey,
        isBot: false,
        lane: i,
        targetLane: i,
        hp: MAX_HP,
        maxHp: MAX_HP,
        alive: true,
        activePowerUp: null,
        powerUpExpiresAt: 0,
        hasShield: false,
        score: 0,
        kills: 0,
        marketCall: null,
        gateOutcome: 'PENDING',
        color: PLAYER_COLORS[i % PLAYER_COLORS.length],
      });
    }
    const price = oraclePrice?.priceUsd ?? levelCfg.startPrice;
    return {
      roomId: lobby ? `lobby-${lobby.id.toString()}` : 'devnet-lobby',
      level: levelCfg.level,
      levelName: levelCfg.name,
      tickerPair: 'SOL/USD',
      phase: 'LOBBY',
      elapsedTime: 0,
      phaseTimeRemaining: 0,
      players,
      crates: [],
      hazards: [],
      projectiles: [],
      startPrice: price,
      currentPrice: price,
      gateProgress: 0,
    };
  }

  const phase = mapOnChainPhase(game);
  const openUsd =
    game.openPrice > 0n
      ? Number(game.openPrice) / 1e8
      : oraclePrice?.priceUsd ?? levelCfg.startPrice;
  const settleUsd = game.settlePrice > 0n ? Number(game.settlePrice) / 1e8 : openUsd;
  const currentUsd =
    game.phase === 'Moving' || game.phase === 'Committing'
      ? oraclePrice?.priceUsd ?? openUsd
      : settleUsd;

  let phaseTimeRemaining = 0;
  let gateProgress = 0;
  if (game.status === 'Live') {
    if (game.phase === 'Committing') {
      phaseTimeRemaining = Math.max(0, game.commitDeadline - nowSecs);
      gateProgress = Math.min(1, Math.max(0, 1 - phaseTimeRemaining / 2));
    } else if (game.phase === 'Moving') {
      phaseTimeRemaining = Math.max(0, game.settleAt - nowSecs);
      gateProgress = Math.min(
        1,
        Math.max(0, 1 - phaseTimeRemaining / Math.max(1, game.intervalSecs))
      );
    } else {
      phaseTimeRemaining = Math.max(0, game.roundEndsAt - nowSecs);
    }
  }

  const elapsedTime = game.startedAt > 0 ? Math.max(0, nowSecs - game.startedAt) : 0;

  const activeSlots: number[] = [];
  const joined = lobby?.joined ?? 0;
  if (joined > 0) {
    for (let idx = 0; idx < Math.min(joined, game.players.length); idx++) {
      if (game.players[idx] !== DEFAULT_PUBKEY_STR) activeSlots.push(idx);
    }
  } else {
    for (let idx = 0; idx < game.players.length; idx++) {
      if (game.players[idx] !== DEFAULT_PUBKEY_STR) activeSlots.push(idx);
    }
  }

  const players: PlayerState[] = activeSlots.map((idx) => {
    const pk = game.players[idx];
    const lives = game.lives[idx] ?? 0;
    const alive = lives > 0;
    const isLocal = pk === localPlayerPubkey;
    const rawPred =
      isLocal && game.predictions[idx] === 0 && localOverrides.optimisticPred
        ? localOverrides.optimisticPred
        : game.predictions[idx];
    const pred = mapPrediction(rawPred);
    const isWinner =
      (game.status === 'Finished' || game.status === 'Settled') &&
      (game.winnersMask & (1 << idx)) !== 0;

    const lane =
      isLocal && localOverrides.lane !== undefined && localOverrides.lane !== null
        ? localOverrides.lane
        : idx;
    const actionPose: 'NONE' | 'JUMP' | 'SLIDE' =
      pred === 'HIGHER'
        ? 'JUMP'
        : pred === 'LOWER'
          ? 'SLIDE'
          : isLocal && localOverrides.actionPose
            ? localOverrides.actionPose
            : 'NONE';

    return {
      id: pk,
      name: isLocal ? `YOU (${shortKey(pk, 3)})` : shortKey(pk, 3),
      isLocal,
      isBot: false,
      lane,
      targetLane: lane,
      hp: lives,
      maxHp: MAX_HP,
      alive,
      activePowerUp: null,
      powerUpExpiresAt: 0,
      hasShield: false,
      score: lives * 100 + (isWinner ? 500 : 0),
      kills: 0,
      marketCall: pred,
      gateOutcome: computeGateOutcome(game, idx, alive),
      color: PLAYER_COLORS[idx % PLAYER_COLORS.length],
      actionPose,
      actionExpiresAt: pred ? elapsedTime + 10 : 0,
    };
  });

  return {
    roomId: lobby ? `lobby-${lobby.id.toString()}` : game.lobby,
    level: levelCfg.level,
    levelName: levelCfg.name,
    tickerPair: 'SOL/USD',
    phase,
    elapsedTime,
    phaseTimeRemaining,
    players,
    crates: [],
    hazards: [],
    projectiles: [],
    startPrice: openUsd,
    currentPrice: currentUsd,
    gateProgress,
  };
}
