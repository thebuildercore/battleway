import { Buffer } from 'buffer';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js';
import { BATTLEWAY_CONFIG } from './config';
import {
  BATTLEWAY_ERROR_MESSAGES,
  type BattlewayConfigAccount,
  type BattlewayGameAccount,
  type BattlewayLobbyAccount,
  type DelegationStatus,
  type GamePhaseName,
  type GameStatusName,
  type LobbyStatusName,
  type OraclePriceData,
  type PredictionDirection,
} from './BattlewayProgramTypes';

// Ensure Buffer is globally available for @solana/web3.js in Vite browsers
if (typeof globalThis !== 'undefined' && !(globalThis as Record<string, unknown>).Buffer) {
  (globalThis as Record<string, unknown>).Buffer = Buffer;
}

export const PROGRAM_ID = new PublicKey(BATTLEWAY_CONFIG.programId);
export const CONFIG_PDA = new PublicKey(BATTLEWAY_CONFIG.configPda);
export const DEVNET_USDC_MINT = new PublicKey(BATTLEWAY_CONFIG.mint);
export const SOL_USD_FEED = new PublicKey(BATTLEWAY_CONFIG.solUsdFeed);
export const ORACLE_PROGRAM_ID = new PublicKey(BATTLEWAY_CONFIG.oracleProgramId);
export const DELEGATION_PROGRAM_ID = new PublicKey(BATTLEWAY_CONFIG.delegationProgramId);
export const MAGIC_PROGRAM_ID = new PublicKey(BATTLEWAY_CONFIG.magicProgramId);
export const MAGIC_CONTEXT_ID = new PublicKey(BATTLEWAY_CONFIG.magicContextId);
export const SESSION_KEYS_PROGRAM_ID = new PublicKey(BATTLEWAY_CONFIG.sessionKeysProgramId);
export const TOKEN_PROGRAM_ID = new PublicKey(BATTLEWAY_CONFIG.tokenProgramId);
export const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(BATTLEWAY_CONFIG.associatedTokenProgramId);
export const DEFAULT_PUBKEY_STR = PublicKey.default.toBase58();

// Exact Anchor 8-byte discriminators from idl/battleway.json
const IX_DISC = {
  createSessionV2: Uint8Array.from([223, 233, 108, 7, 65, 194, 235, 38]),
  createLobby: Uint8Array.from([116, 55, 74, 48, 40, 51, 135, 155]),
  joinLobby: Uint8Array.from([127, 102, 119, 190, 215, 223, 212, 159]),
  startGame: Uint8Array.from([249, 47, 252, 172, 184, 162, 245, 14]),
  delegateGame: Uint8Array.from([116, 183, 70, 107, 112, 223, 122, 210]),
  openWindow: Uint8Array.from([51, 40, 53, 181, 170, 43, 128, 168]),
  predict: Uint8Array.from([254, 114, 112, 244, 37, 49, 32, 128]),
  lockWindow: Uint8Array.from([143, 140, 250, 162, 0, 26, 153, 231]),
  settleWindow: Uint8Array.from([136, 219, 61, 205, 163, 211, 235, 31]),
  finishTimeout: Uint8Array.from([5, 201, 127, 238, 160, 159, 180, 164]),
  finalizeGame: Uint8Array.from([203, 227, 3, 167, 186, 102, 76, 10]),
  settlePayout: Uint8Array.from([245, 141, 29, 81, 209, 73, 180, 155]),
} as const;

const ACC_DISC = {
  config: Uint8Array.from([155, 12, 170, 224, 30, 250, 204, 130]),
  lobby: Uint8Array.from([167, 194, 217, 163, 92, 92, 103, 49]),
  game: Uint8Array.from([27, 90, 166, 125, 74, 100, 121, 18]),
} as const;

const LOBBY_STATUSES: LobbyStatusName[] = ['Waiting', 'Active', 'Settled', 'Cancelled'];
const GAME_STATUSES: GameStatusName[] = ['Created', 'Live', 'Finished', 'Settled'];
const GAME_PHASES: GamePhaseName[] = ['Idle', 'Committing', 'Moving'];

function hasDisc(data: Uint8Array, expected: Uint8Array): boolean {
  if (data.length < expected.length) return false;
  for (let i = 0; i < expected.length; i++) {
    if (data[i] !== expected[i]) return false;
  }
  return true;
}

function readPubkey(buf: Buffer, offset: number): string {
  return new PublicKey(buf.subarray(offset, offset + 32)).toBase58();
}

function u64LeBytes(value: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(value, 0);
  return b;
}

function base58Encode(bytes: Uint8Array): string {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) + BigInt(byte);
  }
  let encoded = '';
  while (value > 0n) {
    encoded = alphabet[Number(value % 58n)] + encoded;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte === 0) encoded = '1' + encoded;
    else break;
  }
  return encoded || '1';
}

export interface BrowserSolanaWallet {
  publicKey: PublicKey | null;
  isConnected?: boolean;
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: PublicKey }>;
  disconnect: () => Promise<void>;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
}

export function detectBrowserWallet(): { name: string; provider: BrowserSolanaWallet } | null {
  const w = window as unknown as Record<string, Record<string, unknown> | undefined>;
  const phantom = w.phantom?.solana as BrowserSolanaWallet | undefined;
  if (phantom && typeof phantom.connect === 'function') {
    return { name: 'Phantom', provider: phantom };
  }
  const solflare = w.solflare as BrowserSolanaWallet | undefined;
  if (solflare && typeof solflare.connect === 'function') {
    return { name: 'Solflare', provider: solflare };
  }
  const backpack = w.backpack as BrowserSolanaWallet | undefined;
  if (backpack && typeof backpack.connect === 'function') {
    return { name: 'Backpack', provider: backpack };
  }
  const generic = w.solana as BrowserSolanaWallet | undefined;
  if (generic && typeof generic.connect === 'function') {
    return { name: 'Solana Wallet', provider: generic };
  }
  return null;
}

export function deriveConfigPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('config')], PROGRAM_ID)[0];
}

export function deriveLobbyPda(lobbyId: bigint): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('lobby'), u64LeBytes(lobbyId)], PROGRAM_ID)[0];
}

export function deriveGamePda(lobby: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('game'), lobby.toBuffer()], PROGRAM_ID)[0];
}

export function deriveAta(mint: PublicKey, owner: PublicKey, allowOwnerOffCurve = false): PublicKey {
  if (!allowOwnerOffCurve && !PublicKey.isOnCurve(owner.toBytes())) {
    throw new Error(`Owner ${owner.toBase58()} is off-curve; set allowOwnerOffCurve = true`);
  }
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID
  )[0];
}

export function deriveVaultAta(mint: PublicKey, lobby: PublicKey): PublicKey {
  return deriveAta(mint, lobby, true);
}

export function deriveDelegationPdas(game: PublicKey): {
  bufferGame: PublicKey;
  delegationRecordGame: PublicKey;
  delegationMetadataGame: PublicKey;
} {
  const [bufferGame] = PublicKey.findProgramAddressSync(
    [Buffer.from('buffer'), game.toBuffer()],
    PROGRAM_ID
  );
  const [delegationRecordGame] = PublicKey.findProgramAddressSync(
    [Buffer.from('delegation'), game.toBuffer()],
    DELEGATION_PROGRAM_ID
  );
  const [delegationMetadataGame] = PublicKey.findProgramAddressSync(
    [Buffer.from('delegation-metadata'), game.toBuffer()],
    DELEGATION_PROGRAM_ID
  );
  return { bufferGame, delegationRecordGame, delegationMetadataGame };
}

export function deriveSessionTokenPda(
  authority: PublicKey,
  sessionSigner: PublicKey,
  targetProgram = PROGRAM_ID
): PublicKey {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from('session_token_v2'),
      targetProgram.toBuffer(),
      sessionSigner.toBuffer(),
      authority.toBuffer(),
    ],
    SESSION_KEYS_PROGRAM_ID
  )[0];
}

export function buildCreateSessionV2Ix(
  authority: PublicKey,
  sessionSigner: PublicKey,
  validUntilSecs: number
): TransactionInstruction {
  const sessionToken = deriveSessionTokenPda(authority, sessionSigner, PROGRAM_ID);
  // create_session_v2(top_up: Option<bool>, valid_until: Option<i64>, lamports: Option<u64>)
  const data = Buffer.alloc(8 + 1 + 1 + 8 + 1);
  data.set(IX_DISC.createSessionV2, 0);
  data.writeUInt8(0, 8); // top_up = None
  data.writeUInt8(1, 9); // valid_until = Some(...)
  data.writeBigInt64LE(BigInt(validUntilSecs), 10);
  data.writeUInt8(0, 18); // lamports = None

  return new TransactionInstruction({
    programId: SESSION_KEYS_PROGRAM_ID,
    keys: [
      { pubkey: sessionToken, isSigner: false, isWritable: true },
      { pubkey: sessionSigner, isSigner: true, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: true },
      { pubkey: authority, isSigner: true, isWritable: false },
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * SPL Associated Token Account `CreateIdempotent` instruction (variant = 1).
 * Avoids pulling @solana/spl-token into the Vite bundle.
 */
export function createAtaIdempotentIx(
  payer: PublicKey,
  ata: PublicKey,
  owner: PublicKey,
  mint: PublicKey
): TransactionInstruction {
  return new TransactionInstruction({
    programId: ASSOCIATED_TOKEN_PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from([1]),
  });
}

export function decodeConfigAccount(address: string, raw: Uint8Array): BattlewayConfigAccount {
  const buf = Buffer.from(raw);
  if (buf.length < 123 || !hasDisc(buf, ACC_DISC.config)) {
    throw new Error('Invalid Config account data');
  }
  return {
    address,
    admin: readPubkey(buf, 8),
    mint: readPubkey(buf, 40),
    feeRecipient: readPubkey(buf, 72),
    stakeAmount: buf.readBigUInt64LE(104),
    feeBps: buf.readUInt16LE(112),
    lobbyCount: buf.readBigUInt64LE(114),
    bump: buf.readUInt8(122),
  };
}

export function decodeLobbyAccount(address: string, raw: Uint8Array): BattlewayLobbyAccount {
  const buf = Buffer.from(raw);
  if (buf.length < 291 || !hasDisc(buf, ACC_DISC.lobby)) {
    throw new Error('Invalid Lobby account data');
  }
  const players: string[] = [];
  for (let i = 0; i < 5; i++) {
    players.push(readPubkey(buf, 89 + i * 32));
  }
  const statusIdx = buf.readUInt8(88);
  return {
    address,
    id: buf.readBigUInt64LE(8),
    creator: readPubkey(buf, 16),
    mint: readPubkey(buf, 48),
    stakeAmount: buf.readBigUInt64LE(80),
    status: LOBBY_STATUSES[statusIdx] ?? 'Waiting',
    players,
    joined: buf.readUInt8(249),
    bump: buf.readUInt8(250),
    createdAt: Number(buf.readBigInt64LE(251)),
    game: readPubkey(buf, 259),
  };
}

export function decodeGameAccount(address: string, raw: Uint8Array): BattlewayGameAccount {
  const buf = Buffer.from(raw);
  if (buf.length < 278 || !hasDisc(buf, ACC_DISC.game)) {
    throw new Error('Invalid Game account data');
  }
  const players: string[] = [];
  for (let i = 0; i < 5; i++) {
    players.push(readPubkey(buf, 42 + i * 32));
  }
  const lives: number[] = [];
  const predictions: PredictionDirection[] = [];
  for (let i = 0; i < 5; i++) {
    lives.push(buf.readUInt8(202 + i));
    const pred = buf.readUInt8(207 + i);
    predictions.push(pred === 1 || pred === 2 ? pred : 0);
  }
  return {
    address,
    lobby: readPubkey(buf, 8),
    status: GAME_STATUSES[buf.readUInt8(40)] ?? 'Created',
    phase: GAME_PHASES[buf.readUInt8(41)] ?? 'Idle',
    players,
    lives,
    predictions,
    winnersMask: buf.readUInt8(212),
    windowIndex: buf.readUInt32LE(213),
    intervalSecs: buf.readUInt32LE(217),
    commitDeadline: Number(buf.readBigInt64LE(221)),
    settleAt: Number(buf.readBigInt64LE(229)),
    startedAt: Number(buf.readBigInt64LE(237)),
    roundEndsAt: Number(buf.readBigInt64LE(245)),
    openPrice: buf.readBigInt64LE(253),
    settlePrice: buf.readBigInt64LE(261),
    bump: buf.readUInt8(269),
    createdAt: Number(buf.readBigInt64LE(270)),
  };
}

/**
 * Decodes MagicBlock Pricing Oracle SOL/USD feed (PriceUpdateV2-compatible layout, exp -8).
 */
export function decodeSolUsdFeed(raw: Uint8Array): OraclePriceData | null {
  const buf = Buffer.from(raw);
  if (buf.length < 133) return null;
  const verificationTag = buf.readUInt8(40);
  const priceOffset = verificationTag === 1 ? 8 + 32 + 1 + 32 : 8 + 32 + 2 + 32;
  if (buf.length < priceOffset + 52) return null;

  const rawPrice = buf.readBigInt64LE(priceOffset);
  if (rawPrice <= 0n) return null;

  const publishTime = Number(buf.readBigInt64LE(priceOffset + 20));
  const postedSlot = buf.readBigUInt64LE(priceOffset + 52);

  return {
    feed: BATTLEWAY_CONFIG.solUsdFeed,
    rawPrice,
    priceUsd: Number(rawPrice) / 10 ** Math.abs(BATTLEWAY_CONFIG.solUsdExponent),
    publishTime,
    postedSlot,
  };
}

export function buildCreateLobbyIx(
  creator: PublicKey,
  lobbyId: bigint,
  mint = DEVNET_USDC_MINT
): TransactionInstruction {
  const lobby = deriveLobbyPda(lobbyId);
  const vault = deriveVaultAta(mint, lobby);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: creator, isSigner: true, isWritable: true },
      { pubkey: CONFIG_PDA, isSigner: false, isWritable: true },
      { pubkey: lobby, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: ASSOCIATED_TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(IX_DISC.createLobby),
  });
}

export function buildJoinLobbyIx(
  player: PublicKey,
  lobby: PublicKey,
  mint = DEVNET_USDC_MINT
): TransactionInstruction {
  const playerAta = deriveAta(mint, player);
  const vault = deriveVaultAta(mint, lobby);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: player, isSigner: true, isWritable: true },
      { pubkey: CONFIG_PDA, isSigner: false, isWritable: false },
      { pubkey: lobby, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: playerAta, isSigner: false, isWritable: true },
      { pubkey: vault, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(IX_DISC.joinLobby),
  });
}

export function buildStartGameIx(
  player: PublicKey,
  lobby: PublicKey,
  intervalSecs: 5 | 10
): TransactionInstruction {
  const game = deriveGamePda(lobby);
  const data = Buffer.alloc(12);
  data.set(IX_DISC.startGame, 0);
  data.writeUInt32LE(intervalSecs, 8);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: player, isSigner: true, isWritable: true },
      { pubkey: lobby, isSigner: false, isWritable: true },
      { pubkey: game, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export function buildDelegateGameIx(player: PublicKey, lobby: PublicKey): TransactionInstruction {
  const game = deriveGamePda(lobby);
  const { bufferGame, delegationRecordGame, delegationMetadataGame } = deriveDelegationPdas(game);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: player, isSigner: true, isWritable: true },
      { pubkey: lobby, isSigner: false, isWritable: false },
      { pubkey: bufferGame, isSigner: false, isWritable: true },
      { pubkey: delegationRecordGame, isSigner: false, isWritable: true },
      { pubkey: delegationMetadataGame, isSigner: false, isWritable: true },
      { pubkey: game, isSigner: false, isWritable: true },
      { pubkey: PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: DELEGATION_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(IX_DISC.delegateGame),
  });
}

export function buildOpenWindowIx(game: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [{ pubkey: game, isSigner: false, isWritable: true }],
    data: Buffer.from(IX_DISC.openWindow),
  });
}

/**
 * `predict`: pass `sessionToken` PDA when `payer` is an ephemeral session signer,
 * or omit it to use the player's wallet directly (`session_token = PROGRAM_ID` placeholder).
 */
export function buildPredictIx(
  payer: PublicKey,
  playerWallet: PublicKey,
  game: PublicKey,
  direction: 1 | 2,
  sessionToken?: PublicKey | null
): TransactionInstruction {
  const data = Buffer.alloc(9);
  data.set(IX_DISC.predict, 0);
  data.writeUInt8(direction, 8);
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: game, isSigner: false, isWritable: true },
      { pubkey: playerWallet, isSigner: false, isWritable: false },
      { pubkey: sessionToken ?? PROGRAM_ID, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export function buildLockWindowIx(game: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: game, isSigner: false, isWritable: true },
      { pubkey: SOL_USD_FEED, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(IX_DISC.lockWindow),
  });
}

export function buildSettleWindowIx(game: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: game, isSigner: false, isWritable: true },
      { pubkey: SOL_USD_FEED, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(IX_DISC.settleWindow),
  });
}

export function buildFinishTimeoutIx(game: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [{ pubkey: game, isSigner: false, isWritable: true }],
    data: Buffer.from(IX_DISC.finishTimeout),
  });
}

export function buildFinalizeGameIx(payer: PublicKey, game: PublicKey): TransactionInstruction {
  return new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: game, isSigner: false, isWritable: true },
      { pubkey: MAGIC_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: MAGIC_CONTEXT_ID, isSigner: false, isWritable: true },
    ],
    data: Buffer.from(IX_DISC.finalizeGame),
  });
}

export function buildSettlePayoutIx(
  caller: PublicKey,
  lobby: BattlewayLobbyAccount,
  config: BattlewayConfigAccount
): { ix: TransactionInstruction; ensureAtas: TransactionInstruction[] } {
  const lobbyPk = new PublicKey(lobby.address);
  const gamePk = deriveGamePda(lobbyPk);
  const mintPk = new PublicKey(config.mint);
  const vaultPk = deriveVaultAta(mintPk, lobbyPk);

  const ensureAtas: TransactionInstruction[] = [];
  const joined = Math.max(0, Math.min(lobby.joined, lobby.players.length));
  const remainingKeys = lobby.players.slice(0, joined).map((p) => {
    const owner = new PublicKey(p);
    const ata = deriveAta(mintPk, owner);
    ensureAtas.push(createAtaIdempotentIx(caller, ata, owner, mintPk));
    return { pubkey: ata, isSigner: false, isWritable: true };
  });

  const feeOwner = new PublicKey(config.feeRecipient);
  const feeAta = deriveAta(mintPk, feeOwner);
  ensureAtas.push(createAtaIdempotentIx(caller, feeAta, feeOwner, mintPk));
  remainingKeys.push({ pubkey: feeAta, isSigner: false, isWritable: true });

  const ix = new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [
      { pubkey: caller, isSigner: true, isWritable: true },
      { pubkey: CONFIG_PDA, isSigner: false, isWritable: false },
      { pubkey: lobbyPk, isSigner: false, isWritable: true },
      { pubkey: gamePk, isSigner: false, isWritable: true },
      { pubkey: mintPk, isSigner: false, isWritable: false },
      { pubkey: vaultPk, isSigner: false, isWritable: true },
      { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
      ...remainingKeys,
    ],
    data: Buffer.from(IX_DISC.settlePayout),
  });

  return { ix, ensureAtas };
}

export function parseAnchorError(err: unknown): string {
  const msg =
    err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err);
  const logs =
    err && typeof err === 'object' && Array.isArray((err as { logs?: unknown }).logs)
      ? ((err as { logs: string[] }).logs.join('\n'))
      : '';
  const combined = `${msg}\n${logs}`;

  // Match hex custom program error: "custom program error: 0x1770" (6000)
  const hexMatch = combined.match(/custom program error:\s*0x([0-9a-fA-F]+)/i);
  if (hexMatch) {
    const code = parseInt(hexMatch[1], 16);
    if (BATTLEWAY_ERROR_MESSAGES[code]) {
      return `[${code}] ${BATTLEWAY_ERROR_MESSAGES[code]}`;
    }
  }
  const decMatch = combined.match(/Error Number:\s*(\d+)/i);
  if (decMatch) {
    const code = parseInt(decMatch[1], 10);
    if (BATTLEWAY_ERROR_MESSAGES[code]) {
      return `[${code}] ${BATTLEWAY_ERROR_MESSAGES[code]}`;
    }
  }
  if (/User rejected/i.test(combined)) {
    return 'Transaction rejected in wallet.';
  }
  if (/insufficient funds|0x1\b/i.test(combined) && /token/i.test(combined)) {
    return 'Insufficient devnet USDC balance for stake (1.00 USDC required).';
  }
  if (/insufficient lamports|Attempt to debit an account/i.test(combined)) {
    return 'Insufficient devnet SOL for rent/transaction fee.';
  }
  return msg.length > 180 ? `${msg.slice(0, 177)}…` : msg;
}

export class BattlewayRpcClient {
  public readonly baseConnection: Connection;
  private erConnections = new Map<string, Connection>();

  constructor(baseRpcUrl = BATTLEWAY_CONFIG.baseRpcUrl) {
    this.baseConnection = new Connection(baseRpcUrl, 'confirmed');
  }

  public getErConnection(erRpcUrl: string): Connection {
    let conn = this.erConnections.get(erRpcUrl);
    if (!conn) {
      conn = new Connection(erRpcUrl, {
        commitment: 'confirmed',
        disableRetryOnRateLimit: true,
      });
      this.erConnections.set(erRpcUrl, conn);
    }
    return conn;
  }

  public async fetchConfig(): Promise<BattlewayConfigAccount | null> {
    const info = await this.baseConnection.getAccountInfo(CONFIG_PDA, 'confirmed');
    if (!info) return null;
    return decodeConfigAccount(CONFIG_PDA.toBase58(), info.data);
  }

  public async fetchLobbies(): Promise<BattlewayLobbyAccount[]> {
    const accounts = await this.baseConnection.getProgramAccounts(PROGRAM_ID, {
      commitment: 'confirmed',
      filters: [
        { dataSize: 291 },
        { memcmp: { offset: 0, bytes: base58Encode(ACC_DISC.lobby) } },
      ],
    });
    const lobbies = accounts
      .map((a) => {
        try {
          return decodeLobbyAccount(a.pubkey.toBase58(), a.account.data);
        } catch {
          return null;
        }
      })
      .filter((x): x is BattlewayLobbyAccount => x !== null);
    lobbies.sort((a, b) => (a.id > b.id ? -1 : a.id < b.id ? 1 : 0));
    return lobbies;
  }

  public async fetchLobby(lobbyId: bigint): Promise<BattlewayLobbyAccount | null> {
    const pda = deriveLobbyPda(lobbyId);
    const info = await this.baseConnection.getAccountInfo(pda, 'confirmed');
    if (!info) return null;
    return decodeLobbyAccount(pda.toBase58(), info.data);
  }

  public async fetchWalletBalances(
    owner: PublicKey,
    mint = DEVNET_USDC_MINT
  ): Promise<{ solBalance: number; usdcBalance: bigint }> {
    const ata = deriveAta(mint, owner);
    const [lamports, ataInfo] = await Promise.all([
      this.baseConnection.getBalance(owner, 'confirmed').catch(() => 0),
      this.baseConnection.getAccountInfo(ata, 'confirmed').catch(() => null),
    ]);
    let usdcBalance = 0n;
    if (ataInfo && ataInfo.data.length >= 72) {
      usdcBalance = Buffer.from(ataInfo.data).readBigUInt64LE(64);
    }
    return {
      solBalance: lamports / 1_000_000_000,
      usdcBalance,
    };
  }

  public async getDelegationStatus(game: PublicKey): Promise<DelegationStatus> {
    try {
      const res = await fetch(BATTLEWAY_CONFIG.erRouterUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getDelegationStatus',
          params: [game.toBase58()],
        }),
      });
      const json = (await res.json()) as {
        result?: { isDelegated?: boolean; fqdn?: string };
      };
      const isDelegated = Boolean(json?.result?.isDelegated);
      const fqdn = json?.result?.fqdn ?? null;
      const erRpcUrl = fqdn
        ? fqdn.startsWith('http')
          ? fqdn
          : `https://${fqdn}`
        : isDelegated
          ? BATTLEWAY_CONFIG.fallbackErRpcUrl
          : null;
      return { isDelegated, fqdn, erRpcUrl };
    } catch {
      return { isDelegated: false, fqdn: null, erRpcUrl: null };
    }
  }

  public async fetchGameAndOwner(
    gamePk: PublicKey,
    delegation: DelegationStatus
  ): Promise<{ game: BattlewayGameAccount | null; baseOwner: string | null }> {
    const baseInfo = await this.baseConnection.getAccountInfo(gamePk, 'confirmed').catch(() => null);
    const baseOwner = baseInfo ? baseInfo.owner.toBase58() : null;

    if (delegation.isDelegated && delegation.erRpcUrl) {
      const erConn = this.getErConnection(delegation.erRpcUrl);
      const erInfo = await erConn.getAccountInfo(gamePk, 'confirmed').catch(() => null);
      if (erInfo && erInfo.data.length >= 278 && hasDisc(erInfo.data, ACC_DISC.game)) {
        return {
          game: decodeGameAccount(gamePk.toBase58(), erInfo.data),
          baseOwner,
        };
      }
    }

    if (baseInfo && baseInfo.data.length >= 278 && hasDisc(baseInfo.data, ACC_DISC.game)) {
      return {
        game: decodeGameAccount(gamePk.toBase58(), baseInfo.data),
        baseOwner,
      };
    }

    return { game: null, baseOwner };
  }

  public async fetchOraclePrice(erRpcUrl?: string | null): Promise<OraclePriceData | null> {
    const conn = this.getErConnection(erRpcUrl ?? BATTLEWAY_CONFIG.fallbackErRpcUrl);
    const info = await conn.getAccountInfo(SOL_USD_FEED, 'confirmed').catch(() => null);
    if (!info) return null;
    return decodeSolUsdFeed(info.data);
  }

  public async fetchSessionTokenValidUntil(
    authority: PublicKey,
    sessionSigner: PublicKey
  ): Promise<number | null> {
    const pda = deriveSessionTokenPda(authority, sessionSigner, PROGRAM_ID);
    const info = await this.baseConnection.getAccountInfo(pda, 'confirmed').catch(() => null);
    if (!info || info.data.length < 112) return null;
    // SessionTokenV2 layout: 8 disc + authority(32) + target_program(32) + session_signer(32) + valid_until(i64 at 104)
    return Number(Buffer.from(info.data).readBigInt64LE(104));
  }

  public async sendWithKeypair(
    conn: Connection,
    signer: Keypair,
    instructions: TransactionInstruction[],
    skipPreflight = true
  ): Promise<string> {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
    const tx = new Transaction({
      feePayer: signer.publicKey,
      recentBlockhash: blockhash,
    });
    tx.add(...instructions);
    tx.sign(signer);

    const sig = await conn.sendRawTransaction(tx.serialize(), {
      skipPreflight,
      preflightCommitment: 'confirmed',
    });
    await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
    return sig;
  }

  public async sendWithWallet(
    conn: Connection,
    wallet: BrowserSolanaWallet,
    instructions: TransactionInstruction[],
    skipPreflight = false,
    extraSigners: Keypair[] = []
  ): Promise<string> {
    if (!wallet.publicKey) {
      throw new Error('Wallet is not connected.');
    }
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
    const tx = new Transaction({
      feePayer: wallet.publicKey,
      recentBlockhash: blockhash,
    });
    tx.add(...instructions);

    if (extraSigners.length > 0) {
      tx.partialSign(...extraSigners);
    }
    const signed = await wallet.signTransaction(tx);
    const sig = await conn.sendRawTransaction(signed.serialize(), {
      skipPreflight,
      preflightCommitment: 'confirmed',
    });
    await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
    return sig;
  }
}
