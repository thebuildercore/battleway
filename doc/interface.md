# Battleway — Client / Unity Integration Interface

Status: program source supports 2–5 player lobbies and is verified by local tests (51 Rust unit
tests, 49/49 Anchor local-validator integration tests, and 1 MagicSVM delegation/commit round-trip
test). Program `9wesReTBZH3HYvPKsowdCshZacyVpcmXufg6jhm4Wgg7` is deployed on devnet with the 2–5
player binary and its config PDA is initialized (see §1). The earlier `59Ez…` program is superseded.
Live devnet end-to-end routing/propagation/payout verification passed on 2026-12-22 with a 2-player
game (creation/joins/start → ER delegation → 4 oracle-settled windows → commit/undelegate → payout).

Source of truth for clients: `idl/battleway.json`, a checked-in copy of `target/idl/battleway.json`.
After any program change, run `anchor build` and refresh it with
`cp target/idl/battleway.json idl/battleway.json`.

## 1. Program and network constants

| Item | Value |
|---|---|
| Program ID | `9wesReTBZH3HYvPKsowdCshZacyVpcmXufg6jhm4Wgg7` |
| Target cluster | Solana / MagicBlock devnet (deployed; local validator for tests) |
| Config PDA | `BrAweWz339pHWc1VDjeWYJ5NaE9vVPNVfkhXzjPzvzvS` |
| Config admin | `dEEv13eRjRQodutata5L5ammEh54mPTo3e8B4wNvjWy` (also program upgrade authority) |
| Config init tx | `dWN5waWx8QJzvGSKkLd8WX9oHD5bpTDBKZth38zr3iBQfLUjr4DU8WuSPBZY6aUC7ca1t5SAPw4wAdkfE2dtqKX` |
| Fee recipient | `HZWTVtZhufG7hZPg6B17BmSSvGivppiNmHkEsmLeH9Lh` |
| Base RPC (devnet) | `https://rpc.magicblock.app/devnet` (or `https://api.devnet.solana.com`) |
| Router (devnet) | `https://devnet-router.magicblock.app/` |
| ER RPC (devnet) | `devnet.magicblock.app`, `devnet-as.magicblock.app`, `devnet-eu.magicblock.app`, `devnet-us.magicblock.app` — use the `fqdn` returned by the router |
| Stake token (devnet) | USDC mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` (6 decimals); local tests use a test mint |
| Devnet stake config | `1_000_000` base units = 1 USDC, passed to `initialize_config` (copied into each new `Lobby`) |
| Protocol fee | set at `initialize_config`; `100` bps (1%) recommended for devnet; max `1_000` bps (`MAX_FEE_BPS`) |
| Price feed (SOL/USD) | `ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu` |
| Oracle program owner | `PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd` |
| Delegation program | `DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh` |
| Magic program | `Magic11111111111111111111111111111111111111` |
| Magic context | `MagicContext1111111111111111111111111111111` |
| Session keys program | `KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5` |

All timestamps are whole Unix seconds from the on-chain `Clock` sysvar. Program accounts use Anchor
8-byte discriminators followed by little-endian Borsh fields.

## 2. PDAs

Derived under the Battleway program ID unless stated otherwise.

| Account | Seeds | Notes |
|---|---|---|
| `Config` | `["config"]` | One global config. |
| `Lobby` | `["lobby", u64_le(lobby_id)]` | `lobby_id` is `Config.lobby_count` at creation. |
| Lobby vault | SPL ATA(mint = `Config.mint`, authority = `Lobby` PDA) | Owner off curve; created by `create_lobby`, closed by `settle_payout`. |
| `Game` | `["game", lobby_pubkey]` | Created by `start_game`, delegated by `delegate_game`, returned to base by `finalize_game`. |
| Session token | `["session_token_v2", battleway_program, session_signer, wallet_authority]` under `KeyspM2ss…` | Use session-keys SDK; only `predict` accepts session auth. |

`delegate_game` also needs three accounts derived by the `#[delegate]` macro (`buffer_game`,
`delegation_record_game`, `delegation_metadata_game`) plus fixed program accounts. They are all listed
in the IDL; resolve them through the IDL/anchor client or the SDK rather than hand-rolling them.

Useful derivations:

```ts
const [config] = PublicKey.findProgramAddressSync([Buffer.from("config")], programId);
const lobby = PublicKey.findProgramAddressSync(
  [Buffer.from("lobby"), new BN(lobbyId).toArrayLike(Buffer, "le", 8)],
  programId
)[0];
const vault = getAssociatedTokenAddressSync(mint, lobby, true); // allowOwnerOffCurve
const [game] = PublicKey.findProgramAddressSync(
  [Buffer.from("game"), lobby.toBuffer()],
  programId
)[0];
```

## 3. Accounts and enums

### `Config` (8 + 115 bytes)

| Field | Type | Meaning |
|---|---|---|
| `admin` | `Pubkey` | Config creator. No update instruction in MVP. |
| `mint` | `Pubkey` | Stake mint. |
| `fee_recipient` | `Pubkey` | Receives protocol fee and payout dust. |
| `stake_amount` | `u64` | Per-player stake copied into each new `Lobby`. |
| `fee_bps` | `u16` | 0–1000; set at `initialize_config` (100 = 1% recommended). |
| `lobby_count` | `u64` | Next lobby id (increments on `create_lobby`). |
| `bump` | `u8` | PDA bump. |

### `Lobby` (8 + 283 bytes)

`LobbyStatus`: `Waiting = 0`, `Active = 1`, `Settled = 2`, `Cancelled = 3` (`Cancelled` is unused in the
current MVP — no cancel instruction is implemented).

| Field | Type | Meaning |
|---|---|---|
| `id` | `u64` | Lobby id. |
| `creator` | `Pubkey` | Lobby creator. |
| `mint` | `Pubkey` | Copied from `Config.mint`. |
| `stake_amount` | `u64` | Copied from `Config.stake_amount` at creation. |
| `status` | `LobbyStatus` (`u8`) | `Waiting` → `Active` on 5th join or on `start_game` when 2–5 joined; → `Settled` on payout. |
| `players` | `[Pubkey; 5]` | Slot order is the game player index `0..4`; unfilled slots are default pubkey. |
| `joined` | `u8` | Number of joined players (`0..5`; `start_game` needs `2..=5`). |
| `bump` | `u8` | PDA bump. |
| `created_at` | `i64` | Unix seconds. |
| `game` | `Pubkey` | Set by `start_game`; default pubkey before that. |

### `Game` (8 + 270 bytes)

`GameStatus`: `Created = 0`, `Live = 1`, `Finished = 2`, `Settled = 3`.

`Phase`: `Idle = 0`, `Committing = 1`, `Moving = 2`.

| Field | Type | Meaning |
|---|---|---|
| `lobby` | `Pubkey` | Parent lobby PDA. |
| `status` | `GameStatus` (`u8`) | Lifecycle. |
| `phase` | `Phase` (`u8`) | Current round phase. |
| `players` | `[Pubkey; 5]` | Copied from `Lobby.players` at `start_game`. |
| `lives` | `[u8; 5]` | Starts `3` for joined slots and `0` for unused slots; 0 = eliminated/inactive. |
| `predictions` | `[u8; 5]` | Current window: 0 none, 1 Up, 2 Down. |
| `winners_mask` | `u8` | Bit `i` = player slot `i`; 0 while unfinished or all eliminated. |
| `window_index` | `u32` | First window is 1. |
| `interval_secs` | `u32` | 5 or 10. |
| `commit_deadline` | `i64` | Predictions close at/after this timestamp. |
| `settle_at` | `i64` | Earliest `settle_window` timestamp = `min(lock_time + interval_secs, round_ends_at)`. |
| `started_at` | `i64` | Set on first `open_window`; 0 before. |
| `round_ends_at` | `i64` | `started_at + 60`. |
| `open_price` | `i64` | Raw SOL/USD feed price locked by `lock_window`. |
| `settle_price` | `i64` | Raw feed price read by the last `settle_window`. |
| `bump` | `u8` | PDA bump. |
| `created_at` | `i64` | Unix seconds. |

Account discriminators (first 8 bytes, decimal):

| Account | Discriminator |
|---|---|
| `Config` | `[155, 12, 170, 224, 30, 250, 204, 130]` |
| `Lobby` | `[167, 194, 217, 163, 92, 92, 103, 49]` |
| `Game` | `[27, 90, 166, 125, 74, 100, 121, 18]` |

## 4. Game rules summary

- 2–5 joined players (`start_game` requires at least 2, at most 5), three lives each for joined
  slots, fixed equal stake from `Lobby.stake_amount` (1 USDC on devnet). Unused slots are inactive
  with 0 lives and never receive payouts.
- Direction values: `1 = Up (jump)`, `2 = Down (slide)`; prediction `0 = no prediction`.
- Each window:
  1. `open_window`: `phase = Committing`, `commit_deadline = now + 2`; first call transitions
     `Created → Live` and sets `started_at = now`, `round_ends_at = now + 60`.
  2. Players call `predict` while `now < commit_deadline`.
  3. `lock_window` at/after deadline: reads SOL/USD, stores `open_price`, sets
     `settle_at = min(now + interval_secs, round_ends_at)`, `phase = Moving`.
  4. `settle_window` at/after `settle_at`: reads SOL/USD. `settle > open` → Up correct; `settle < open`
     → Down correct; equal → tie (void window, nobody loses a life). On non-tie, every alive player
     whose prediction is wrong or missing (0) loses one life; at 0 lives the player is eliminated.
     If at most one player remains alive, the game becomes `Finished` with `winners_mask = bit of the
     sole survivor` (or `0` if all eliminated).
- `open_window` is allowed only when `phase == Idle` and `now + 2 + 1 <= round_ends_at`
  (`PREDICT_SECS = 2`, `MIN_MOVE_SECS = 1`). An opened window is never abandoned; the last window's
  move may be truncated to end at `round_ends_at`.
- `finish_timeout` is allowed only when `Game.status == Live`, `phase == Idle`, and
  `now >= round_ends_at`. It sets `winners_mask` to all players with the maximum lives (0 if all
  lives are 0), sets `status = Finished`.
- Payout (base layer, by `winners_mask`; let `N = Lobby.joined ∈ 2..=5`, `pot = N * Lobby.stake_amount`):
  - **1 winner:** `losing_pool = (N - 1) * stake`; `fee = ceil(losing_pool * fee_bps / 10_000)`;
    winner gets `pot - fee`; fee recipient gets `fee`. For 1 USDC stake and 100 bps: 2 players →
    winner `1_990_000`, fee `10_000`; 5 players → winner `4_960_000`, fee `40_000`.
  - **W ≥ 2 tied leaders:** each winning slot gets `floor(pot / W)`; remainder `pot % W` goes to fee
    recipient; no protocol fee.
  - **All eliminated (`winners_mask = 0` when Finished):** each of the `N` joined slots gets
    `floor(pot / N)` (normally exactly its stake back); remainder goes to fee recipient; no protocol
    fee. Non-joined slots get 0.
  - Winner bits outside the joined slots are ignored.

## 5. Instructions

Anchor IDL uses snake_case names; TypeScript client methods are camelCase (`createLobby`,
`delegateGame`, `finalizeGame`, `settlePayout`, etc.). `process_undelegation` in the IDL is the
auto-generated MagicBlock undelegation callback and is **not called by clients**.

### Base layer instructions

| Instruction | Signer / accounts | Behavior |
|---|---|---|
| `initialize_config(mint, fee_recipient, fee_bps, stake_amount)` | `admin` mut signer, `config` PDA, `system_program` | Creates `Config` once; requires `fee_bps <= 1000`, `stake_amount > 0`. |
| `create_lobby()` | `creator` mut signer, `config` mut, `lobby` PDA, `mint`, `vault` mut, `associated_token_program`, `token_program`, `system_program` | Allocates `Lobby` at id `config.lobby_count`, increments count, copies mint/stake, creates lobby vault ATA. Emits `LobbyCreated`. |
| `join_lobby()` | `player` mut signer, `config`, `lobby` mut, `mint`, `player_ata` mut, `vault` mut, `token_program` | While `Waiting`: requires not full (`joined < 5`), not duplicate, player ATA owned by player with matching mint; transfers exact `lobby.stake_amount` to vault. 5th join → `Active`; otherwise status remains `Waiting` until a joined player starts the game. Emits `PlayerJoined`. |
| `start_game(interval_secs)` | `player` mut signer (joined player), `lobby` mut, `game` PDA mut (rent payer = player), `system_program` | Requires `lobby.status` in `{Waiting, Active}`, `2 <= lobby.joined <= 5`, `interval_secs ∈ {5,10}`, no existing game, signer in the joined slots (`players[..joined]`). Initializes `Game` (`Created`, `Idle`, lives `3` for joined slots and `0` for unused slots, copies players), sets `lobby.game`, sets `lobby.status = Active` (closing joins), emits `GameStarted`. Player needs a little SOL for rent. |
| `delegate_game()` | `player` mut signer (joined player), `lobby`, plus IDL-generated delegation accounts and fixed programs | Requires `Active`, `lobby.game == game`, signer in joined players. Calls MagicBlock delegation; base `Game` owner becomes the delegation program and the ER copy is owned by Battleway. |
| `settle_payout()` | `caller` mut signer, `config`, `lobby` mut, `game` mut, `mint`, `vault` mut, `token_program`, **remaining accounts** | Requires `game.status == Finished` (only visible on base after `finalize_game` lands), `lobby.status == Active`, and neither already `Settled`. Remaining accounts must start with one ATA for each of the `N = lobby.joined` joined players in slot order, followed by the fee recipient ATA (`N + 1` accounts; extra accounts ignored). Pays by `winners_mask` and `N`, closes the vault (rent to `caller`), marks `Game` and `Lobby` `Settled`, emits `PayoutSettled`. |

`settle_payout` validation: the `vault` account must be the lobby ATA PDA; each joined player ATA
must decode as a `TokenAccount` owned by `lobby.players[i]` with mint `Config.mint`; the fee ATA
must decode and be owned by `Config.fee_recipient` with mint `Config.mint`. Short/undecodable
remaining accounts or a wrong vault fail with `InvalidPayoutAccounts`, wrong mint with `WrongMint`,
wrong owner with `Unauthorized`; any failure reverts the whole transaction. The caller may be any
funded wallet.

### Ephemeral Rollup instructions (operate on delegated `Game`)

| Instruction | Accounts | Behavior |
|---|---|---|
| `open_window()` | `game` mut | Permissionless. Requires `Created` or `Live` and `phase == Idle`; checks `now + 2 + 1 <= round_ends_at`; increments `window_index`, clears predictions, sets `phase = Committing`, `commit_deadline = now + 2`. On `Created` first sets `started_at = now`, `round_ends_at = now + 60`, `status = Live`. Emits `WindowOpened` (error `RoundTimeUp`). |
| `predict(direction)` | `payer` mut signer, `game` mut, `player` readonly, `session_token` optional | Requires `Live`, `Committing`, `now < commit_deadline`, alive player, no prior prediction this window, direction `1`/`2`. Stores prediction and emits `PredictionPlaced`. `payer` is either the player wallet (`session_token` = None placeholder) or a valid session signer with `SessionTokenV2` for `player` as authority. |
| `lock_window()` | `game` mut, `price_feed` readonly | Permissionless. Requires `Live`, `Committing`, `now >= commit_deadline`; validates/reads SOL/USD feed on ER; stores `open_price`, sets `settle_at = min(now + interval_secs, round_ends_at)`, `phase = Moving`; emits `WindowLocked`. |
| `settle_window()` | `game` mut, `price_feed` readonly | Permissionless. Requires `Live`, `Moving`, `now >= settle_at`; reads SOL/USD feed; applies Up/Down/Tie life rules; stores `settle_price`, `phase = Idle`; may finish game (`status = Finished`, `winners_mask`) and emit `GameFinished { timed_out: false }`; emits `WindowSettled`. |
| `finish_timeout()` | `game` mut | Permissionless. Requires `Live`, `Idle`, `now >= round_ends_at`; `winners_mask` = all slots with max lives (0 if max lives 0); sets `Finished`; emits `GameFinished { timed_out: true }`. |
| `finalize_game()` | `payer` mut signer, `game` mut, `magic_program` readonly, `magic_context` mut | Permissionless. Requires `Finished`; calls `MagicIntentBundleBuilder.commit_and_undelegate([game])`. Send on the ER; commit+undelegate is asynchronous, so wait for base propagation before `settle_payout`. |

### `predict` account details (important for Unity)

The IDL lists four accounts in this order:

1. `payer` — writable signer.
2. `game` — writable.
3. `player` — readonly player wallet pubkey.
4. `session_token` — optional `SessionTokenV2` account.

Wallet path: `payer = player wallet`, `session_token = None`. With Anchor TS pass
`sessionToken: null`; the client sends the Battleway program ID as the optional-account placeholder.
A custom client must also include that placeholder meta (or the session token account) because the
program's optional-account parser does not accept a missing trailing account by default.

Session-key path: `payer = session signer` (signs the ER transaction), `player = wallet pubkey`,
`session_token = SessionTokenV2 PDA` derived under `KeyspM2ss…` with seeds
`["session_token_v2", battleway_program, session_signer, wallet_authority]`. Create/revoke with
session-keys 3.1.1 (`create_session_v2` / `revoke_session_v2`). Session tokens are scoped to the
Battleway program and bounded by expiry; every `predict` revalidates token authority, target, signer,
and expiry on-chain. Only `predict` accepts session keys; join/start/payout remain wallet-signed.

## 6. Unity client flow

1. **Admin once (base):** `initialize_config(mint, fee_recipient, fee_bps=100, stake_amount=1_000_000)`.
   Use devnet USDC mint `4zMMC9…`; create the fee recipient ATA before payout.
2. **Create lobby (base):** fetch `Config.lobby_count`, derive `lobby` and `vault`; send
   `create_lobby`. Save `lobby` + `game` PDAs.
3. **Join (base):** 2–5 players join; each needs a USDC ATA with at least `stake_amount` and a little
   SOL for fees. Send `join_lobby` from each player. The lobby stays `Waiting` through the 4th join
   and becomes `Active` on the 5th join, so a group can start as soon as 2 have joined.
4. **Start (base):** any joined player sends `start_game(intervalSecs)` (5 or 10) once
   `2 <= Lobby.joined <= 5`; player pays `Game` rent. `Game` starts `Created`/`Idle` with 3 lives
   for joined slots and 0 for unused slots. `Lobby.status` becomes `Active`, which blocks late joins.
   A lobby with exactly 5 joined players may be started while still `Active` from the 5th join.
5. **Delegate (base):** a joined player sends `delegate_game`. Wait for router
   `getDelegationStatus(game)` to return `isDelegated: true` with `fqdn`, and verify base `Game` owner
   is `DELeGG…` while the ER copy is owned by Battleway.
6. **Play on ER:** all `open_window` / `predict` / `lock_window` / `settle_window` / `finish_timeout`
   transactions go to the ER RPC from `fqdn` (not base, not the router). ER transactions are gasless
   (no SOL fee). Any client or keeper can call the permissionless steps; keepers should drive
   `open_window`, `lock_window`, `settle_window`, and `finish_timeout` so a disconnected player cannot
   stall the game.
   - First `open_window` when `status == Created` (it sets `Live`, `started_at = now`,
     `round_ends_at = now + 60`). Then wait until `now >= commit_deadline` after collecting `predict`s.
   - `lock_window` → wait until `now >= settle_at`, then `settle_window`.
   - Repeat while `Game.status == Live` and `now + 3 <= round_ends_at`.
   - After the final window is settled, if still `Live` and `now >= round_ends_at`, call
     `finish_timeout`.
7. **Finalize (ER):** when `Game.status == Finished`, anyone calls `finalize_game`. The game is
   committed and undelegated asynchronously. Poll router/base until `Game` is no longer delegated and
   is owned by Battleway again, with the finished state visible on base.
8. **Payout (base):** anyone calls `settle_payout` with `N + 1` remaining accounts
   (`players[0..N]` ATAs in slot order for the `N = Lobby.joined` joined players, then the fee
   recipient ATA). Vault closes, players and fee recipient receive funds, `Game.status =
   Lobby.status = Settled`. A second call fails with `AlreadySettled`.

If a player has no USDC ATA, create it with the SPL Associated Token Account program before joining
and before payout (payout requires one ATA for each joined player plus the fee ATA to exist; extra
accounts beyond those `N + 1` are ignored).

## 7. Events

Events are declared in the IDL. The program logs them with Anchor's `emit!` (`sol_log_data`), so
read them from transaction logs or decode them using the IDL; prefer account reads for live state.
Names and fields in the IDL:

| Event | Fields |
|---|---|
| `LobbyCreated` | `lobby: Pubkey`, `creator: Pubkey`, `id: u64` |
| `PlayerJoined` | `lobby: Pubkey`, `player: Pubkey`, `joined: u8` |
| `GameStarted` | `lobby: Pubkey`, `game: Pubkey`, `interval_secs: u32` |
| `WindowOpened` | `game: Pubkey`, `window_index: u32`, `commit_deadline: i64` |
| `PredictionPlaced` | `game: Pubkey`, `player_index: u8`, `direction: u8` |
| `WindowLocked` | `game: Pubkey`, `window_index: u32`, `open_price: i64`, `settle_at: i64` |
| `WindowSettled` | `game: Pubkey`, `window_index: u32`, `result: u8`, `open_price: i64`, `settle_price: i64`, `lives: [u8; 5]`, `eliminated_mask: u8` |
| `GameFinished` | `game: Pubkey`, `winners_mask: u8`, `timed_out: bool` |
| `PayoutSettled` | `lobby: Pubkey`, `winners_mask: u8`, `winners: u8`, `fee: u64`, `share: u64` |

`WindowSettled.result`: `0` = tie, `1` = Up, `2` = Down. `eliminated_mask` bits mark players who
reached 0 lives in that window. `PayoutSettled.fee` is the total sent to the fee recipient (protocol
fee plus any tie/all-eliminated dust); `share` is the per-winner payout (for `winners_mask = 0` it is
the per-player refund). Event discriminators are in the IDL; live state should be read from the
`Game` account on the ER rather than relying on ER event logs.

## 8. Errors

Anchor error codes begin at `6000`. Framework checks may also surface Anchor error codes such as
`2006 ConstraintSeeds` / `3007 AccountNotInitialized`; read logs for the exact code and message.

| Code | Name | Message |
|---|---|---|
| 6000 | `InvalidFeeBps` | fee bps exceeds the maximum allowed |
| 6001 | `InvalidStakeAmount` | stake amount must be greater than zero |
| 6002 | `WrongMint` | mint does not match config |
| 6003 | `MathOverflow` | arithmetic overflow |
| 6004 | `Unauthorized` | unauthorized |
| 6005 | `LobbyNotWaiting` | lobby is not waiting for players |
| 6006 | `LobbyFull` | lobby is full |
| 6007 | `AlreadyJoined` | player already joined this lobby |
| 6008 | `InvalidInterval` | interval must be 5 or 10 seconds |
| 6009 | `NotAPlayer` | signer is not a player in this lobby |
| 6010 | `LobbyNotActive` | lobby is not active |
| 6011 | `GameAlreadyStarted` | game already started for this lobby |
| 6012 | `GameNotStarted` | game has not started for this lobby |
| 6013 | `WrongOracleFeed` | oracle feed account is not SOL/USD |
| 6014 | `WrongOracleOwner` | oracle feed owner is not the MagicBlock oracle program |
| 6015 | `InvalidOracleData` | invalid oracle feed data |
| 6016 | `StaleOraclePrice` | oracle price is stale or not yet posted |
| 6017 | `InvalidOraclePrice` | oracle price must be positive |
| 6018 | `GameNotLive` | game is not live |
| 6019 | `WrongPhase` | game is not in the required phase |
| 6020 | `PredictionClosed` | prediction deadline has passed |
| 6021 | `AlreadyPredicted` | player already predicted this window |
| 6022 | `NotAlive` | player has no lives left |
| 6023 | `InvalidDirection` | direction must be 1 (up) or 2 (down) |
| 6024 | `RoundTimeUp` | round time cap does not allow another window |
| 6025 | `WindowNotReady` | window timing condition is not met yet |
| 6026 | `RoundNotOver` | round time cap has not been reached yet |
| 6027 | `GameNotFinished` | game is not finished |
| 6028 | `AlreadySettled` | game or lobby is already settled |
| 6029 | `InvalidPayoutAccounts` | expected one ATA per joined player in slot order plus the fee recipient ATA |

## 9. Client setup and tests

- Anchor IDL: `idl/battleway.json` (regenerate with `anchor build`, then copy from
  `target/idl/battleway.json`). TypeScript types are generated at `target/types/battleway.ts`.
- TypeScript deps used by the local suite: `@anchor-lang/core@1.2.2`, `@solana/spl-token`.
- Build: `anchor build`.
- Local Anchor integration suite: `rm -rf .anchor && anchor test --skip-build --validator legacy`
  (49 tests; includes T9 2–5 player starts, late-join blocking, and a 2-player payout; Anchor loads
  the built program at its declared program ID plus the local mock oracle and session-keys fixtures —
  never deploy those fixtures). Do not pass `--skip-deploy` (Anchor 1.2.1 then skips the
  `[[test.genesis]]` fixtures).
- Local SDK unit tests: `cargo test -p battleway` (51 tests).
- Local MagicSVM delegation/finalize round-trip: `cargo +stable test --manifest-path
  tests/magicsvm/Cargo.toml` (requires `anchor build` first; standalone crate, uses a newer `+stable`
  toolchain than the root 1.89 pin; runs real delegate + settle + commit/undelegate paths locally).
- Devnet deployment: program `9wesReTBZH3HYvPKsowdCshZacyVpcmXufg6jhm4Wgg7` deployed with the 2–5
  player binary and config initialized with devnet USDC, 1 USDC stake, 100 bps fee (see §1); upgrade
  authority `dEEv…`. Live T9 verification passed on devnet (Lobby #2: 2 players, 4 ER windows with
  predictions on the live Pricing Oracle, `finalize_game` commit/undelegate, vault closed, winner
  paid 1.99 USDC + 0.01 USDC fee, Lobby/Game Settled). The mock oracle, mock magic stub, and
  session-keys fixture in `tests/fixtures/` are local-only test harnesses and must not be deployed.
