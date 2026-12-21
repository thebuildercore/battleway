import { PublicKey } from '@solana/web3.js';
import type { GameEngine } from '../game/GameEngine';
import type { MarketDirection, RoomSnapshot } from '../game/types';
import {
  BattlewayRpcClient,
  type BrowserSolanaWallet,
  CONFIG_PDA,
  DEFAULT_PUBKEY_STR,
  buildCreateLobbyIx,
  buildDelegateGameIx,
  buildFinalizeGameIx,
  buildFinishTimeoutIx,
  buildJoinLobbyIx,
  buildLockWindowIx,
  buildOpenWindowIx,
  buildPredictIx,
  buildSettlePayoutIx,
  buildSettleWindowIx,
  buildStartGameIx,
  createAtaIdempotentIx,
  deriveAta,
  deriveGamePda,
  deriveLobbyPda,
  detectBrowserWallet,
  parseAnchorError,
} from '../solana/BattlewayClient';
import {
  type BattlewayConfigAccount,
  type BattlewayGameAccount,
  type BattlewayLobbyAccount,
  type DelegationStatus,
  type OnChainViewState,
  type OraclePriceData,
} from '../solana/BattlewayProgramTypes';
import { BATTLEWAY_CONFIG, shortKey } from '../solana/config';
import { mapOnChainGameToSnapshot } from '../solana/MagicBlockBridge';

export type OnChainUpdateListener = (
  snapshot: RoomSnapshot,
  viewState: OnChainViewState,
  feedMessage?: string
) => void;

export class OnChainMatchController {
  private engine: GameEngine;
  private onUpdate: OnChainUpdateListener;
  private rpc: BattlewayRpcClient;

  private wallet: BrowserSolanaWallet | null = null;
  private providerName: string | null = null;
  private walletPubkey: string | null = null;
  private solBalance = 0;
  private usdcBalance = 0n;

  private config: BattlewayConfigAccount | null = null;
  private lobbies: BattlewayLobbyAccount[] = [];
  private selectedLobbyId: string | null = null;
  private game: BattlewayGameAccount | null = null;
  private gameBaseOwner: string | null = null;
  private delegation: DelegationStatus = {
    isDelegated: false,
    fqdn: null,
    erRpcUrl: null,
  };
  private oraclePrice: OraclePriceData | null = null;

  private pendingAction: string | null = null;
  private autoKeeper = false;
  private selectedIntervalSecs: 5 | 10 = 5;
  private lastError: string | null = null;
  private lastTx: OnChainViewState['lastTx'] = null;
  private statusText = 'CONNECT WALLET OR BROWSE DEVNET LOBBIES';
  private lastFeed = 'DEVNET LIVE — PROGRAM 59Ez…Lx4m';

  private active = false;
  private pollTimer: number | null = null;
  private tickTimer: number | null = null;
  private keeperBusy = false;

  constructor(engine: GameEngine, onUpdate: OnChainUpdateListener) {
    this.engine = engine;
    this.onUpdate = onUpdate;
    this.rpc = new BattlewayRpcClient();
  }

  public start(initialLobbyId?: string | null): void {
    this.selectedLobbyId = initialLobbyId ?? null;
    this.active = true;
    void this.trySilentWalletReconnect();
    void this.refreshAll();
    this.stopTimers();
    this.pollTimer = window.setInterval(() => {
      if (this.active && !this.pendingAction) {
        void this.refreshAll();
      }
    }, 2500);
    this.tickTimer = window.setInterval(() => {
      if (this.active) {
        this.emit();
        void this.maybeRunKeeper();
      }
    }, 500);
  }

  public stop(): void {
    this.active = false;
    this.stopTimers();
  }

  private stopTimers(): void {
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  public getViewState(): OnChainViewState {
    const selectedLobby =
      this.lobbies.find((l) => l.id.toString() === this.selectedLobbyId) ?? null;
    return {
      wallet: {
        connected: Boolean(this.walletPubkey),
        providerName: this.providerName,
        publicKey: this.walletPubkey,
        solBalance: this.solBalance,
        usdcBalance: this.usdcBalance,
      },
      config: this.config,
      lobbies: this.lobbies,
      selectedLobbyId: this.selectedLobbyId,
      selectedLobby,
      game: this.game,
      gameBaseOwner: this.gameBaseOwner,
      delegation: this.delegation,
      oraclePrice: this.oraclePrice,
      pendingAction: this.pendingAction,
      autoKeeper: this.autoKeeper,
      selectedIntervalSecs: this.selectedIntervalSecs,
      lastError: this.lastError,
      lastTx: this.lastTx,
      statusText: this.statusText,
      nowSecs: Math.floor(Date.now() / 1000),
    };
  }

  private emit(feedMessage?: string): void {
    if (feedMessage) {
      this.lastFeed = feedMessage;
    }
    const state = this.getViewState();
    const snapshot = mapOnChainGameToSnapshot(
      this.game,
      state.selectedLobby,
      this.oraclePrice,
      this.walletPubkey,
      state.nowSecs
    );
    this.engine.syncRoomState(snapshot);
    this.onUpdate(snapshot, state, this.lastFeed);
  }

  private async trySilentWalletReconnect(): Promise<void> {
    const detected = detectBrowserWallet();
    if (!detected) return;
    try {
      const resp = await detected.provider.connect({ onlyIfTrusted: true });
      this.wallet = detected.provider;
      this.providerName = detected.name;
      this.walletPubkey = resp.publicKey.toBase58();
      this.attachWalletListeners(detected.provider);
      await this.refreshWalletBalances();
      this.emit(`WALLET CONNECTED: ${shortKey(this.walletPubkey)}`);
    } catch {
      // Wallet not pre-authorized yet — ignore silently.
    }
  }

  private attachWalletListeners(provider: BrowserSolanaWallet): void {
    provider.on?.('accountChanged', (pk: unknown) => {
      if (pk && typeof (pk as PublicKey).toBase58 === 'function') {
        this.walletPubkey = (pk as PublicKey).toBase58();
        void this.refreshWalletBalances();
      } else {
        this.walletPubkey = null;
        this.solBalance = 0;
        this.usdcBalance = 0n;
      }
      this.emit();
    });
    provider.on?.('disconnect', () => {
      this.walletPubkey = null;
      this.solBalance = 0;
      this.usdcBalance = 0n;
      this.emit('WALLET DISCONNECTED');
    });
  }

  public async connectWallet(): Promise<void> {
    this.lastError = null;
    const detected = detectBrowserWallet();
    if (!detected) {
      this.lastError = 'No Solana wallet extension found. Install Phantom, Solflare, or Backpack.';
      this.emit(this.lastError);
      return;
    }
    try {
      const resp = await detected.provider.connect();
      this.wallet = detected.provider;
      this.providerName = detected.name;
      this.walletPubkey = resp.publicKey.toBase58();
      this.attachWalletListeners(detected.provider);
      await this.refreshWalletBalances();
      this.statusText = `${detected.name} connected (${shortKey(this.walletPubkey)})`;
      this.emit(`WALLET CONNECTED: ${shortKey(this.walletPubkey)}`);
    } catch (err) {
      this.lastError = parseAnchorError(err);
      this.emit(this.lastError);
    }
  }

  public async disconnectWallet(): Promise<void> {
    try {
      await this.wallet?.disconnect();
    } catch {
      // Ignore disconnect errors.
    }
    this.wallet = null;
    this.providerName = null;
    this.walletPubkey = null;
    this.solBalance = 0;
    this.usdcBalance = 0n;
    this.statusText = 'WALLET DISCONNECTED';
    this.emit('WALLET DISCONNECTED');
  }

  public selectLobby(lobbyId: string | null): void {
    this.selectedLobbyId = lobbyId;
    this.game = null;
    this.gameBaseOwner = null;
    this.delegation = { isDelegated: false, fqdn: null, erRpcUrl: null };
    this.lastError = null;
    this.emit(lobbyId ? `SELECTED LOBBY #${lobbyId}` : 'BACK TO LOBBY BROWSER');
    if (lobbyId) {
      void this.refreshAll();
    }
  }

  public setIntervalSecs(intervalSecs: 5 | 10): void {
    this.selectedIntervalSecs = intervalSecs;
    this.emit();
  }

  public setAutoKeeper(enabled: boolean): void {
    this.autoKeeper = enabled;
    this.emit(enabled ? 'AUTO-KEEPER ENABLED (ER CRANKS)' : 'AUTO-KEEPER DISABLED');
  }

  private async refreshWalletBalances(): Promise<void> {
    if (!this.walletPubkey) return;
    const mintPk = this.config ? new PublicKey(this.config.mint) : new PublicKey(BATTLEWAY_CONFIG.mint);
    const { solBalance, usdcBalance } = await this.rpc.fetchWalletBalances(
      new PublicKey(this.walletPubkey),
      mintPk
    );
    this.solBalance = solBalance;
    this.usdcBalance = usdcBalance;
  }

  public async refreshAll(): Promise<void> {
    try {
      const [config, lobbies] = await Promise.all([
        this.rpc.fetchConfig(),
        this.rpc.fetchLobbies(),
      ]);
      this.config = config;
      this.lobbies = lobbies;

      if (this.walletPubkey) {
        await this.refreshWalletBalances();
      }

      const selectedLobby =
        this.lobbies.find((l) => l.id.toString() === this.selectedLobbyId) ?? null;

      if (selectedLobby && selectedLobby.game !== DEFAULT_PUBKEY_STR) {
        const gamePk = new PublicKey(selectedLobby.game);
        const delegation = await this.rpc.getDelegationStatus(gamePk);
        this.delegation = delegation;
        const [{ game, baseOwner }, oraclePrice] = await Promise.all([
          this.rpc.fetchGameAndOwner(gamePk, delegation),
          this.rpc.fetchOraclePrice(delegation.erRpcUrl),
        ]);
        this.game = game;
        this.gameBaseOwner = baseOwner;
        this.oraclePrice = oraclePrice;
      } else {
        this.game = null;
        this.gameBaseOwner = null;
        this.delegation = { isDelegated: false, fqdn: null, erRpcUrl: null };
        this.oraclePrice = await this.rpc.fetchOraclePrice(null);
      }

      this.statusText = this.describeStatus(selectedLobby);
      this.emit();
    } catch (err) {
      this.lastError = parseAnchorError(err);
      this.emit();
    }
  }

  private describeStatus(lobby: BattlewayLobbyAccount | null): string {
    if (!this.config) return 'CONFIG PDA NOT FOUND ON DEVNET';
    if (!lobby) return `${this.lobbies.length} LOBBIES ON DEVNET • CONFIG ${shortKey(CONFIG_PDA.toBase58(), 3)}`;
    if (!this.game) {
      const min = BATTLEWAY_CONFIG.minPlayers;
      const max = BATTLEWAY_CONFIG.maxPlayers;
      if (lobby.status === 'Waiting') {
        if (lobby.joined < min) {
          return `LOBBY #${lobby.id} WAITING (${lobby.joined}/${max} PLAYERS • NEED ${min - lobby.joined} MORE)`;
        }
        return `LOBBY #${lobby.id} READY (${lobby.joined}/${max} PLAYERS • START OR WAIT)`;
      }
      if (lobby.status === 'Active') {
        return `LOBBY #${lobby.id} FULL (${lobby.joined}/${max}) — START GAME`;
      }
      return `LOBBY #${lobby.id} ${lobby.status.toUpperCase()}`;
    }
    if (!this.delegation.isDelegated && this.game.status === 'Created') {
      return `GAME CREATED — DELEGATE TO MAGICBLOCK ER`;
    }
    if (this.game.status === 'Created') return 'GAME DELEGATED — OPEN FIRST WINDOW';
    if (this.game.status === 'Live') {
      if (this.game.phase === 'Committing') return `WINDOW #${this.game.windowIndex}: PREDICT UP OR DOWN`;
      if (this.game.phase === 'Moving') return `WINDOW #${this.game.windowIndex}: LOCKED — WATCH SOL/USD`;
      return `BETWEEN WINDOWS — OPEN NEXT OR TIMEOUT`;
    }
    if (this.game.status === 'Finished') {
      return this.delegation.isDelegated
        ? 'GAME FINISHED — FINALIZE (COMMIT & UNDELEGATE)'
        : 'UNDELEGATED ON BASE — SETTLE PAYOUT';
    }
    return 'PAYOUT SETTLED ON-CHAIN';
  }

  private requireWallet(): BrowserSolanaWallet {
    if (!this.wallet || !this.walletPubkey) {
      throw new Error('Connect a Solana wallet first.');
    }
    return this.wallet;
  }

  private async runTx(
    label: string,
    layer: 'BASE' | 'ER',
    fn: (wallet: BrowserSolanaWallet) => Promise<string>
  ): Promise<void> {
    if (this.pendingAction) return;
    this.lastError = null;
    this.pendingAction = label;
    this.emit(`${label.toUpperCase()}...`);
    try {
      const wallet = this.requireWallet();
      const sig = await fn(wallet);
      this.lastTx = { label, signature: sig, layer, timestamp: Date.now() };
      this.pendingAction = null;
      this.emit(`${label.toUpperCase()} CONFIRMED (${sig.slice(0, 8)}…)`);
      await this.refreshAll();
    } catch (err) {
      this.pendingAction = null;
      this.lastError = parseAnchorError(err);
      this.emit(this.lastError);
    }
  }

  public async createLobby(): Promise<void> {
    await this.runTx('Create Lobby', 'BASE', async (wallet) => {
      const config = await this.rpc.fetchConfig();
      if (!config) throw new Error('Config PDA is not initialized on devnet.');
      const nextId = config.lobbyCount;
      const mint = new PublicKey(config.mint);
      const ix = buildCreateLobbyIx(wallet.publicKey!, nextId, mint);
      const sig = await this.rpc.sendWithWallet(this.rpc.baseConnection, wallet, [ix]);
      this.selectedLobbyId = nextId.toString();
      return sig;
    });
  }

  public async joinLobby(lobbyId: string): Promise<void> {
    await this.runTx(`Join Lobby #${lobbyId}`, 'BASE', async (wallet) => {
      const config = await this.rpc.fetchConfig();
      if (!config) throw new Error('Config PDA is not initialized on devnet.');
      const mint = new PublicKey(config.mint);
      const lobbyPk = deriveLobbyPda(BigInt(lobbyId));
      const playerAta = deriveAta(mint, wallet.publicKey!);
      const ensureAtaIx = createAtaIdempotentIx(wallet.publicKey!, playerAta, wallet.publicKey!, mint);
      const joinIx = buildJoinLobbyIx(wallet.publicKey!, lobbyPk, mint);
      const sig = await this.rpc.sendWithWallet(this.rpc.baseConnection, wallet, [ensureAtaIx, joinIx]);
      this.selectedLobbyId = lobbyId;
      return sig;
    });
  }

  public async startGame(intervalSecs: 5 | 10 = this.selectedIntervalSecs): Promise<void> {
    if (!this.selectedLobbyId) return;
    const lobbyId = this.selectedLobbyId;
    await this.runTx(`Start Game (${intervalSecs}s)`, 'BASE', async (wallet) => {
      const lobbyPk = deriveLobbyPda(BigInt(lobbyId));
      const ix = buildStartGameIx(wallet.publicKey!, lobbyPk, intervalSecs);
      return this.rpc.sendWithWallet(this.rpc.baseConnection, wallet, [ix]);
    });
  }

  public async delegateGame(): Promise<void> {
    if (!this.selectedLobbyId) return;
    const lobbyId = this.selectedLobbyId;
    await this.runTx('Delegate to ER', 'BASE', async (wallet) => {
      const lobbyPk = deriveLobbyPda(BigInt(lobbyId));
      const ix = buildDelegateGameIx(wallet.publicKey!, lobbyPk);
      return this.rpc.sendWithWallet(this.rpc.baseConnection, wallet, [ix]);
    });
  }

  private getErConnectionOrThrow() {
    if (!this.delegation.isDelegated || !this.delegation.erRpcUrl) {
      throw new Error('Game is not delegated to a MagicBlock ER yet.');
    }
    return this.rpc.getErConnection(this.delegation.erRpcUrl);
  }

  private getGamePubkeyOrThrow(): PublicKey {
    if (this.game) return new PublicKey(this.game.address);
    if (this.selectedLobbyId) return deriveGamePda(deriveLobbyPda(BigInt(this.selectedLobbyId)));
    throw new Error('No game selected.');
  }

  public async openWindow(): Promise<void> {
    await this.runTx('Open Window', 'ER', async (wallet) => {
      const erConn = this.getErConnectionOrThrow();
      const ix = buildOpenWindowIx(this.getGamePubkeyOrThrow());
      return this.rpc.sendWithWallet(erConn, wallet, [ix], true);
    });
  }

  public async predict(direction: MarketDirection): Promise<void> {
    const dirNum: 1 | 2 = direction === 'HIGHER' ? 1 : 2;
    const label = direction === 'HIGHER' ? 'Predict UP' : 'Predict DOWN';
    await this.runTx(label, 'ER', async (wallet) => {
      const erConn = this.getErConnectionOrThrow();
      const ix = buildPredictIx(wallet.publicKey!, this.getGamePubkeyOrThrow(), dirNum);
      return this.rpc.sendWithWallet(erConn, wallet, [ix], true);
    });
  }

  public async lockWindow(): Promise<void> {
    await this.runTx('Lock Window', 'ER', async (wallet) => {
      const erConn = this.getErConnectionOrThrow();
      const ix = buildLockWindowIx(this.getGamePubkeyOrThrow());
      return this.rpc.sendWithWallet(erConn, wallet, [ix], true);
    });
  }

  public async settleWindow(): Promise<void> {
    await this.runTx('Settle Window', 'ER', async (wallet) => {
      const erConn = this.getErConnectionOrThrow();
      const ix = buildSettleWindowIx(this.getGamePubkeyOrThrow());
      return this.rpc.sendWithWallet(erConn, wallet, [ix], true);
    });
  }

  public async finishTimeout(): Promise<void> {
    await this.runTx('Finish Timeout', 'ER', async (wallet) => {
      const erConn = this.getErConnectionOrThrow();
      const ix = buildFinishTimeoutIx(this.getGamePubkeyOrThrow());
      return this.rpc.sendWithWallet(erConn, wallet, [ix], true);
    });
  }

  public async finalizeGame(): Promise<void> {
    await this.runTx('Finalize Game', 'ER', async (wallet) => {
      const erConn = this.getErConnectionOrThrow();
      const ix = buildFinalizeGameIx(wallet.publicKey!, this.getGamePubkeyOrThrow());
      return this.rpc.sendWithWallet(erConn, wallet, [ix], true);
    });
  }

  public async settlePayout(): Promise<void> {
    const state = this.getViewState();
    if (!state.selectedLobby || !state.config) return;
    const lobby = state.selectedLobby;
    const config = state.config;
    await this.runTx('Settle Payout', 'BASE', async (wallet) => {
      const { ix, ensureAtas } = buildSettlePayoutIx(wallet.publicKey!, lobby, config);
      return this.rpc.sendWithWallet(this.rpc.baseConnection, wallet, [...ensureAtas, ix]);
    });
  }

  /**
   * Optional keeper loop: automatically advances ready permissionless ER steps
   * when Auto-Keeper is enabled and a wallet is connected.
   */
  private async maybeRunKeeper(): Promise<void> {
    if (!this.autoKeeper || this.keeperBusy || this.pendingAction || !this.walletPubkey) return;
    const game = this.game;
    if (!game || !this.delegation.isDelegated) return;

    const now = Math.floor(Date.now() / 1000);
    this.keeperBusy = true;
    try {
      if (game.status === 'Created' && game.phase === 'Idle') {
        await this.openWindow();
      } else if (game.status === 'Live' && game.phase === 'Idle') {
        if (now >= game.roundEndsAt) {
          await this.finishTimeout();
        } else if (now + BATTLEWAY_CONFIG.predictSecs + BATTLEWAY_CONFIG.minMoveSecs <= game.roundEndsAt) {
          await this.openWindow();
        }
      } else if (game.status === 'Live' && game.phase === 'Committing' && now >= game.commitDeadline) {
        await this.lockWindow();
      } else if (game.status === 'Live' && game.phase === 'Moving' && now >= game.settleAt) {
        await this.settleWindow();
      } else if (game.status === 'Finished' && this.delegation.isDelegated) {
        await this.finalizeGame();
      }
    } finally {
      this.keeperBusy = false;
    }
  }
}
