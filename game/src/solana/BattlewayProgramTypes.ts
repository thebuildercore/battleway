/**
 * TypeScript representations matching `solana/battleway.idl.json` (Anchor v0.30+ / MagicBlock ER).
 * Zero @solana/web3.js or @coral-xyz/anchor runtime imports required here.
 */

export type AnchorMatchPhase =
    | { lobby: Record<string, never> }
    | { brawl: Record<string, never> }
    | { candleGate: Record<string, never> }
    | { finished: Record<string, never> };

export type AnchorPowerUpType =
    | { shockwave: Record<string, never> }
    | { shield: Record<string, never> }
    | { boost2x: Record<string, never> };

export type AnchorMarketDirection =
    | { higher: Record<string, never> }
    | { lower: Record<string, never> };

export type AnchorAttackType =
    | { strike: Record<string, never> }
    | { shot: Record<string, never> };

export type AnchorPlayerAction =
    | { jump: Record<string, never> }
    | { slide: Record<string, never> };

export type AnchorGateOutcome =
    | { pending: Record<string, never> }
    | { survived: Record<string, never> }
    | { liquidated: Record<string, never> };

export interface OnChainPlayerSlot {
    authority: string; // base58 pubkey
    name: string;
    isBot: boolean;
    lane: number;
    hp: number;
    alive: boolean;
    hasShield: boolean;
    activePowerUp: AnchorPowerUpType | null;
    score: number;
    kills: number;
    marketCall: AnchorMarketDirection | null;
    gateOutcome: AnchorGateOutcome;
}

export interface OnChainRoomAccount {
    roomId: string;
    host: string;
    level: number;
    phase: AnchorMatchPhase;
    entryFeeLamports: number;
    startPriceE6: number;
    currentPriceE6: number;
    startedAtMs: number;
    players: OnChainPlayerSlot[];
}
