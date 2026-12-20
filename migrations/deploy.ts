// Idempotent post-deploy migration to initialize the global Battleway Config PDA.
// Run with: anchor migrate --provider.cluster devnet
//
// Optional environment overrides:
//   BATTLEWAY_MINT           (default: devnet USDC)
//   BATTLEWAY_FEE_RECIPIENT  (default: provider wallet pubkey)
//   BATTLEWAY_FEE_BPS        (default: 100 = 1%, max 1000)
//   BATTLEWAY_STAKE_AMOUNT   (default: 1_000_000 = 1 USDC at 6 decimals)

import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { Battleway } from "../target/types/battleway";

const DEVNET_USDC_MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const DEFAULT_FEE_BPS = 100;
const MAX_FEE_BPS = 1000;
const DEFAULT_STAKE_AMOUNT = "1000000";

function parseFeeBps(raw: string | undefined): number {
  if (!raw) return DEFAULT_FEE_BPS;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid BATTLEWAY_FEE_BPS: ${raw}`);
  }
  const value = Number(raw);
  if (value > MAX_FEE_BPS) {
    throw new Error(`Invalid BATTLEWAY_FEE_BPS: ${value} (max ${MAX_FEE_BPS})`);
  }
  return value;
}

function parseStakeAmount(raw: string | undefined): anchor.BN {
  const value = raw ?? DEFAULT_STAKE_AMOUNT;
  if (!/^\d+$/.test(value)) {
    throw new Error(`Invalid BATTLEWAY_STAKE_AMOUNT: ${value}`);
  }
  const bn = new anchor.BN(value);
  if (bn.lte(new anchor.BN(0))) {
    throw new Error(`BATTLEWAY_STAKE_AMOUNT must be > 0, got ${value}`);
  }
  return bn;
}

module.exports = async function (provider: anchor.AnchorProvider) {
  anchor.setProvider(provider);

  const program = anchor.workspace.battleway as Program<Battleway>;
  const admin = provider.wallet.publicKey;
  const [configPda] = anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("config")],
    program.programId
  );

  const existing = await provider.connection.getAccountInfo(configPda);
  if (existing !== null) {
    console.log(
      `Battleway Config already initialized at ${configPda.toBase58()}, skipping.`
    );
    return;
  }

  const mint = new anchor.web3.PublicKey(
    process.env.BATTLEWAY_MINT ?? DEVNET_USDC_MINT
  );
  const feeRecipient = new anchor.web3.PublicKey(
    process.env.BATTLEWAY_FEE_RECIPIENT ?? admin.toBase58()
  );
  const feeBps = parseFeeBps(process.env.BATTLEWAY_FEE_BPS);
  const stakeAmount = parseStakeAmount(process.env.BATTLEWAY_STAKE_AMOUNT);

  console.log("Initializing Battleway Config:", {
    programId: program.programId.toBase58(),
    config: configPda.toBase58(),
    admin: admin.toBase58(),
    mint: mint.toBase58(),
    feeRecipient: feeRecipient.toBase58(),
    feeBps,
    stakeAmount: stakeAmount.toString(),
  });

  const sig = await program.methods
    .initializeConfig(mint, feeRecipient, feeBps, stakeAmount)
    .accountsPartial({
      admin,
      config: configPda,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .rpc();

  console.log(`Initialized Battleway Config: ${sig}`);
};
