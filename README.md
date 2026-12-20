# Battleway

Anchor smart contract for **Battleway**, a 5-player real-time prediction runner game on Solana and
MagicBlock Ephemeral Rollups (Solana Blitz v11 — "Play the Market: Entertainment Finance"). The Unity
game client is built separately; this repository contains only the on-chain program, IDL, client
integration docs, and tests.

## Game model

- 5 players join a lobby with an equal fixed stake (devnet config: 1 USDC) and 3 lives each.
- Each window has a 2 s prediction phase (jump = Up, slide = Down) and a 5 s or 10 s move phase,
  within a 60 s round cap.
- `settle_window` reads SOL/USD from MagicBlock's Pricing Oracle on the ER: the correct direction
  keeps a life; a wrong or missing prediction loses one; an unchanged price is a void (tie) window.
- The last player alive wins the pot. If the round reaches the 60 s cap, the player(s) with the most
  lives win and tied leaders split. If everyone is eliminated, each stake is refunded.
- Single-winner fee is 100 bps of the losing pool only (devnet config; 1000 bps max). Ties and
  all-eliminated splits have no protocol fee; remainder dust goes to the fee recipient.

## Architecture

Base layer (Solana):

- `initialize_config`, `create_lobby`, `join_lobby`, `start_game`, `delegate_game`, and post-commit
  `settle_payout`.
- Custody stays on base: the lobby vault ATA is owned by the `Lobby` PDA. The ER only holds live game
  state.

MagicBlock Ephemeral Rollup:

- `delegate_game` delegates the `Game` PDA. `open_window`, `predict` (wallet or `SessionTokenV2`),
  `lock_window`, `settle_window`, and `finish_timeout` run on the ER.
- `finalize_game` commits and undelegates `Game` back to the base layer; `settle_payout` then moves
  funds from the vault and closes it.
- Price reads use the MagicBlock Pricing Oracle SOL/USD feed on the ER (`ENYweb…`, owner `PriCems…`,
  max publish age 10 s).

## Layout

- `programs/battleway/` — Anchor program (`9wesReTBZH3HYvPKsowdCshZacyVpcmXufg6jhm4Wgg7`).
- `tests/battleway.ts` — local-validator integration suite (T1–T8).
- `tests/fixtures/` — local-only mock oracle, Magic program stub, session-keys build, and price
  fixtures. Never deploy these.
- `tests/magicsvm/` — standalone MagicSVM smoke test for the real delegate → ER settle → finalize
  commit/undelegate round-trip.
- `idl/battleway.json` — checked-in IDL copy for clients.
- `doc/interface.md` — client/Unity integration interface (accounts, PDAs, instructions, events,
  errors, flow).

## Build and test

Prerequisites: Rust 1.89 (pinned in `rust-toolchain.toml`), Solana platform-tools v1.57, Anchor CLI
1.2.x, and Yarn. The standalone MagicSVM test crate needs a newer `+stable` toolchain.

```sh
anchor build
cargo test -p battleway
yarn tsc --noEmit
rm -rf .anchor && anchor test --skip-build --validator legacy
cargo +stable test --manifest-path tests/magicsvm/Cargo.toml
```

Current local results: 43 Rust unit tests, 47/47 Anchor integration tests, and 1 MagicSVM round-trip
test. The Anchor suite requires `--validator legacy` (`solana-test-validator`); clear `.anchor` before
reruns to avoid stale-ledger stalls.

## Deployment status

Devnet deployment and live end-to-end verification (real delegation, ER routing/state propagation,
commit/undelegate, payout) are T9 and have **not** been run yet. The program has only been tested
locally; `tests/fixtures/` harnesses are local test-only and must never be deployed.
