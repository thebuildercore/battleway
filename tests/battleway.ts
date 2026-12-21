import * as anchor from "@anchor-lang/core";
import { Program } from "@anchor-lang/core";
import { assert } from "chai";
import { createHash } from "crypto";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { Battleway } from "../target/types/battleway";

const provider = anchor.AnchorProvider.env();
anchor.setProvider(provider);

const program = anchor.workspace.battleway as Program<Battleway>;
const admin = provider.wallet.publicKey;
const payer = (provider.wallet as any).payer as anchor.web3.Keypair;
const feeRecipient = anchor.web3.Keypair.generate().publicKey;
const mintKeypair = anchor.web3.Keypair.generate();
const mint = mintKeypair.publicKey;

const [configPda] = anchor.web3.PublicKey.findProgramAddressSync(
  [Buffer.from("config")],
  program.programId
);

function lobbyPda(id: number) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("lobby"), new anchor.BN(id).toArrayLike(Buffer, "le", 8)],
    program.programId
  )[0];
}

function vaultAta(lobby: anchor.web3.PublicKey, tokenMint = mint) {
  return getAssociatedTokenAddressSync(tokenMint, lobby, true);
}

function ataFor(owner: anchor.web3.PublicKey, tokenMint = mint) {
  return getAssociatedTokenAddressSync(tokenMint, owner);
}

before(async () => {
  await createMint(provider.connection, payer, admin, null, 6, mintKeypair);
});

async function expectError(p: Promise<unknown>, pattern: RegExp | string) {
  try {
    await p;
  } catch (e: any) {
    const logs: string[] = Array.isArray(e?.logs)
      ? e.logs
      : Array.isArray(e?.transactionLogs)
      ? e.transactionLogs
      : [];
    if (logs.length === 0 && typeof e?.getLogs === "function") {
      try {
        logs.push(...(await e.getLogs()));
      } catch {}
    }
    const text = [
      e?.error?.errorCode?.name,
      e?.message,
      String(e),
      ...logs,
    ].join("\n");
    if (typeof pattern === "string") {
      assert.include(text, pattern);
    } else {
      assert.match(text, pattern);
    }
    return;
  }
  assert.fail(`expected error ${pattern}`);
}

function createLobbyIx(lobby: anchor.web3.PublicKey, lobbyMint = mint) {
  return program.methods
    .createLobby()
    .accountsPartial({
      creator: admin,
      config: configPda,
      lobby,
      mint: lobbyMint,
      vault: vaultAta(lobby, lobbyMint),
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: anchor.web3.SystemProgram.programId,
    })
    .rpc();
}

const STAKE = 1_000_000;
const activeLobbyPlayers: anchor.web3.Keypair[] = [];
let waitingLobbyPlayer = anchor.web3.Keypair.generate();

function gamePda(lobby: anchor.web3.PublicKey) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [Buffer.from("game"), lobby.toBuffer()],
    program.programId
  )[0];
}

const SESSION_KEYS_PROGRAM_ID = new anchor.web3.PublicKey(
  "KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5"
);

function sessionTokenPda(
  authority: anchor.web3.PublicKey,
  sessionSigner: anchor.web3.PublicKey,
  targetProgram: anchor.web3.PublicKey = program.programId
) {
  return anchor.web3.PublicKey.findProgramAddressSync(
    [
      Buffer.from("session_token_v2"),
      targetProgram.toBuffer(),
      sessionSigner.toBuffer(),
      authority.toBuffer(),
    ],
    SESSION_KEYS_PROGRAM_ID
  )[0];
}

function ixDiscriminator(name: string) {
  return createHash("sha256")
    .update(`global:${name}`)
    .digest()
    .subarray(0, 8);
}

function optionBytes(value: unknown, encode: () => Buffer) {
  if (value === null || value === undefined) {
    return Buffer.from([0]);
  }
  return Buffer.concat([Buffer.from([1]), encode()]);
}

async function getClockUnixTimestamp() {
  const info = await provider.connection.getAccountInfo(
    anchor.web3.SYSVAR_CLOCK_PUBKEY
  );
  assert.isNotNull(info, "clock sysvar missing");
  return Number((info as anchor.web3.AccountInfo<Buffer>).data.readBigInt64LE(32));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function sendTx(
  instructions: anchor.web3.TransactionInstruction[],
  signers: anchor.web3.Keypair[] = []
) {
  const tx = new anchor.web3.Transaction();
  instructions.forEach((ix) => tx.add(ix));
  return provider.sendAndConfirm(tx, signers);
}

async function createSessionV2(
  authority: anchor.web3.Keypair,
  sessionSigner: anchor.web3.Keypair,
  opts: {
    targetProgram?: anchor.web3.PublicKey;
    validUntil?: number;
  } = {}
) {
  const targetProgram = opts.targetProgram ?? program.programId;
  const sessionToken = sessionTokenPda(
    authority.publicKey,
    sessionSigner.publicKey,
    targetProgram
  );
  const validUntil =
    opts.validUntil ?? (await getClockUnixTimestamp()) + 3600;
  const data = Buffer.concat([
    ixDiscriminator("create_session_v2"),
    optionBytes(null, () => Buffer.alloc(0)), // top_up: None
    optionBytes(validUntil, () =>
      new anchor.BN(validUntil).toArrayLike(Buffer, "le", 8)
    ),
    optionBytes(null, () => Buffer.alloc(0)), // lamports: None
  ]);
  const ix = new anchor.web3.TransactionInstruction({
    programId: SESSION_KEYS_PROGRAM_ID,
    keys: [
      { pubkey: sessionToken, isSigner: false, isWritable: true },
      { pubkey: sessionSigner.publicKey, isSigner: true, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: authority.publicKey, isSigner: true, isWritable: false },
      { pubkey: targetProgram, isSigner: false, isWritable: false },
      {
        pubkey: anchor.web3.SystemProgram.programId,
        isSigner: false,
        isWritable: false,
      },
    ],
    data,
  });
  await sendTx([ix], [authority, sessionSigner]);
  return sessionToken;
}

async function fundedPlayer(amount: number, tokenMint = mint) {
  const player = anchor.web3.Keypair.generate();
  const sig = await provider.connection.requestAirdrop(
    player.publicKey,
    100_000_000
  );
  await provider.connection.confirmTransaction(sig, "confirmed");
  const ata = await getOrCreateAssociatedTokenAccount(
    provider.connection,
    payer,
    tokenMint,
    player.publicKey
  );
  if (amount > 0) {
    await mintTo(
      provider.connection,
      payer,
      tokenMint,
      ata.address,
      admin,
      amount
    );
  }
  return { player, ata: ata.address };
}

function joinLobbyIx(
  lobby: anchor.web3.PublicKey,
  player: anchor.web3.Keypair,
  overrides: Partial<{
    mint: anchor.web3.PublicKey;
    playerAta: anchor.web3.PublicKey;
  }> = {}
) {
  return program.methods
    .joinLobby()
    .accountsPartial({
      player: player.publicKey,
      config: configPda,
      lobby,
      mint: overrides.mint ?? mint,
      playerAta: overrides.playerAta ?? ataFor(player.publicKey),
      vault: vaultAta(lobby),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .signers([player])
    .rpc();
}

describe("T1 initialize_config", () => {
  const initConfig = (feeBps: number, stakeAmount: number) =>
    program.methods
      .initializeConfig(
        mint,
        feeRecipient,
        feeBps,
        new anchor.BN(stakeAmount)
      )
      .accountsPartial({
        admin,
        config: configPda,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .rpc();

  it("rejects fee_bps above 1000", async () => {
    await expectError(initConfig(1001, 1_000_000), "InvalidFeeBps");
  });

  it("rejects zero stake_amount", async () => {
    await expectError(initConfig(100, 0), "InvalidStakeAmount");
  });

  it("initializes Config with expected fields", async () => {
    await initConfig(100, 1_000_000);

    const config = await program.account.config.fetch(configPda);
    assert.ok(config.admin.equals(admin));
    assert.ok(config.mint.equals(mint));
    assert.ok(config.feeRecipient.equals(feeRecipient));
    assert.equal(config.stakeAmount.toNumber(), 1_000_000);
    assert.equal(config.feeBps, 100);
    assert.equal(config.lobbyCount.toNumber(), 0);
    assert.isNumber(config.bump);
  });

  it("cannot be initialized twice", async () => {
    await expectError(
      initConfig(100, 1_000_000),
      /already in use|custom program error: 0x0|account already exists|already initialized/i
    );
  });
});

describe("T2a create_lobby", () => {
  it("creates lobby #0 with an empty vault ATA", async () => {
    const lobby = lobbyPda(0);
    const vault = vaultAta(lobby);

    await createLobbyIx(lobby);

    const account = await program.account.lobby.fetch(lobby);
    assert.equal(account.id.toNumber(), 0);
    assert.ok(account.creator.equals(admin));
    assert.ok(account.mint.equals(mint));
    assert.equal(account.stakeAmount.toNumber(), 1_000_000);
    assert.deepEqual(account.status, { waiting: {} });
    assert.equal(account.joined, 0);
    assert.lengthOf(account.players, 5);
    for (const p of account.players) {
      assert.ok(p.equals(anchor.web3.PublicKey.default));
    }
    assert.ok(account.game.equals(anchor.web3.PublicKey.default));
    assert.isAbove(account.createdAt.toNumber(), 0);

    const vaultAccount = await getAccount(provider.connection, vault);
    assert.ok(vaultAccount.mint.equals(mint));
    assert.ok(vaultAccount.owner.equals(lobby));
    assert.equal(vaultAccount.amount, 0n);

    const config = await program.account.config.fetch(configPda);
    assert.equal(config.lobbyCount.toNumber(), 1);
  });

  it("increments id for the next lobby", async () => {
    const lobby = lobbyPda(1);
    await createLobbyIx(lobby);

    const account = await program.account.lobby.fetch(lobby);
    assert.equal(account.id.toNumber(), 1);

    const config = await program.account.config.fetch(configPda);
    assert.equal(config.lobbyCount.toNumber(), 2);
  });

  it("rejects a mint that does not match config", async () => {
    const wrongMint = anchor.web3.Keypair.generate();
    await createMint(provider.connection, payer, admin, null, 6, wrongMint);

    const lobby = lobbyPda(2);
    await expectError(
      createLobbyIx(lobby, wrongMint.publicKey),
      "WrongMint"
    );

    const config = await program.account.config.fetch(configPda);
    assert.equal(config.lobbyCount.toNumber(), 2);
  });
});

describe("T2b join_lobby", () => {
  let wrongMint: anchor.web3.PublicKey;
  let duplicatePlayer: anchor.web3.Keypair;
  let duplicateAta: anchor.web3.PublicKey;

  before(async () => {
    wrongMint = await createMint(provider.connection, payer, admin, null, 6);
  });

  it("transfers exactly stake_amount and activates on the 5th join", async () => {
    const lobby = lobbyPda(2);
    await createLobbyIx(lobby);

    for (let i = 0; i < 5; i++) {
      const { player, ata } = await fundedPlayer(2 * STAKE);
      await joinLobbyIx(lobby, player);
      activeLobbyPlayers.push(player);

      const account = await program.account.lobby.fetch(lobby);
      assert.equal(account.joined, i + 1);
      assert.ok(account.players[i].equals(player.publicKey));
      assert.equal(
        (await getAccount(provider.connection, ata)).amount,
        BigInt(STAKE)
      );
      assert.equal(
        (await getAccount(provider.connection, vaultAta(lobby))).amount,
        BigInt((i + 1) * STAKE)
      );
      if (i < 4) {
        assert.deepEqual(account.status, { waiting: {} });
      } else {
        assert.deepEqual(account.status, { active: {} });
      }
    }
  });

  it("rejects a duplicate join while waiting", async () => {
    const lobby = lobbyPda(3);
    await createLobbyIx(lobby);
    const { player, ata } = await fundedPlayer(2 * STAKE);
    duplicatePlayer = player;
    duplicateAta = ata;
    waitingLobbyPlayer = player;

    await joinLobbyIx(lobby, player);
    await expectError(joinLobbyIx(lobby, player), "AlreadyJoined");

    const account = await program.account.lobby.fetch(lobby);
    assert.equal(account.joined, 1);
    assert.equal(
      (await getAccount(provider.connection, vaultAta(lobby))).amount,
      BigInt(STAKE)
    );
  });

  it("rejects short balance (less than stake)", async () => {
    const lobby = lobbyPda(3);
    const { player } = await fundedPlayer(STAKE - 1);

    await expectError(
      joinLobbyIx(lobby, player),
      /insufficient funds|0x1\b/i
    );

    const account = await program.account.lobby.fetch(lobby);
    assert.equal(account.joined, 1);
    assert.equal(
      (await getAccount(provider.connection, vaultAta(lobby))).amount,
      BigInt(STAKE)
    );
  });

  it("rejects a player ATA owned by someone else", async () => {
    const lobby = lobbyPda(3);
    const other = anchor.web3.Keypair.generate();

    await expectError(
      joinLobbyIx(lobby, other, { playerAta: duplicateAta }),
      "Unauthorized"
    );

    const account = await program.account.lobby.fetch(lobby);
    assert.equal(account.joined, 1);
  });

  it("rejects wrong mint (mint account or player ATA)", async () => {
    const lobby = lobbyPda(3);
    const { player, ata } = await fundedPlayer(2 * STAKE, wrongMint);
    await getOrCreateAssociatedTokenAccount(
      provider.connection,
      payer,
      mint,
      player.publicKey
    );

    await expectError(
      joinLobbyIx(lobby, player, { mint: wrongMint }),
      "WrongMint"
    );
    await expectError(joinLobbyIx(lobby, player, { playerAta: ata }), "WrongMint");

    const account = await program.account.lobby.fetch(lobby);
    assert.equal(account.joined, 1);
  });

  it("rejects join after the lobby is full/active", async () => {
    const lobby = lobbyPda(2);
    const { player } = await fundedPlayer(2 * STAKE);

    await expectError(joinLobbyIx(lobby, player), "LobbyNotWaiting");

    const account = await program.account.lobby.fetch(lobby);
    assert.equal(account.joined, 5);
    assert.equal(
      (await getAccount(provider.connection, vaultAta(lobby))).amount,
      BigInt(5 * STAKE)
    );
  });
});

describe("T3a start_game", () => {
  const activeLobby = lobbyPda(2);
  const activeGame = gamePda(activeLobby);

  function startGameIx(
    lobby: anchor.web3.PublicKey,
    signer: anchor.web3.Keypair,
    intervalSecs: number
  ) {
    return program.methods
      .startGame(intervalSecs)
      .accountsPartial({
        player: signer.publicKey,
        lobby,
        game: gamePda(lobby),
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([signer])
      .rpc();
  }

  it("rejects interval other than 5 or 10", async () => {
    await expectError(
      startGameIx(activeLobby, activeLobbyPlayers[0], 4),
      "InvalidInterval"
    );
    await expectError(
      startGameIx(activeLobby, activeLobbyPlayers[0], 11),
      "InvalidInterval"
    );
  });

  it("rejects a signer who is not a joined player", async () => {
    const outsider = anchor.web3.Keypair.generate();
    const sig = await provider.connection.requestAirdrop(
      outsider.publicKey,
      100_000_000
    );
    await provider.connection.confirmTransaction(sig, "confirmed");
    await expectError(
      startGameIx(activeLobby, outsider, 5),
      "NotAPlayer"
    );
  });

  it("creates Game with expected fields and interval 5", async () => {
    await startGameIx(activeLobby, activeLobbyPlayers[0], 5);

    const game = await program.account.game.fetch(activeGame);
    assert.ok(game.lobby.equals(activeLobby));
    assert.deepEqual(game.status, { created: {} });
    assert.deepEqual(game.phase, { idle: {} });
    assert.deepEqual(game.lives, [3, 3, 3, 3, 3]);
    assert.deepEqual(game.predictions, [0, 0, 0, 0, 0]);
    assert.equal(game.winnersMask, 0);
    assert.equal(game.windowIndex, 0);
    assert.equal(game.intervalSecs, 5);
    assert.equal(game.commitDeadline.toNumber(), 0);
    assert.equal(game.settleAt.toNumber(), 0);
    assert.equal(game.startedAt.toNumber(), 0);
    assert.equal(game.roundEndsAt.toNumber(), 0);
    assert.equal(game.openPrice.toNumber(), 0);
    assert.equal(game.settlePrice.toNumber(), 0);
    assert.isNumber(game.bump);
    assert.isAbove(game.createdAt.toNumber(), 0);

    const lobby = await program.account.lobby.fetch(activeLobby);
    assert.ok(lobby.game.equals(activeGame));
  });

  it("rejects starting the same lobby twice", async () => {
    await expectError(
      startGameIx(activeLobby, activeLobbyPlayers[1], 5),
      /already in use|already initialized|GameAlreadyStarted/i
    );
  });

  it("rejects starting a waiting lobby", async () => {
    await expectError(
      startGameIx(lobbyPda(3), waitingLobbyPlayer, 5),
      "LobbyNotActive"
    );
  });

  it("accepts interval 10 for another active lobby", async () => {
    const lobby = lobbyPda(4);
    await createLobbyIx(lobby);

    const players: anchor.web3.Keypair[] = [];
    for (let i = 0; i < 5; i++) {
      const { player } = await fundedPlayer(2 * STAKE);
      await joinLobbyIx(lobby, player);
      players.push(player);
    }

    await startGameIx(lobby, players[0], 10);

    const game = await program.account.game.fetch(gamePda(lobby));
    assert.equal(game.intervalSecs, 10);
    const lobbyAccount = await program.account.lobby.fetch(lobby);
    assert.deepEqual(lobbyAccount.status, { active: {} });
    assert.ok(lobbyAccount.game.equals(gamePda(lobby)));
  });
});

describe("T3b delegate_game guards", () => {
  const activeLobby = lobbyPda(2);

  function delegateGameIx(
    lobby: anchor.web3.PublicKey,
    signer: anchor.web3.Keypair
  ) {
    return program.methods
      .delegateGame()
      .accountsPartial({
        player: signer.publicKey,
        lobby,
        game: gamePda(lobby),
      })
      .signers([signer])
      .rpc();
  }

  it("rejects a non-player", async () => {
    const outsider = anchor.web3.Keypair.generate();
    const sig = await provider.connection.requestAirdrop(
      outsider.publicKey,
      100_000_000
    );
    await provider.connection.confirmTransaction(sig, "confirmed");
    await expectError(delegateGameIx(activeLobby, outsider), "NotAPlayer");
  });

  it("rejects a waiting lobby", async () => {
    await expectError(
      delegateGameIx(lobbyPda(3), waitingLobbyPlayer),
      "LobbyNotActive"
    );
  });

  it("rejects a lobby where the game has not started", async () => {
    const lobby = lobbyPda(5);
    await createLobbyIx(lobby);
    let player!: anchor.web3.Keypair;
    for (let i = 0; i < 5; i++) {
      const { player: p } = await fundedPlayer(2 * STAKE);
      await joinLobbyIx(lobby, p);
      player = p;
    }
    await expectError(delegateGameIx(lobby, player), "GameNotStarted");
  });
});

describe("T5 open_window + predict + session keys", () => {
  const lobbyA = lobbyPda(6);
  const gameA = gamePda(lobbyA);
  const lobbyB = lobbyPda(7);
  const gameB = gamePda(lobbyB);
  const playersA: anchor.web3.Keypair[] = [];
  const playersB: anchor.web3.Keypair[] = [];

  async function airdrop(
    wallet: anchor.web3.PublicKey,
    lamports = 100_000_000
  ) {
    const sig = await provider.connection.requestAirdrop(wallet, lamports);
    await provider.connection.confirmTransaction(sig, "confirmed");
  }

  async function createActiveGame(
    lobby: anchor.web3.PublicKey,
    players: anchor.web3.Keypair[],
    intervalSecs = 5
  ) {
    await createLobbyIx(lobby);
    for (let i = 0; i < 5; i++) {
      const { player } = await fundedPlayer(STAKE);
      await joinLobbyIx(lobby, player);
      players.push(player);
    }
    await program.methods
      .startGame(intervalSecs)
      .accountsPartial({
        player: players[0].publicKey,
        lobby,
        game: gamePda(lobby),
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([players[0]])
      .rpc();
  }

  function openWindowIx(game: anchor.web3.PublicKey) {
    return program.methods
      .openWindow()
      .accountsPartial({ game })
      .instruction();
  }

  function predictIx(
    game: anchor.web3.PublicKey,
    signer: anchor.web3.Keypair,
    player: anchor.web3.PublicKey,
    direction: number,
    sessionToken: anchor.web3.PublicKey | null = null
  ) {
    return program.methods
      .predict(direction)
      .accountsPartial({
        payer: signer.publicKey,
        game,
        player,
        sessionToken,
      })
      .instruction();
  }

  async function waitUntilUnixTime(ts: number) {
    for (;;) {
      if ((await getClockUnixTimestamp()) >= ts) return;
      await sleep(250);
    }
  }

  before(async () => {
    await createActiveGame(lobbyA, playersA);
    await createActiveGame(lobbyB, playersB);
  });

  describe("T5a open_window", () => {
    it("opens the first window: Created -> Live, copies players, sets timers", async () => {
      await sendTx([await openWindowIx(gameA)]);

      const game = await program.account.game.fetch(gameA);
      const lobby = await program.account.lobby.fetch(lobbyA);

      assert.deepEqual(game.status, { live: {} });
      assert.deepEqual(game.phase, { committing: {} });
      assert.equal(game.windowIndex, 1);
      assert.deepEqual(game.predictions, [0, 0, 0, 0, 0]);
      assert.lengthOf(game.players, 5);
      for (let i = 0; i < 5; i++) {
        assert.ok(
          game.players[i].equals(lobby.players[i]),
          `player slot ${i} copied from lobby`
        );
      }
      const startedAt = game.startedAt.toNumber();
      assert.isAbove(startedAt, 0);
      assert.equal(game.roundEndsAt.toNumber(), startedAt + 60);
      assert.equal(game.commitDeadline.toNumber(), startedAt + 2);
    });

    it("rejects open_window when phase is not Idle", async () => {
      const before = await program.account.game.fetch(gameA);
      await expectError(sendTx([await openWindowIx(gameA)]), "WrongPhase");
      const after = await program.account.game.fetch(gameA);
      assert.equal(after.windowIndex, before.windowIndex);
      assert.equal(
        after.commitDeadline.toNumber(),
        before.commitDeadline.toNumber()
      );
    });
  });

  describe("T5b predict", () => {
    let outsider: anchor.web3.Keypair;

    before(async () => {
      outsider = anchor.web3.Keypair.generate();
      await airdrop(outsider.publicKey);
    });

    it("rejects predict before the game is live", async () => {
      await expectError(
        sendTx(
          [await predictIx(gameB, playersB[0], playersB[0].publicKey, 1)],
          [playersB[0]]
        ),
        "GameNotLive"
      );
    });

    it("rejects predict from a non-player", async () => {
      await expectError(
        sendTx(
          [await predictIx(gameB, outsider, outsider.publicKey, 1)],
          [outsider]
        ),
        "NotAPlayer"
      );
    });

    it("rejects invalid direction and rolls back the window open", async () => {
      await expectError(
        sendTx(
          [
            await openWindowIx(gameB),
            await predictIx(gameB, playersB[0], playersB[0].publicKey, 3),
          ],
          [playersB[0]]
        ),
        "InvalidDirection"
      );

      const game = await program.account.game.fetch(gameB);
      assert.deepEqual(game.status, { created: {} });
      assert.deepEqual(game.phase, { idle: {} });
      assert.equal(game.windowIndex, 0);
      assert.deepEqual(game.predictions, [0, 0, 0, 0, 0]);
    });

    it("rejects a second prediction in the same window", async () => {
      await expectError(
        sendTx(
          [
            await openWindowIx(gameB),
            await predictIx(gameB, playersB[0], playersB[0].publicKey, 1),
            await predictIx(gameB, playersB[0], playersB[0].publicKey, 2),
          ],
          [playersB[0]]
        ),
        "AlreadyPredicted"
      );

      const game = await program.account.game.fetch(gameB);
      assert.deepEqual(game.status, { created: {} });
      assert.deepEqual(game.phase, { idle: {} });
      assert.deepEqual(game.predictions, [0, 0, 0, 0, 0]);
    });

    it("rejects mismatched, expired, wrong-target, and wrong-signer session tokens", async () => {
      const sessionSigner = anchor.web3.Keypair.generate();
      const expiredSigner = anchor.web3.Keypair.generate();
      const wrongTargetSigner = anchor.web3.Keypair.generate();
      const otherSigner = anchor.web3.Keypair.generate();
      for (const s of [
        sessionSigner,
        expiredSigner,
        wrongTargetSigner,
        otherSigner,
      ]) {
        await airdrop(s.publicKey);
      }

      const token = await createSessionV2(playersB[0], sessionSigner);
      const expiredToken = await createSessionV2(playersB[0], expiredSigner, {
        validUntil: (await getClockUnixTimestamp()) - 10,
      });
      const wrongTargetToken = await createSessionV2(
        playersB[0],
        wrongTargetSigner,
        { targetProgram: TOKEN_PROGRAM_ID }
      );

      // Token belongs to playersB[0], but a different player is passed.
      await expectError(
        sendTx(
          [
            await predictIx(
              gameB,
              sessionSigner,
              playersB[1].publicKey,
              1,
              token
            ),
          ],
          [sessionSigner]
        ),
        "InvalidToken"
      );

      await expectError(
        sendTx(
          [
            await predictIx(
              gameB,
              expiredSigner,
              playersB[0].publicKey,
              1,
              expiredToken
            ),
          ],
          [expiredSigner]
        ),
        "InvalidToken"
      );

      await expectError(
        sendTx(
          [
            await predictIx(
              gameB,
              wrongTargetSigner,
              playersB[0].publicKey,
              1,
              wrongTargetToken
            ),
          ],
          [wrongTargetSigner]
        ),
        "InvalidToken"
      );

      // Valid token signed by someone other than its session signer.
      await expectError(
        sendTx(
          [await predictIx(gameB, otherSigner, playersB[0].publicKey, 1, token)],
          [otherSigner]
        ),
        "InvalidToken"
      );

      const game = await program.account.game.fetch(gameB);
      assert.deepEqual(game.status, { created: {} });
      assert.deepEqual(game.predictions, [0, 0, 0, 0, 0]);
    });

    it("stores wallet and session-key predictions in the same window", async () => {
      const sessionSigner = anchor.web3.Keypair.generate();
      await airdrop(sessionSigner.publicKey);
      const sessionToken = await createSessionV2(playersB[4], sessionSigner);

      await sendTx(
        [
          await openWindowIx(gameB),
          await predictIx(gameB, playersB[0], playersB[0].publicKey, 1),
          await predictIx(gameB, playersB[1], playersB[1].publicKey, 2),
          await predictIx(
            gameB,
            sessionSigner,
            playersB[4].publicKey,
            1,
            sessionToken
          ),
        ],
        [playersB[0], playersB[1], sessionSigner]
      );

      const game = await program.account.game.fetch(gameB);
      assert.deepEqual(game.status, { live: {} });
      assert.deepEqual(game.phase, { committing: {} });
      assert.equal(game.windowIndex, 1);
      assert.deepEqual(game.predictions, [1, 2, 0, 0, 1]);
      assert.equal(
        game.commitDeadline.toNumber(),
        game.startedAt.toNumber() + 2
      );
    });

    it("rejects predict at or after the commit deadline", async () => {
      const game = await program.account.game.fetch(gameB);
      assert.deepEqual(game.phase, { committing: {} });
      await waitUntilUnixTime(game.commitDeadline.toNumber());
      await expectError(
        sendTx(
          [await predictIx(gameB, playersB[2], playersB[2].publicKey, 1)],
          [playersB[2]]
        ),
        "PredictionClosed"
      );
    });
  });
});

describe("T6 lock_window + settle_window", () => {
  const lobby = lobbyPda(8);
  const game = gamePda(lobby);
  const players: anchor.web3.Keypair[] = [];
  const ORACLE_FEED = new anchor.web3.PublicKey(
    "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu"
  );
  const FEED_PRICE = 5_942_000_000;
  const DIRECTION_UP = 1;
  const DIRECTION_DOWN = 2;

  function openWindowIx(target: anchor.web3.PublicKey) {
    return program.methods
      .openWindow()
      .accountsPartial({ game: target })
      .instruction();
  }

  function predictIx(
    target: anchor.web3.PublicKey,
    signer: anchor.web3.Keypair,
    player: anchor.web3.PublicKey,
    direction: number
  ) {
    return program.methods
      .predict(direction)
      .accountsPartial({
        payer: signer.publicKey,
        game: target,
        player,
        sessionToken: null,
      })
      .instruction();
  }

  function lockWindowIx(
    target: anchor.web3.PublicKey,
    priceFeed: anchor.web3.PublicKey = ORACLE_FEED
  ) {
    return program.methods
      .lockWindow()
      .accountsPartial({ game: target, priceFeed })
      .instruction();
  }

  function settleWindowIx(
    target: anchor.web3.PublicKey,
    priceFeed: anchor.web3.PublicKey = ORACLE_FEED
  ) {
    return program.methods
      .settleWindow()
      .accountsPartial({ game: target, priceFeed })
      .instruction();
  }

  async function waitUntilUnixTime(ts: number) {
    for (;;) {
      if ((await getClockUnixTimestamp()) >= ts) return;
      await sleep(250);
    }
  }

  before(async () => {
    await createLobbyIx(lobby);
    for (let i = 0; i < 5; i++) {
      const { player } = await fundedPlayer(STAKE);
      await joinLobbyIx(lobby, player);
      players.push(player);
    }
    await program.methods
      .startGame(5)
      .accountsPartial({
        player: players[0].publicKey,
        lobby,
        game,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([players[0]])
      .rpc();
  });

  it("rejects lock/settle before the game is live and rejects wrong oracle feed", async () => {
    await expectError(sendTx([await lockWindowIx(game)]), "GameNotLive");
    await expectError(sendTx([await settleWindowIx(game)]), "GameNotLive");
    await expectError(
      sendTx([await lockWindowIx(game, configPda)]),
      "WrongOracleFeed"
    );

    const g = await program.account.game.fetch(game);
    assert.deepEqual(g.status, { created: {} });
    assert.equal(g.windowIndex, 0);
  });

  it("rejects lock before commit deadline and rolls back the window open", async () => {
    await expectError(
      sendTx([await openWindowIx(game), await lockWindowIx(game)]),
      "WindowNotReady"
    );

    const g = await program.account.game.fetch(game);
    assert.deepEqual(g.status, { created: {} });
    assert.deepEqual(g.phase, { idle: {} });
    assert.equal(g.windowIndex, 0);
    assert.equal(g.openPrice.toNumber(), 0);
  });

  it("opens window 1 with predictions", async () => {
    await sendTx(
      [
        await openWindowIx(game),
        await predictIx(game, players[0], players[0].publicKey, DIRECTION_UP),
        await predictIx(game, players[1], players[1].publicKey, DIRECTION_DOWN),
      ],
      [players[0], players[1]]
    );

    const g = await program.account.game.fetch(game);
    assert.deepEqual(g.status, { live: {} });
    assert.deepEqual(g.phase, { committing: {} });
    assert.equal(g.windowIndex, 1);
    assert.deepEqual(g.predictions, [1, 2, 0, 0, 0]);
  });

  it("rejects settle while predictions are open (wrong phase)", async () => {
    await expectError(sendTx([await settleWindowIx(game)]), "WrongPhase");
  });

  it("rejects early settle atomically, then locks after the deadline", async () => {
    const before = await program.account.game.fetch(game);
    assert.deepEqual(before.phase, { committing: {} });
    await waitUntilUnixTime(before.commitDeadline.toNumber());

    await expectError(
      sendTx([await lockWindowIx(game), await settleWindowIx(game)]),
      "WindowNotReady"
    );
    const reverted = await program.account.game.fetch(game);
    assert.deepEqual(reverted.phase, { committing: {} });
    assert.equal(reverted.openPrice.toNumber(), 0);
    assert.equal(reverted.settleAt.toNumber(), 0);
    assert.equal(reverted.settlePrice.toNumber(), 0);

    const clockBefore = await getClockUnixTimestamp();
    await sendTx([await lockWindowIx(game)]);
    const clockAfter = await getClockUnixTimestamp();

    const g = await program.account.game.fetch(game);
    assert.deepEqual(g.status, { live: {} });
    assert.deepEqual(g.phase, { moving: {} });
    assert.equal(g.openPrice.toNumber(), FEED_PRICE);
    const settleAt = g.settleAt.toNumber();
    assert.isAtLeast(settleAt - 5, clockBefore - 2);
    assert.isAtMost(settleAt - 5, clockAfter + 2);
    assert.isBelow(settleAt, g.roundEndsAt.toNumber());

    // A second lock in Moving phase is rejected.
    await expectError(sendTx([await lockWindowIx(game)]), "WrongPhase");
  });

  it("settles a tie at settle_at, keeps lives, and opens the next window", async () => {
    const before = await program.account.game.fetch(game);
    assert.deepEqual(before.phase, { moving: {} });
    await waitUntilUnixTime(before.settleAt.toNumber());

    await sendTx([await settleWindowIx(game)]);

    const g = await program.account.game.fetch(game);
    assert.deepEqual(g.status, { live: {} });
    assert.deepEqual(g.phase, { idle: {} });
    assert.equal(g.openPrice.toNumber(), FEED_PRICE);
    assert.equal(g.settlePrice.toNumber(), FEED_PRICE);
    assert.deepEqual(g.lives, [3, 3, 3, 3, 3]);
    assert.equal(g.winnersMask, 0);
    assert.equal(g.windowIndex, 1);
    assert.deepEqual(g.predictions, [1, 2, 0, 0, 0]);

    await expectError(sendTx([await settleWindowIx(game)]), "WrongPhase");
    await expectError(sendTx([await lockWindowIx(game)]), "WrongPhase");

    await sendTx([await openWindowIx(game)]);
    const next = await program.account.game.fetch(game);
    assert.deepEqual(next.status, { live: {} });
    assert.deepEqual(next.phase, { committing: {} });
    assert.equal(next.windowIndex, 2);
    assert.deepEqual(next.predictions, [0, 0, 0, 0, 0]);
    assert.equal(next.startedAt.toNumber(), g.startedAt.toNumber());
    assert.equal(next.roundEndsAt.toNumber(), g.roundEndsAt.toNumber());
  });
});

describe("T7 finish_timeout", () => {
  const lobby = lobbyPda(9);
  const game = gamePda(lobby);
  const players: anchor.web3.Keypair[] = [];
  const ORACLE_FEED_T7 = new anchor.web3.PublicKey(
    "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu"
  );

  function openWindowIx(target: anchor.web3.PublicKey) {
    return program.methods
      .openWindow()
      .accountsPartial({ game: target })
      .instruction();
  }

  function predictIx(
    target: anchor.web3.PublicKey,
    signer: anchor.web3.Keypair,
    player: anchor.web3.PublicKey,
    direction: number
  ) {
    return program.methods
      .predict(direction)
      .accountsPartial({
        payer: signer.publicKey,
        game: target,
        player,
        sessionToken: null,
      })
      .instruction();
  }

  function lockWindowIx(target: anchor.web3.PublicKey) {
    return program.methods
      .lockWindow()
      .accountsPartial({ game: target, priceFeed: ORACLE_FEED_T7 })
      .instruction();
  }

  function settleWindowIx(target: anchor.web3.PublicKey) {
    return program.methods
      .settleWindow()
      .accountsPartial({ game: target, priceFeed: ORACLE_FEED_T7 })
      .instruction();
  }

  function finishTimeoutIx(target: anchor.web3.PublicKey) {
    return program.methods
      .finishTimeout()
      .accountsPartial({ game: target })
      .instruction();
  }

  async function waitUntilUnixTime(ts: number) {
    for (;;) {
      if ((await getClockUnixTimestamp()) >= ts) return;
      await sleep(250);
    }
  }

  before(async () => {
    await createLobbyIx(lobby);
    for (let i = 0; i < 5; i++) {
      const { player } = await fundedPlayer(STAKE);
      await joinLobbyIx(lobby, player);
      players.push(player);
    }
    await program.methods
      .startGame(5)
      .accountsPartial({
        player: players[0].publicKey,
        lobby,
        game: gamePda(lobby),
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([players[0]])
      .rpc();
  });

  it("rejects finish_timeout before the game is live", async () => {
    await expectError(sendTx([await finishTimeoutIx(game)]), "GameNotLive");
    const g = await program.account.game.fetch(game);
    assert.deepEqual(g.status, { created: {} });
  });

  it("rejects finish_timeout while a window is in flight and before the time cap", async () => {
    await sendTx(
      [
        await openWindowIx(game),
        await predictIx(game, players[0], players[0].publicKey, 1),
        await predictIx(game, players[1], players[1].publicKey, 2),
      ],
      [players[0], players[1]]
    );

    await expectError(sendTx([await finishTimeoutIx(game)]), "WrongPhase");

    let g = await program.account.game.fetch(game);
    await waitUntilUnixTime(g.commitDeadline.toNumber());
    await sendTx([await lockWindowIx(game)]);

    await expectError(sendTx([await finishTimeoutIx(game)]), "WrongPhase");

    g = await program.account.game.fetch(game);
    await waitUntilUnixTime(g.settleAt.toNumber());
    await sendTx([await settleWindowIx(game)]);

    g = await program.account.game.fetch(game);
    assert.deepEqual(g.status, { live: {} });
    assert.deepEqual(g.phase, { idle: {} });
    assert.deepEqual(g.lives, [3, 3, 3, 3, 3]);

    await expectError(sendTx([await finishTimeoutIx(game)]), "RoundNotOver");
    const unchanged = await program.account.game.fetch(game);
    assert.deepEqual(unchanged.status, { live: {} });
    assert.equal(unchanged.winnersMask, 0);
  });

  it("times out at round_ends_at with tied leaders and blocks further play", async () => {
    const before = await program.account.game.fetch(game);
    await waitUntilUnixTime(before.roundEndsAt.toNumber());

    await sendTx([await finishTimeoutIx(game)]);

    const g = await program.account.game.fetch(game);
    assert.deepEqual(g.status, { finished: {} });
    assert.deepEqual(g.phase, { idle: {} });
    // All 5 players tied at 3 lives -> tied leaders mask 0b11111.
    assert.equal(g.winnersMask, 0b11111);
    assert.deepEqual(g.lives, [3, 3, 3, 3, 3]);

    await expectError(sendTx([await finishTimeoutIx(game)]), "GameNotLive");
    await expectError(sendTx([await openWindowIx(game)]), "GameNotLive");
    await expectError(sendTx([await lockWindowIx(game)]), "GameNotLive");
    await expectError(sendTx([await settleWindowIx(game)]), "GameNotLive");
    await expectError(
      sendTx(
        [await predictIx(game, players[2], players[2].publicKey, 1)],
        [players[2]]
      ),
      "GameNotLive"
    );
  });
});

describe("T8 finalize_game + settle_payout", () => {
  const ORACLE_FEED = new anchor.web3.PublicKey(
    "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu"
  );
  const ORACLE_PROGRAM = new anchor.web3.PublicKey(
    "PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd"
  );
  const UP = 1;
  const DOWN = 2;

  let feeAta: anchor.web3.PublicKey;

  function setPriceIx(price: number) {
    const data = Buffer.alloc(9);
    data[0] = 0;
    data.writeBigInt64LE(BigInt(price), 1);
    return new anchor.web3.TransactionInstruction({
      programId: ORACLE_PROGRAM,
      keys: [{ pubkey: ORACLE_FEED, isSigner: false, isWritable: true }],
      data,
    });
  }

  function openWindowIx(game: anchor.web3.PublicKey) {
    return program.methods
      .openWindow()
      .accountsPartial({ game })
      .instruction();
  }

  function predictIx(
    game: anchor.web3.PublicKey,
    signer: anchor.web3.Keypair,
    player: anchor.web3.PublicKey,
    direction: number
  ) {
    return program.methods
      .predict(direction)
      .accountsPartial({
        payer: signer.publicKey,
        game,
        player,
        sessionToken: null,
      })
      .instruction();
  }

  function lockWindowIx(game: anchor.web3.PublicKey) {
    return program.methods
      .lockWindow()
      .accountsPartial({ game, priceFeed: ORACLE_FEED })
      .instruction();
  }

  function settleWindowIx(game: anchor.web3.PublicKey) {
    return program.methods
      .settleWindow()
      .accountsPartial({ game, priceFeed: ORACLE_FEED })
      .instruction();
  }

  function finishTimeoutIx(game: anchor.web3.PublicKey) {
    return program.methods
      .finishTimeout()
      .accountsPartial({ game })
      .instruction();
  }

  function finalizeGameIx(game: anchor.web3.PublicKey) {
    return program.methods
      .finalizeGame()
      .accountsPartial({ payer: admin, game })
      .instruction();
  }

  async function buildSettlePayoutIx(
    lobbyId: number,
    overrides: {
      playerOwners?: anchor.web3.PublicKey[];
      includeFee?: boolean;
    } = {}
  ) {
    const lobby = lobbyPda(lobbyId);
    const game = gamePda(lobby);
    const lobbyAcc = await program.account.lobby.fetch(lobby);
    const playerOwners =
      overrides.playerOwners ?? lobbyAcc.players.slice(0, lobbyAcc.joined);
    const remaining = playerOwners.map((owner) => ({
      pubkey: ataFor(owner),
      isWritable: true,
      isSigner: false,
    }));
    if (overrides.includeFee !== false) {
      remaining.push({ pubkey: feeAta, isWritable: true, isSigner: false });
    }
    return program.methods
      .settlePayout()
      .accountsPartial({
        caller: admin,
        config: configPda,
        lobby,
        game,
        mint,
        vault: vaultAta(lobby),
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .remainingAccounts(remaining)
      .instruction();
  }

  async function tokenAmount(owner: anchor.web3.PublicKey) {
    return BigInt((await getAccount(provider.connection, ataFor(owner))).amount);
  }

  async function waitUntilUnixTime(ts: number) {
    for (;;) {
      if ((await getClockUnixTimestamp()) >= ts) return;
      await sleep(250);
    }
  }

  async function createActiveGame(lobbyId: number) {
    const lobby = lobbyPda(lobbyId);
    const game = gamePda(lobby);
    await createLobbyIx(lobby);
    const keys: anchor.web3.Keypair[] = [];
    for (let i = 0; i < 5; i++) {
      const { player } = await fundedPlayer(STAKE);
      await joinLobbyIx(lobby, player);
      keys.push(player);
    }
    await program.methods
      .startGame(5)
      .accountsPartial({
        player: keys[0].publicKey,
        lobby,
        game,
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([keys[0]])
      .rpc();
    return { lobby, game, keys };
  }

  async function playWindow(
    game: anchor.web3.PublicKey,
    keys: anchor.web3.Keypair[],
    predictions: Array<[number, number]>,
    openPrice: number,
    settlePrice: number
  ) {
    const ixs = [await openWindowIx(game)];
    const signers: anchor.web3.Keypair[] = [];
    for (const [slot, direction] of predictions) {
      ixs.push(
        await predictIx(game, keys[slot], keys[slot].publicKey, direction)
      );
      signers.push(keys[slot]);
    }
    await sendTx(ixs, signers);

    let g = await program.account.game.fetch(game);
    await waitUntilUnixTime(g.commitDeadline.toNumber());
    await sendTx([setPriceIx(openPrice), await lockWindowIx(game)]);

    g = await program.account.game.fetch(game);
    await waitUntilUnixTime(g.settleAt.toNumber());
    await sendTx([setPriceIx(settlePrice), await settleWindowIx(game)]);
    return program.account.game.fetch(game);
  }

  before(async () => {
    const info = await getOrCreateAssociatedTokenAccount(
      provider.connection,
      payer,
      mint,
      feeRecipient
    );
    feeAta = info.address;
  });

  describe("T8a single winner (lobby #10)", () => {
    const lobby = lobbyPda(10);
    const game = gamePda(lobby);
    let keys: anchor.web3.Keypair[] = [];

    before(async () => {
      ({ keys } = await createActiveGame(10));
    });

    it("rejects finalize_game and settle_payout before the game is finished", async () => {
      await expectError(sendTx([await finalizeGameIx(game)]), "GameNotFinished");
      await expectError(
        sendTx([await buildSettlePayoutIx(10)]),
        "GameNotFinished"
      );

      const g = await program.account.game.fetch(game);
      assert.deepEqual(g.status, { created: {} });
    });

    it("resolves three rising windows to a single winner", async () => {
      const allDownOthers: Array<[number, number]> = [
        [0, UP],
        [1, DOWN],
        [2, DOWN],
        [3, DOWN],
        [4, DOWN],
      ];

      let g = await playWindow(game, keys, allDownOthers, 500_000_000, 501_000_000);
      assert.deepEqual(g.lives, [3, 2, 2, 2, 2]);
      assert.equal(g.openPrice.toNumber(), 500_000_000);
      assert.equal(g.settlePrice.toNumber(), 501_000_000);
      assert.deepEqual(g.status, { live: {} });
      assert.deepEqual(g.phase, { idle: {} });
      assert.equal(g.winnersMask, 0);

      // Still live: finalize/settle forbidden (above); window 2.
      g = await playWindow(game, keys, allDownOthers, 502_000_000, 503_000_000);
      assert.deepEqual(g.lives, [3, 1, 1, 1, 1]);
      assert.deepEqual(g.status, { live: {} });

      g = await playWindow(game, keys, allDownOthers, 504_000_000, 505_000_000);
      assert.deepEqual(g.lives, [3, 0, 0, 0, 0]);
      assert.deepEqual(g.status, { finished: {} });
      assert.deepEqual(g.phase, { idle: {} });
      assert.equal(g.winnersMask, 0b00001);
    });

    it("rejects wrong payout ATAs and missing fee account without moving funds", async () => {
      const swapped = [
        keys[1].publicKey,
        keys[0].publicKey,
        keys[2].publicKey,
        keys[3].publicKey,
        keys[4].publicKey,
      ];
      await expectError(
        sendTx([await buildSettlePayoutIx(10, { playerOwners: swapped })]),
        "Unauthorized"
      );
      await expectError(
        sendTx([await buildSettlePayoutIx(10, { includeFee: false })]),
        "InvalidPayoutAccounts"
      );

      const g = await program.account.game.fetch(game);
      assert.deepEqual(g.status, { finished: {} });
      const vault = await getAccount(provider.connection, vaultAta(lobby));
      assert.equal(BigInt(vault.amount), 5_000_000n);
    });

    it("pays 4.96 USDC to the winner, 0.04 fee, closes vault, blocks double settle", async () => {
      const before = await Promise.all(keys.map((k) => tokenAmount(k.publicKey)));
      const feeBefore = await tokenAmount(feeRecipient);

      await sendTx([await buildSettlePayoutIx(10)]);

      const after = await Promise.all(keys.map((k) => tokenAmount(k.publicKey)));
      assert.equal(after[0] - before[0], 4_960_000n);
      for (let i = 1; i < 5; i++) {
        assert.equal(after[i], before[i]);
      }
      const feeAfter = await tokenAmount(feeRecipient);
      assert.equal(feeAfter - feeBefore, 40_000n);

      const g = await program.account.game.fetch(game);
      const l = await program.account.lobby.fetch(lobby);
      assert.deepEqual(g.status, { settled: {} });
      assert.deepEqual(l.status, { settled: {} });
      assert.isNull(
        await provider.connection.getAccountInfo(vaultAta(lobby)),
        "vault should be closed"
      );

      await expectError(
        sendTx([await buildSettlePayoutIx(10)]),
        "AlreadySettled"
      );
    });
  });

  describe("T8b all eliminated (lobby #11)", () => {
    const lobby = lobbyPda(11);
    let game: anchor.web3.PublicKey;
    let keys: anchor.web3.Keypair[] = [];

    before(async () => {
      const created = await createActiveGame(11);
      game = created.game;
      keys = created.keys;
    });

    it("eliminates everyone after three falling windows and refunds each stake", async () => {
      const allUp: Array<[number, number]> = [
        [0, UP],
        [1, UP],
        [2, UP],
        [3, UP],
        [4, UP],
      ];

      let g = await playWindow(game, keys, allUp, 600_000_000, 599_000_000);
      assert.deepEqual(g.lives, [2, 2, 2, 2, 2]);

      g = await playWindow(game, keys, allUp, 598_000_000, 597_000_000);
      assert.deepEqual(g.lives, [1, 1, 1, 1, 1]);

      g = await playWindow(game, keys, allUp, 596_000_000, 595_000_000);
      assert.deepEqual(g.lives, [0, 0, 0, 0, 0]);
      assert.deepEqual(g.status, { finished: {} });
      assert.deepEqual(g.phase, { idle: {} });
      assert.equal(g.winnersMask, 0);

      const before = await Promise.all(keys.map((k) => tokenAmount(k.publicKey)));
      const feeBefore = await tokenAmount(feeRecipient);

      await sendTx([await buildSettlePayoutIx(11)]);

      const after = await Promise.all(keys.map((k) => tokenAmount(k.publicKey)));
      for (let i = 0; i < 5; i++) {
        assert.equal(after[i] - before[i], 1_000_000n, `slot ${i} refund`);
      }
      assert.equal(await tokenAmount(feeRecipient), feeBefore);
      assert.isNull(await provider.connection.getAccountInfo(vaultAta(lobby)));

      const l = await program.account.lobby.fetch(lobby);
      assert.deepEqual(l.status, { settled: {} });
      assert.deepEqual(g.status, { finished: {} });
    });
  });

  describe("T8c tied leaders split at timeout (lobby #12)", () => {
    const lobby = lobbyPda(12);
    let game: anchor.web3.PublicKey;
    let keys: anchor.web3.Keypair[] = [];

    before(async () => {
      const created = await createActiveGame(12);
      game = created.game;
      keys = created.keys;
    });

    it("times out with two tied leaders and splits the pot 50/50 without fee", async () => {
      const twoUpThreeDown: Array<[number, number]> = [
        [0, UP],
        [1, UP],
        [2, DOWN],
        [3, DOWN],
        [4, DOWN],
      ];

      let g = await playWindow(game, keys, twoUpThreeDown, 700_000_000, 701_000_000);
      assert.deepEqual(g.lives, [3, 3, 2, 2, 2]);
      g = await playWindow(game, keys, twoUpThreeDown, 702_000_000, 703_000_000);
      assert.deepEqual(g.lives, [3, 3, 1, 1, 1]);
      g = await playWindow(game, keys, twoUpThreeDown, 704_000_000, 705_000_000);
      assert.deepEqual(g.lives, [3, 3, 0, 0, 0]);
      assert.deepEqual(g.status, { live: {} });
      assert.equal(g.winnersMask, 0);

      await expectError(sendTx([await finalizeGameIx(game)]), "GameNotFinished");

      await waitUntilUnixTime(g.roundEndsAt.toNumber());
      await sendTx([await finishTimeoutIx(game)]);

      g = await program.account.game.fetch(game);
      assert.deepEqual(g.status, { finished: {} });
      assert.equal(g.winnersMask, 0b00011);

      const before = await Promise.all(keys.map((k) => tokenAmount(k.publicKey)));
      const feeBefore = await tokenAmount(feeRecipient);

      await sendTx([await buildSettlePayoutIx(12)]);

      const after = await Promise.all(keys.map((k) => tokenAmount(k.publicKey)));
      assert.equal(after[0] - before[0], 2_500_000n);
      assert.equal(after[1] - before[1], 2_500_000n);
      for (let i = 2; i < 5; i++) {
        assert.equal(after[i], before[i]);
      }
      assert.equal(await tokenAmount(feeRecipient), feeBefore);
      assert.isNull(await provider.connection.getAccountInfo(vaultAta(lobby)));
    });
  });

  describe("T8d five-way tied leaders payout (T7 lobby #9)", () => {
    it("refunds each of the five tied leaders their stake", async () => {
      const lobby = lobbyPda(9);
      const game = gamePda(lobby);
      const l = await program.account.lobby.fetch(lobby);
      const g = await program.account.game.fetch(game);
      assert.deepEqual(g.status, { finished: {} });
      assert.equal(g.winnersMask, 0b11111);
      assert.deepEqual(l.status, { active: {} });

      const before = await Promise.all(
        l.players.map((p) => tokenAmount(p))
      );
      const feeBefore = await tokenAmount(feeRecipient);

      await sendTx([await buildSettlePayoutIx(9)]);

      const after = await Promise.all(
        l.players.map((p) => tokenAmount(p))
      );
      for (let i = 0; i < 5; i++) {
        assert.equal(after[i] - before[i], 1_000_000n, `slot ${i} refund`);
      }
      assert.equal(await tokenAmount(feeRecipient), feeBefore);
      assert.isNull(await provider.connection.getAccountInfo(vaultAta(lobby)));

      const lAfter = await program.account.lobby.fetch(lobby);
      const gAfter = await program.account.game.fetch(game);
      assert.deepEqual(lAfter.status, { settled: {} });
      assert.deepEqual(gAfter.status, { settled: {} });

      await expectError(
        sendTx([await buildSettlePayoutIx(9)]),
        "AlreadySettled"
      );
    });
  });
});

describe("T9 2-5 player lobbies", () => {
  const ORACLE_FEED = new anchor.web3.PublicKey(
    "ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu"
  );
  const ORACLE_PROGRAM = new anchor.web3.PublicKey(
    "PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd"
  );
  const UP = 1;
  const DOWN = 2;
  let feeAta: anchor.web3.PublicKey;

  function setPriceIx(price: number) {
    const data = Buffer.alloc(9);
    data[0] = 0;
    data.writeBigInt64LE(BigInt(price), 1);
    return new anchor.web3.TransactionInstruction({
      programId: ORACLE_PROGRAM,
      keys: [{ pubkey: ORACLE_FEED, isSigner: false, isWritable: true }],
      data,
    });
  }

  function openWindowIx(game: anchor.web3.PublicKey) {
    return program.methods
      .openWindow()
      .accountsPartial({ game })
      .instruction();
  }

  function predictIx(
    game: anchor.web3.PublicKey,
    signer: anchor.web3.Keypair,
    player: anchor.web3.PublicKey,
    direction: number
  ) {
    return program.methods
      .predict(direction)
      .accountsPartial({
        payer: signer.publicKey,
        game,
        player,
        sessionToken: null,
      })
      .instruction();
  }

  function lockWindowIx(game: anchor.web3.PublicKey) {
    return program.methods
      .lockWindow()
      .accountsPartial({ game, priceFeed: ORACLE_FEED })
      .instruction();
  }

  function settleWindowIx(game: anchor.web3.PublicKey) {
    return program.methods
      .settleWindow()
      .accountsPartial({ game, priceFeed: ORACLE_FEED })
      .instruction();
  }

  function startGameIx(
    lobby: anchor.web3.PublicKey,
    signer: anchor.web3.Keypair,
    intervalSecs = 5
  ) {
    return program.methods
      .startGame(intervalSecs)
      .accountsPartial({
        player: signer.publicKey,
        lobby,
        game: gamePda(lobby),
        systemProgram: anchor.web3.SystemProgram.programId,
      })
      .signers([signer])
      .rpc();
  }

  async function buildSettlePayoutIx(
    lobbyId: number,
    overrides: {
      playerOwners?: anchor.web3.PublicKey[];
      includeFee?: boolean;
    } = {}
  ) {
    const lobby = lobbyPda(lobbyId);
    const game = gamePda(lobby);
    const lobbyAcc = await program.account.lobby.fetch(lobby);
    const playerOwners =
      overrides.playerOwners ?? lobbyAcc.players.slice(0, lobbyAcc.joined);
    const remaining = playerOwners.map((owner) => ({
      pubkey: ataFor(owner),
      isWritable: true,
      isSigner: false,
    }));
    if (overrides.includeFee !== false) {
      remaining.push({ pubkey: feeAta, isWritable: true, isSigner: false });
    }
    return program.methods
      .settlePayout()
      .accountsPartial({
        caller: admin,
        config: configPda,
        lobby,
        game,
        mint,
        vault: vaultAta(lobby),
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .remainingAccounts(remaining)
      .instruction();
  }

  async function tokenAmount(owner: anchor.web3.PublicKey) {
    return BigInt((await getAccount(provider.connection, ataFor(owner))).amount);
  }

  async function waitUntilUnixTime(ts: number) {
    for (;;) {
      if ((await getClockUnixTimestamp()) >= ts) return;
      await sleep(250);
    }
  }

  async function playWindow(
    game: anchor.web3.PublicKey,
    keys: anchor.web3.Keypair[],
    predictions: Array<[number, number]>,
    openPrice: number,
    settlePrice: number
  ) {
    const ixs = [await openWindowIx(game)];
    const signers: anchor.web3.Keypair[] = [];
    for (const [slot, direction] of predictions) {
      ixs.push(
        await predictIx(game, keys[slot], keys[slot].publicKey, direction)
      );
      signers.push(keys[slot]);
    }
    await sendTx(ixs, signers);

    let g = await program.account.game.fetch(game);
    await waitUntilUnixTime(g.commitDeadline.toNumber());
    await sendTx([setPriceIx(openPrice), await lockWindowIx(game)]);

    g = await program.account.game.fetch(game);
    await waitUntilUnixTime(g.settleAt.toNumber());
    await sendTx([setPriceIx(settlePrice), await settleWindowIx(game)]);
    return program.account.game.fetch(game);
  }

  before(async () => {
    const info = await getOrCreateAssociatedTokenAccount(
      provider.connection,
      payer,
      mint,
      feeRecipient
    );
    feeAta = info.address;
  });

  it("starts with two players, blocks late joins, and pays a 2-player pot", async () => {
    const lobby = lobbyPda(13);
    const game = gamePda(lobby);
    await createLobbyIx(lobby);

    const { player: p0 } = await fundedPlayer(2 * STAKE);
    await joinLobbyIx(lobby, p0);
    await expectError(startGameIx(lobby, p0), "LobbyNotActive");

    const { player: p1 } = await fundedPlayer(2 * STAKE);
    await joinLobbyIx(lobby, p1);

    let lobbyAcc = await program.account.lobby.fetch(lobby);
    assert.equal(lobbyAcc.joined, 2);
    assert.deepEqual(lobbyAcc.status, { waiting: {} });

    await startGameIx(lobby, p1);

    const g = await program.account.game.fetch(game);
    assert.deepEqual(g.lives, [3, 3, 0, 0, 0]);
    assert.deepEqual(g.predictions, [0, 0, 0, 0, 0]);
    assert.ok(g.players[0].equals(p0.publicKey));
    assert.ok(g.players[1].equals(p1.publicKey));
    for (let i = 2; i < 5; i++) {
      assert.ok(g.players[i].equals(anchor.web3.PublicKey.default));
    }
    lobbyAcc = await program.account.lobby.fetch(lobby);
    assert.deepEqual(lobbyAcc.status, { active: {} });
    assert.ok(lobbyAcc.game.equals(game));

    const { player: late } = await fundedPlayer(2 * STAKE);
    await expectError(joinLobbyIx(lobby, late), "LobbyNotWaiting");
    await expectError(
      startGameIx(lobby, p0),
      /already in use|already initialized|GameAlreadyStarted/i
    );

    const keys = [p0, p1];
    const predictions: Array<[number, number]> = [
      [0, UP],
      [1, DOWN],
    ];
    let live = await playWindow(game, keys, predictions, 510_000_000, 511_000_000);
    assert.deepEqual(live.lives, [3, 2, 0, 0, 0]);
    assert.deepEqual(live.status, { live: {} });
    live = await playWindow(game, keys, predictions, 512_000_000, 513_000_000);
    assert.deepEqual(live.lives, [3, 1, 0, 0, 0]);
    assert.deepEqual(live.status, { live: {} });
    live = await playWindow(game, keys, predictions, 514_000_000, 515_000_000);
    assert.deepEqual(live.lives, [3, 0, 0, 0, 0]);
    assert.deepEqual(live.status, { finished: {} });
    assert.equal(live.winnersMask, 0b00001);

    await expectError(
      sendTx([
        await buildSettlePayoutIx(13, {
          playerOwners: [p1.publicKey, p0.publicKey],
        }),
      ]),
      "Unauthorized"
    );
    await expectError(
      sendTx([await buildSettlePayoutIx(13, { includeFee: false })]),
      "InvalidPayoutAccounts"
    );

    const before0 = await tokenAmount(p0.publicKey);
    const before1 = await tokenAmount(p1.publicKey);
    const feeBefore = await tokenAmount(feeRecipient);

    await sendTx([await buildSettlePayoutIx(13)]);

    assert.equal((await tokenAmount(p0.publicKey)) - before0, 1_990_000n);
    assert.equal(await tokenAmount(p1.publicKey), before1);
    assert.equal((await tokenAmount(feeRecipient)) - feeBefore, 10_000n);
    assert.isNull(await provider.connection.getAccountInfo(vaultAta(lobby)));

    live = await program.account.game.fetch(game);
    lobbyAcc = await program.account.lobby.fetch(lobby);
    assert.deepEqual(live.status, { settled: {} });
    assert.deepEqual(lobbyAcc.status, { settled: {} });
    await expectError(
      sendTx([await buildSettlePayoutIx(13)]),
      "AlreadySettled"
    );
  });

  it("starts with three or four players and leaves inactive slots dead", async () => {
    for (const [lobbyId, count] of [
      [14, 3],
      [15, 4],
    ] as const) {
      const lobby = lobbyPda(lobbyId);
      const game = gamePda(lobby);
      await createLobbyIx(lobby);
      const players: anchor.web3.Keypair[] = [];
      for (let i = 0; i < count; i++) {
        const { player } = await fundedPlayer(2 * STAKE);
        await joinLobbyIx(lobby, player);
        players.push(player);
      }

      let lobbyAcc = await program.account.lobby.fetch(lobby);
      assert.equal(lobbyAcc.joined, count);
      assert.deepEqual(lobbyAcc.status, { waiting: {} });

      await startGameIx(lobby, players[count - 1], 10);

      const g = await program.account.game.fetch(game);
      assert.deepEqual(
        g.lives,
        [0, 1, 2, 3, 4].map((slot) => (slot < count ? 3 : 0))
      );
      assert.equal(g.intervalSecs, 10);
      for (let slot = 0; slot < 5; slot++) {
        assert.ok(
          g.players[slot].equals(
            slot < count ? players[slot].publicKey : anchor.web3.PublicKey.default
          )
        );
      }
      lobbyAcc = await program.account.lobby.fetch(lobby);
      assert.deepEqual(lobbyAcc.status, { active: {} });
    }
  });
});
