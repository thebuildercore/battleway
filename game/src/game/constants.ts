import type { LevelConfig } from './types';

export const LANE_COUNT = 5;
export const LANE_WIDTH = 2.2;
export const TRACK_WIDTH = LANE_COUNT * LANE_WIDTH + 1.0; // 12.0
export const TRACK_LENGTH = 150;

export const BRAWL_DURATION = 30.0; // 0:00 to 0:30
export const GATE_DURATION = 3.0;   // 0:30 to 0:33
export const TOTAL_MATCH_DURATION = BRAWL_DURATION + GATE_DURATION;

export const RUN_SPEED = 36; // units per second
export const MAX_HP = 3;

export const PLAYER_COLORS = [
  '#00f5d4', // Local player: Electric Cyan
  '#ff2a85', // Bot 1: Neon Magenta
  '#ffe600', // Bot 2: Cyber Gold
  '#9d4edd', // Bot 3: Synth Violet
  '#ff6b35', // Bot 4: Solar Orange
  '#38b000', // Bot 5: Acid Lime
];

export const BOT_NAMES = [
  'SOL_VIPER',
  'MEV_GHOST',
  'JUP_PULSE',
  'DRIFT_KING',
  'PYTH_ZERO',
];

export function laneToX(lane: number): number {
  const centerIndex = (LANE_COUNT - 1) / 2; // 2
  return (lane - centerIndex) * LANE_WIDTH;
}

export const LEVELS: LevelConfig[] = [
  {
    level: 1,
    name: 'SUNNY METRO',
    pair: 'SOL/USD',
    startPrice: 184.5,
    speed: 34,
    volatility: 0.42,
    hazardInterval: 2.0,
    crateInterval: 2.3,
    botAggression: 0.35,
    accentColor: '#00f5d4',
    railLeftColor: '#00d9c0',
    railRightColor: '#ff5d8f',
    fogColor: '#9fd8ff',
  },
  {
    level: 2,
    name: 'GOLDEN AVENUE',
    pair: 'ETH/USD',
    startPrice: 3420.0,
    speed: 38,
    volatility: 0.58,
    hazardInterval: 1.7,
    crateInterval: 2.1,
    botAggression: 0.5,
    accentColor: '#ffbe0b',
    railLeftColor: '#38bdf8',
    railRightColor: '#fb7185',
    fogColor: '#ffd6a5',
  },
  {
    level: 3,
    name: 'TWILIGHT CROSSING',
    pair: 'BTC/USD',
    startPrice: 96500.0,
    speed: 42,
    volatility: 0.72,
    hazardInterval: 1.45,
    crateInterval: 1.9,
    botAggression: 0.65,
    accentColor: '#ffe600',
    railLeftColor: '#72efdd',
    railRightColor: '#ff70a6',
    fogColor: '#c9a7eb',
  },
  {
    level: 4,
    name: 'SUNSET EXPRESS',
    pair: 'BONK/USD',
    startPrice: 0.042,
    speed: 46,
    volatility: 0.9,
    hazardInterval: 1.25,
    crateInterval: 1.75,
    botAggression: 0.8,
    accentColor: '#ff4d6d',
    railLeftColor: '#ff9f1c',
    railRightColor: '#ff4d6d',
    fogColor: '#ffafcc',
  },
  {
    level: 5,
    name: 'EMERALD DAWN',
    pair: 'SOL/PERP',
    startPrice: 210.0,
    speed: 50,
    volatility: 1.15,
    hazardInterval: 1.05,
    crateInterval: 1.6,
    botAggression: 0.95,
    accentColor: '#00ff88',
    railLeftColor: '#06d6a0',
    railRightColor: '#ffd166',
    fogColor: '#b7f0d6',
  },
];
