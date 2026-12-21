export const BATTLEWAY_CONFIG = {
  /** Deployed Battleway Anchor program ID on Solana devnet. */
  programId: '59EzMKfyRwBQbnnXr7wRPNovJ54WSAx1hxZyBu7iLx4m',
  /** Initialized global Config PDA (`seeds = ["config"]`). */
  configPda: '5gBKUEbnNGhB3EZQ9Q3PLtKvuuG9F3tynFjXziN5UyJH',
  /** Config admin wallet (devnet). */
  admin: 'CnEdG5B2bNiaWLWB7vop3oyR37DThiic8QepJca1ZNJr',
  /** Devnet USDC stake token mint (6 decimals). */
  mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  /** Protocol fee recipient wallet (devnet). */
  feeRecipient: 'HZWTVtZhufG7hZPg6B17BmSSvGivppiNmHkEsmLeH9Lh',
  /** Protocol fee in basis points (100 = 1% on single-winner losing pool). */
  feeBps: 100,
  /** Per-player fixed stake in base units (1_000_000 = 1.00 USDC). */
  stakeAmount: 1_000_000n,
  /** Signature of the initialize_config transaction on devnet. */
  initConfigTx:
    '2SEAbmw5bZ9W1Tj7epMWRmExEHg5KmN4ckEQR7ehfxhYVn9bVpchQ1Aa1HXeUgLVWBVXeRgEBa8pNdwzHJePs2s6',

  /** Cluster & MagicBlock Ephemeral Rollup endpoints (devnet). */
  cluster: 'devnet' as const,
  baseRpcUrl: 'https://api.devnet.solana.com',
  magicBaseRpcUrl: 'https://rpc.magicblock.app/devnet',
  erRouterUrl: 'https://devnet-router.magicblock.app/',
  fallbackErRpcUrl: 'https://devnet.magicblock.app',

  /** On-chain MagicBlock Pricing Oracle & ER system program IDs. */
  solUsdFeed: 'ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu',
  oracleProgramId: 'PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd',
  delegationProgramId: 'DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh',
  magicProgramId: 'Magic11111111111111111111111111111111111111',
  magicContextId: 'MagicContext1111111111111111111111111111111',
  sessionKeysProgramId: 'KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5',

  /** SPL Token & Associated Token Account program IDs. */
  tokenProgramId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  associatedTokenProgramId: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',

  /** Game constants matching programs/battleway/src/constants.rs. */
  minPlayers: 2,
  maxPlayers: 5,
  initialLives: 3,
  predictSecs: 2,
  maxRoundSecs: 60,
  minMoveSecs: 1,
  maxPriceAgeSecs: 10,
  solUsdExponent: -8,
  tokenDecimals: 6,
} as const;

export function explorerTxUrl(signature: string, cluster = 'devnet'): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=${cluster}`;
}

export function explorerAccountUrl(address: string, cluster = 'devnet'): string {
  return `https://explorer.solana.com/address/${address}?cluster=${cluster}`;
}

export function shortKey(pubkey: string, chars = 4): string {
  if (pubkey.length <= chars * 2 + 3) return pubkey;
  return `${pubkey.slice(0, chars)}…${pubkey.slice(-chars)}`;
}

export function formatTokenAmount(baseUnits: bigint, decimals = BATTLEWAY_CONFIG.tokenDecimals): string {
  const divisor = 10n ** BigInt(decimals);
  const whole = baseUnits / divisor;
  const frac = (baseUnits % divisor).toString().padStart(decimals, '0').slice(0, 2);
  return `${whole}.${frac}`;
}
