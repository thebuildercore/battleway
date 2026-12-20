import * as anchor from "@anchor-lang/core";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";

const DEFAULT_DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const DEFAULT_FEE_BPS = 100; // 1%
const DEFAULT_STAKE_AMOUNT = 1_000_000; // 1 USDC (6 decimals)

async function migrate(provider: anchor.AnchorProvider) {
  anchor.setProvider(provider);

  const idlPath = path.resolve(__dirname, "../target/idl/battleway.json");
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));
  const program = new anchor.Program(idl, provider);

  const mint = new PublicKey(process.env.BATTLEWAY_MINT || DEFAULT_DEVNET_USDC);
  const feeRecipient = new PublicKey(
    process.env.BATTLEWAY_FEE_RECIPIENT || provider.wallet.publicKey.toBase58()
  );
  const feeBps = Number(process.env.BATTLEWAY_FEE_BPS || DEFAULT_FEE_BPS);
  const stakeAmount = new anchor.BN(
    process.env.BATTLEWAY_STAKE_AMOUNT || DEFAULT_STAKE_AMOUNT
  );

  if (feeBps > 1000) throw new Error(`feeBps must be <= 1000, got ${feeBps}`);
  if (stakeAmount.lten(0)) throw new Error("stakeAmount must be > 0");

  const [configPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("config")],
    program.programId
  );

  const existing = await provider.connection.getAccountInfo(configPda);
  if (existing) {
    console.log("Config PDA already initialized:", configPda.toBase58());
    return;
  }

  console.log("Initializing Config PDA:", configPda.toBase58());
  console.log("  programId:    ", program.programId.toBase58());
  console.log("  admin:        ", provider.wallet.publicKey.toBase58());
  console.log("  mint:         ", mint.toBase58());
  console.log("  feeRecipient: ", feeRecipient.toBase58());
  console.log("  feeBps:       ", feeBps);
  console.log("  stakeAmount:  ", stakeAmount.toString());

  const sig = await program.methods
    .initializeConfig(mint, feeRecipient, feeBps, stakeAmount)
    .accounts({
      admin: provider.wallet.publicKey,
      config: configPda,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  console.log("initialize_config tx:", sig);
}

module.exports = migrate;

if (require.main === module) {
  const provider = anchor.AnchorProvider.env();
  migrate(provider).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
