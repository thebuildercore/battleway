import type { GameEngine } from './game/GameEngine';
import type { LocalMatchSimulator } from './game/LocalMatchSimulator';
import type { OnChainMatchController } from './game/OnChainMatchController';
import { LEVELS } from './game/constants';
import type { RoomSnapshot } from './game/types';
import {
  BATTLEWAY_CONFIG,
  explorerAccountUrl,
  explorerTxUrl,
  formatTokenAmount,
  shortKey,
} from './solana/config';
import {
  DIRECTION_DOWN,
  DIRECTION_UP,
  type BattlewayGameAccount,
  type BattlewayLobbyAccount,
  type OnChainViewState,
} from './solana/BattlewayProgramTypes';
import { DEFAULT_PUBKEY_STR } from './solana/BattlewayClient';

export type GameMode = 'LOCAL' | 'DEVNET';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export class HudOverlay {
  private root: HTMLElement;
  private engine: GameEngine;
  private simulator: LocalMatchSimulator;
  private onChain: OnChainMatchController;
  private onModeChange: (mode: GameMode) => void;
  private lastFeed = 'LOBBY READY — CLICK START MATCH';
  private copyState: { lobbyId: string; ok: boolean; at: number } | null = null;

  constructor(
    root: HTMLElement,
    engine: GameEngine,
    simulator: LocalMatchSimulator,
    onChain: OnChainMatchController,
    onModeChange: (mode: GameMode) => void
  ) {
    this.root = root;
    this.engine = engine;
    this.simulator = simulator;
    this.onChain = onChain;
    this.onModeChange = onModeChange;
  }

  public render(snapshot: RoomSnapshot, feedMessage?: string): void {
    this.renderLocal(snapshot, feedMessage);
  }

  private modeSwitchHtml(activeMode: GameMode): string {
    return `
      <div class="level-pills mode-switch">
        <button class="lvl-pill ${activeMode === 'LOCAL' ? 'active' : ''}" data-mode="LOCAL">LOCAL</button>
        <button class="lvl-pill ${activeMode === 'DEVNET' ? 'active devnet' : ''}" data-mode="DEVNET">DEVNET</button>
      </div>
    `;
  }

  private wireModeSwitch(): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.mode === 'DEVNET' ? 'DEVNET' : 'LOCAL';
        this.onModeChange(next);
      });
    });
  }

  private buildInviteUrl(lobbyId: string): string {
    const url = new URL(window.location.href);
    url.searchParams.set('mode', 'devnet');
    url.searchParams.set('lobby', lobbyId);
    return url.toString();
  }

  private copyButtonLabel(lobbyId: string): string {
    const recent =
      this.copyState &&
      this.copyState.lobbyId === lobbyId &&
      Date.now() - this.copyState.at < 2500
        ? this.copyState
        : null;
    if (!recent) return 'COPY INVITE LINK';
    return recent.ok ? 'COPIED ✓' : 'COPY FAILED';
  }

  private async copyInviteLink(lobbyId: string): Promise<void> {
    const inviteUrl = this.buildInviteUrl(lobbyId);
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(inviteUrl);
        ok = true;
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = inviteUrl;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        ok = document.execCommand('copy');
        textarea.remove();
      }
    } catch {
      ok = false;
    }
    this.copyState = { lobbyId, ok, at: Date.now() };
    const label = ok ? 'COPIED ✓' : 'COPY FAILED';
    this.root.querySelectorAll<HTMLButtonElement>('[data-copy-lobby]').forEach((btn) => {
      if (btn.dataset.copyLobby === lobbyId) {
        btn.textContent = label;
      }
    });
  }

  public renderLocal(snapshot: RoomSnapshot, feedMessage?: string): void {
    if (feedMessage) {
      this.lastFeed = feedMessage;
    }

    const local = snapshot.players.find((p) => p.isLocal);
    const delta = snapshot.currentPrice - snapshot.startPrice;
    const deltaPct = snapshot.startPrice > 0 ? (delta / snapshot.startPrice) * 100 : 0;
    const isBull = delta >= 0;
    const decimals = snapshot.startPrice < 1 ? 4 : 2;

    const phaseLabel =
      snapshot.phase === 'LOBBY'
        ? `LVL ${snapshot.level} • LOBBY`
        : snapshot.phase === 'BRAWL'
          ? `LVL ${snapshot.level} • PVP BRAWL`
          : snapshot.phase === 'CANDLE_GATE'
            ? 'CANDLE GATE'
            : 'SETTLED';

    const timerText =
      snapshot.phase === 'FINISHED' ? '00.0s' : `${snapshot.phaseTimeRemaining.toFixed(1)}s`;

    const muted = this.engine.audio.isMuted();

    const levelPillsHtml = LEVELS.map(
      (lvl) => `
        <button class="lvl-pill ${lvl.level === snapshot.level ? 'active' : ''}" data-level="${lvl.level}" title="Level ${lvl.level}: ${lvl.name}">
          L${lvl.level}
        </button>
      `
    ).join('');

    const rosterHtml = snapshot.players
      .map((p) => {
        const hpStr = p.alive ? '♥'.repeat(p.hp) + '♡'.repeat(Math.max(0, p.maxHp - p.hp)) : 'KO';
        return `
          <div class="roster-row ${p.alive ? '' : 'dead'}">
            <span class="roster-name">
              <span class="color-dot" style="background:${p.color}"></span>
              ${p.name}
            </span>
            <span class="roster-hp" style="color:${p.alive ? p.color : '#666'}">${hpStr}</span>
          </div>
        `;
      })
      .join('');

    const gatePromptHtml =
      snapshot.phase === 'CANDLE_GATE' && local?.alive
        ? `
          <div class="gate-prompt hud-interactive">
            <div class="gate-prompt-title">3-SECOND LOCK WINDOW — CALL THE CANDLE!</div>
            <div class="gate-prompt-options">
              <button id="btn-higher" class="gate-btn long ${local.marketCall === 'HIGHER' ? 'selected' : ''}">
                [W / ↑] JUMP = HIGHER (LONG)
              </button>
              <button id="btn-lower" class="gate-btn short ${local.marketCall === 'LOWER' ? 'selected' : ''}">
                [S / ↓] SLIDE = LOWER (SHORT)
              </button>
            </div>
          </div>
        `
        : '';

    const hpSegmentsHtml = local
      ? Array.from(
          { length: local.maxHp },
          (_, i) => `<div class="hp-seg ${i < local.hp ? 'filled' : ''}"></div>`
        ).join('')
      : '';

    const strikeCd = Math.max(0, (local?.strikeReadyAt ?? 0) - snapshot.elapsedTime);
    const shotCd = Math.max(0, (local?.shotReadyAt ?? 0) - snapshot.elapsedTime);

    const modalHtml =
      snapshot.phase === 'LOBBY'
        ? this.buildLobbyModalHtml(snapshot)
        : snapshot.phase === 'FINISHED'
          ? this.buildEndModalHtml(snapshot, isBull, decimals)
          : '';

    this.root.innerHTML = `
      <div class="top-bar">
        <div class="brand-ticker">
          <div class="brand-title">BATTLEWAY</div>
          <div class="divider-v"></div>
          <div>
            <div class="ticker-pair">${snapshot.tickerPair} • LVL ${snapshot.level} ${snapshot.levelName} (START $${snapshot.startPrice.toFixed(decimals)})</div>
            <div class="ticker-price-row">
              <span class="ticker-price ${isBull ? 'bull' : 'bear'}">$${snapshot.currentPrice.toFixed(decimals)}</span>
              <span class="ticker-delta ${isBull ? 'bull-bg' : 'bear-bg'}">
                ${isBull ? '▲' : '▼'} ${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(2)}%
              </span>
            </div>
          </div>
        </div>

        <div class="timer-card">
          <div class="phase-badge ${snapshot.phase === 'CANDLE_GATE' ? 'gate' : ''}">${phaseLabel}</div>
          <div class="timer-value">${timerText}</div>
        </div>

        <div class="top-right">
          <div class="top-actions hud-interactive">
            ${this.modeSwitchHtml('LOCAL')}
            <div class="level-pills">${levelPillsHtml}</div>
            <button id="btn-mute" class="mute-btn">
              ${muted ? '🔇' : '🔊'}
            </button>
          </div>
          <div class="roster-card">
            ${rosterHtml}
          </div>
        </div>
      </div>

      <div class="center-stage">
        <div class="feed-banner">${this.lastFeed}</div>
        ${gatePromptHtml}
      </div>

      <div class="bottom-bar">
        <div class="player-card hud-interactive">
          <div class="hp-label">
            <span>${this.simulator.localPlayerId} INTEGRITY</span>
            <span>SCORE: ${local?.score ?? 0} | KILLS: ${local?.kills ?? 0}</span>
          </div>
          <div class="hp-segments">${hpSegmentsHtml}</div>
          <div class="powerup-tags">
            ${local?.hasShield ? '<span class="tag">🛡 SHIELD READY</span>' : ''}
            ${local?.activePowerUp === 'BOOST_2X' ? '<span class="tag gold">⚡ 2X BOOST</span>' : ''}
            ${!local?.hasShield && !local?.activePowerUp ? '<span style="color:var(--muted)">NO ACTIVE BUFF</span>' : ''}
          </div>
          <div class="combat-bar">
            <button id="btn-jump" class="combat-btn shot">▲ JUMP [W/↑]</button>
            <button id="btn-slide" class="combat-btn shot">▼ SLIDE [S/↓]</button>
            <button id="btn-strike" class="combat-btn ${strikeCd > 0 ? 'cooldown' : ''}">
              ⚔ STRIKE [SPACE] ${strikeCd > 0 ? `${strikeCd.toFixed(1)}s` : ''}
            </button>
            <button id="btn-shot" class="combat-btn shot ${shotCd > 0 ? 'cooldown' : ''}">
              ⚡ SHOT [E] ${shotCd > 0 ? `${shotCd.toFixed(1)}s` : ''}
            </button>
          </div>
        </div>

        <div class="controls-guide">
          <span><span class="keycap">A</span>/<span class="keycap">D</span> or <span class="keycap">←</span>/<span class="keycap">→</span> Dash</span>
          <span><span class="keycap">W</span>/<span class="keycap">↑</span> Jump</span>
          <span><span class="keycap">S</span>/<span class="keycap">↓</span> Slide</span>
          <span><span class="keycap">SPACE</span>/<span class="keycap">F</span> Strike</span>
          <span><span class="keycap">E</span>/<span class="keycap">K</span> Shoot</span>
        </div>

        <div class="mobile-controls hud-interactive">
          <div class="touch-dpad">
            <button id="m-jump" class="touch-btn jump" aria-label="Jump">▲</button>
            <button id="m-left" class="touch-btn left" aria-label="Move Left">◀</button>
            <button id="m-slide" class="touch-btn slide" aria-label="Slide">▼</button>
            <button id="m-right" class="touch-btn right" aria-label="Move Right">▶</button>
          </div>
          <div class="touch-actions">
            <button id="m-strike" class="touch-action-btn ${strikeCd > 0 ? 'cooldown' : ''}">
              <span>⚔</span>
              <span>${strikeCd > 0 ? `${strikeCd.toFixed(1)}s` : 'STRIKE'}</span>
            </button>
            <button id="m-shot" class="touch-action-btn shot ${shotCd > 0 ? 'cooldown' : ''}">
              <span>⚡</span>
              <span>${shotCd > 0 ? `${shotCd.toFixed(1)}s` : 'SHOT'}</span>
            </button>
          </div>
        </div>
      </div>

      ${modalHtml}
    `;

    this.wireModeSwitch();

    // Wire interactive buttons
    this.root.querySelectorAll<HTMLButtonElement>('[data-level]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lvl = Number(btn.dataset.level);
        if (lvl) {
          if (snapshot.phase === 'LOBBY') {
            this.simulator.enterLobby(lvl);
          } else {
            this.simulator.startNewMatch(lvl);
          }
        }
      });
    });

    this.root.querySelector('#btn-mute')?.addEventListener('click', () => {
      this.engine.audio.setMuted(!this.engine.audio.isMuted());
      this.renderLocal(snapshot);
    });

    this.root.querySelector('#btn-jump')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestMarketCall('HIGHER');
    });

    this.root.querySelector('#btn-slide')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestMarketCall('LOWER');
    });

    this.root.querySelector('#btn-strike')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestAttack('STRIKE');
    });

    this.root.querySelector('#btn-shot')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestAttack('SHOT');
    });

    // Mobile thumb controls
    this.root.querySelector('#m-left')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestLaneMove(-1);
    });
    this.root.querySelector('#m-right')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestLaneMove(1);
    });
    this.root.querySelector('#m-jump')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestMarketCall('HIGHER');
    });
    this.root.querySelector('#m-slide')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestMarketCall('LOWER');
    });
    this.root.querySelector('#m-strike')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestAttack('STRIKE');
    });
    this.root.querySelector('#m-shot')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestAttack('SHOT');
    });

    this.root.querySelector('#btn-higher')?.addEventListener('click', () => {
      this.engine.requestMarketCall('HIGHER');
    });

    this.root.querySelector('#btn-lower')?.addEventListener('click', () => {
      this.engine.requestMarketCall('LOWER');
    });

    this.root.querySelector('#btn-start-match')?.addEventListener('click', () => {
      this.engine.audio.unlock();
      this.simulator.startNewMatch(snapshot.level);
    });

    this.root.querySelector('#btn-open-tab')?.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('room', this.simulator.roomId);
      window.open(url.toString(), '_blank');
    });

    this.root.querySelector('#btn-toggle-npcs')?.addEventListener('click', () => {
      this.simulator.setNpcsEnabled(!this.simulator.isNpcsEnabled());
    });

    this.root.querySelector('#btn-play-again')?.addEventListener('click', () => {
      this.simulator.startNewMatch(snapshot.level);
    });

    this.root.querySelector('#btn-next-level')?.addEventListener('click', () => {
      const next = snapshot.level < LEVELS.length ? snapshot.level + 1 : 1;
      this.simulator.startNewMatch(next);
    });
  }

  public renderOnChain(
    snapshot: RoomSnapshot,
    state: OnChainViewState,
    feedMessage?: string
  ): void {
    if (feedMessage) {
      this.lastFeed = feedMessage;
    }

    const delta = snapshot.currentPrice - snapshot.startPrice;
    const deltaPct = snapshot.startPrice > 0 ? (delta / snapshot.startPrice) * 100 : 0;
    const isBull = delta >= 0;
    const muted = this.engine.audio.isMuted();
    const game = state.game;
    const lobby = state.selectedLobby;
    const wallet = state.wallet;

    const phaseLabel = !game
      ? 'DEVNET • LOBBY'
      : `${game.status.toUpperCase()} • ${game.phase.toUpperCase()}`;

    const timerText =
      game?.status === 'Live'
        ? `${snapshot.phaseTimeRemaining.toFixed(0)}s`
        : game?.status === 'Finished' || game?.status === 'Settled'
          ? 'DONE'
          : '--';

    const rosterHtml = snapshot.players
      .map((p) => {
        const hpStr = p.alive ? '♥'.repeat(p.hp) + '♡'.repeat(Math.max(0, p.maxHp - p.hp)) : '—';
        const callBadge =
          p.marketCall === 'HIGHER' ? ' ▲' : p.marketCall === 'LOWER' ? ' ▼' : '';
        return `
          <div class="roster-row ${p.alive ? '' : 'dead'}">
            <span class="roster-name">
              <span class="color-dot" style="background:${p.color}"></span>
              ${p.name}${callBadge}
            </span>
            <span class="roster-hp" style="color:${p.alive ? p.color : '#666'}">${hpStr}</span>
          </div>
        `;
      })
      .join('');

    const showLobbyModal =
      !game ||
      game.status === 'Created' ||
      game.status === 'Finished' ||
      game.status === 'Settled';

    const modalHtml = showLobbyModal ? this.buildOnChainModalHtml(state, lobby, game) : '';

    const localSlotIdx =
      game && wallet.publicKey ? game.players.indexOf(wallet.publicKey) : -1;
    const localPred = localSlotIdx >= 0 && game ? game.predictions[localSlotIdx] : 0;
    const localLives = localSlotIdx >= 0 && game ? game.lives[localSlotIdx] : 0;

    const liveControlsHtml =
      game && game.status === 'Live'
        ? this.buildOnChainLiveControlsHtml(state, game, localSlotIdx, localLives, localPred)
        : '';

    const txLinkHtml = state.lastTx
      ? `<a class="tx-link hud-interactive" href="${explorerTxUrl(state.lastTx.signature)}" target="_blank" rel="noreferrer">
           ${state.lastTx.layer}: ${state.lastTx.label} (${state.lastTx.signature.slice(0, 6)}…) ↗
         </a>`
      : '';

    const erBadge = state.delegation.isDelegated
      ? `<span class="tag er-tag">ER: ${state.delegation.fqdn ?? 'delegated'}</span>`
      : `<span class="tag">BASE DEVNET</span>`;

    const oracleSub = state.oraclePrice
      ? `ORACLE SOL/USD • SLOT ${state.oraclePrice.postedSlot.toString()}`
      : 'MAGICBLOCK SOL/USD FEED';

    const openUsdStr =
      game && game.openPrice > 0n ? (Number(game.openPrice) / 1e8).toFixed(2) : null;
    const centerPriceHtml =
      game && game.status === 'Live'
        ? `
          <div class="center-price-card">
            <div class="center-price-label">SOL / USD LIVE ORACLE</div>
            <div class="center-price-main">
              <span class="center-price-value ${isBull ? 'bull' : 'bear'}">$${snapshot.currentPrice.toFixed(2)}</span>
              ${
                openUsdStr
                  ? `<span class="ticker-delta ${isBull ? 'bull-bg' : 'bear-bg'}" style="font-size:14px; padding:4px 8px;">
                       ${isBull ? '▲' : '▼'} ${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(2)}% vs $${openUsdStr}
                     </span>`
                  : ''
              }
            </div>
          </div>
        `
        : '';

    this.root.innerHTML = `
      <div class="top-bar">
        <div class="brand-ticker">
          <div class="brand-title">BATTLEWAY</div>
          <div class="divider-v"></div>
          <div>
            <div class="ticker-pair">${oracleSub}</div>
            <div class="ticker-price-row">
              <span class="ticker-price ${isBull ? 'bull' : 'bear'}">$${snapshot.currentPrice.toFixed(2)}</span>
              <span class="ticker-delta ${isBull ? 'bull-bg' : 'bear-bg'}">
                ${isBull ? '▲' : '▼'} ${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(2)}%
              </span>
            </div>
          </div>
        </div>

        <div class="timer-card">
          <div class="phase-badge ${game?.phase === 'Committing' ? 'gate' : ''}">${phaseLabel}</div>
          <div class="timer-value">${timerText}</div>
        </div>

        <div class="top-right">
          <div class="top-actions hud-interactive">
            ${this.modeSwitchHtml('DEVNET')}
            <button id="btn-wallet" class="wallet-btn ${wallet.connected ? 'connected' : ''}">
              ${wallet.connected && wallet.publicKey ? shortKey(wallet.publicKey, 4) : 'CONNECT WALLET'}
            </button>
            <button id="btn-mute" class="mute-btn">${muted ? '🔇' : '🔊'}</button>
          </div>
          <div class="roster-card">
            ${rosterHtml}
          </div>
        </div>
      </div>

      <div class="center-stage">
        ${centerPriceHtml}
        <div class="feed-banner">${this.lastFeed}</div>
        ${state.lastError ? `<div class="feed-banner error-banner">${state.lastError}</div>` : ''}
        ${liveControlsHtml}
      </div>

      <div class="bottom-bar">
        <div class="player-card hud-interactive" style="min-width:300px;">
          <div class="hp-label">
            <span>${wallet.connected && wallet.publicKey ? shortKey(wallet.publicKey, 4) : 'NO WALLET'}</span>
            <span>${wallet.solBalance.toFixed(3)} SOL • ${formatTokenAmount(wallet.usdcBalance)} USDC</span>
          </div>
          <div class="powerup-tags" style="margin-bottom:8px; flex-wrap:wrap;">
            ${erBadge}
            ${txLinkHtml}
          </div>
          <div class="combat-bar" style="margin-bottom:6px;">
            <button id="btn-oc-jump" class="combat-btn shot">▲ JUMP / UP [W/↑]</button>
            <button id="btn-oc-slide" class="combat-btn">▼ SLIDE / DOWN [S/↓]</button>
          </div>
          <div class="combat-bar">
            <button id="btn-back-lobbies" class="secondary-btn" style="flex:1; padding:6px 10px; font-size:11px;">
              LOBBIES
            </button>
            <button id="btn-enable-session" class="combat-btn ${state.sessionActive ? 'shot' : ''}" style="flex:1;" ${!wallet.connected || state.sessionActive || Boolean(state.pendingAction) ? 'disabled' : ''}>
              ${state.sessionActive ? '⚡ 1-TAP: ON' : '⚡ ENABLE 1-TAP'}
            </button>
            <button id="btn-toggle-keeper" class="combat-btn shot ${state.autoKeeper ? '' : 'cooldown'}" style="flex:1;">
              KEEPER: ${state.autoKeeper ? 'ON' : 'OFF'}
            </button>
            <button id="btn-refresh" class="secondary-btn" style="padding:6px 10px; font-size:11px;">
              ↻
            </button>
          </div>
        </div>

        <div class="controls-guide">
          <span><span class="keycap">A</span>/<span class="keycap">D</span> or <span class="keycap">←</span>/<span class="keycap">→</span> Lane</span>
          <span><span class="keycap">W</span>/<span class="keycap">↑</span> Jump / UP</span>
          <span><span class="keycap">S</span>/<span class="keycap">↓</span> Slide / DOWN</span>
          <span>Program <a class="tx-link" href="${explorerAccountUrl(BATTLEWAY_CONFIG.programId)}" target="_blank" rel="noreferrer">${shortKey(BATTLEWAY_CONFIG.programId, 4)}</a></span>
        </div>
      </div>

      ${modalHtml}
    `;

    this.wireModeSwitch();
    this.wireOnChainEvents(state);
  }

  private buildOnChainLiveControlsHtml(
    state: OnChainViewState,
    game: BattlewayGameAccount,
    localSlotIdx: number,
    localLives: number,
    localPred: number
  ): string {
    const busy = Boolean(state.pendingAction);
    const now = state.nowSecs;
    const roundRemaining = Math.max(0, game.roundEndsAt - now);

    if (game.phase === 'Committing') {
      const canPredict = localSlotIdx >= 0 && localLives > 0 && localPred === 0 && now < game.commitDeadline;
      const canLock = now >= game.commitDeadline;
      return `
        <div class="gate-prompt hud-interactive">
          <div class="gate-prompt-title">WINDOW #${game.windowIndex} — PREDICT SOL/USD (${roundRemaining}s LEFT IN ROUND)</div>
          <div class="gate-prompt-options">
            <button id="btn-oc-up" class="gate-btn long ${localPred === DIRECTION_UP ? 'selected' : ''}" ${!canPredict || busy ? 'disabled' : ''}>
              ▲ JUMP = UP [W/↑] ${localPred === DIRECTION_UP ? '✓' : ''}
            </button>
            <button id="btn-oc-down" class="gate-btn short ${localPred === DIRECTION_DOWN ? 'selected' : ''}" ${!canPredict || busy ? 'disabled' : ''}>
              ▼ SLIDE = DOWN [S/↓] ${localPred === DIRECTION_DOWN ? '✓' : ''}
            </button>
            <button id="btn-oc-lock" class="secondary-btn" ${!canLock || busy ? 'disabled' : ''}>
              LOCK WINDOW
            </button>
          </div>
        </div>
      `;
    }

    if (game.phase === 'Moving') {
      const canSettle = now >= game.settleAt;
      const openUsd = game.openPrice > 0n ? (Number(game.openPrice) / 1e8).toFixed(2) : '--';
      return `
        <div class="gate-prompt hud-interactive">
          <div class="gate-prompt-title">WINDOW #${game.windowIndex} LOCKED @ $${openUsd} — SETTLE IN ${Math.max(0, game.settleAt - now)}s</div>
          <div class="gate-prompt-options">
            <button id="btn-oc-settle" class="play-again-btn" style="width:auto; padding:10px 22px;" ${!canSettle || busy ? 'disabled' : ''}>
              ${canSettle ? 'SETTLE WINDOW' : `WAITING (${Math.max(0, game.settleAt - now)}s)`}
            </button>
          </div>
        </div>
      `;
    }

    // Idle between windows
    const canOpenNext = now + BATTLEWAY_CONFIG.predictSecs + BATTLEWAY_CONFIG.minMoveSecs <= game.roundEndsAt;
    const canTimeout = now >= game.roundEndsAt;
    const lastSettle = game.settlePrice > 0n ? `$${(Number(game.settlePrice) / 1e8).toFixed(2)}` : '--';
    return `
      <div class="gate-prompt hud-interactive">
        <div class="gate-prompt-title">WINDOW #${game.windowIndex} SETTLED (${lastSettle}) — ${roundRemaining}s LEFT</div>
        <div class="gate-prompt-options">
          ${
            canOpenNext
              ? `<button id="btn-oc-open" class="play-again-btn" style="width:auto; padding:10px 22px;" ${busy ? 'disabled' : ''}>OPEN WINDOW #${game.windowIndex + 1}</button>`
              : `<button id="btn-oc-timeout" class="play-again-btn" style="width:auto; padding:10px 22px;" ${!canTimeout || busy ? 'disabled' : ''}>${canTimeout ? 'FINISH TIMEOUT' : `ROUND ENDS IN ${roundRemaining}s`}</button>`
          }
        </div>
      </div>
    `;
  }

  private buildOnChainModalHtml(
    state: OnChainViewState,
    lobby: BattlewayLobbyAccount | null,
    game: BattlewayGameAccount | null
  ): string {
    const busy = Boolean(state.pendingAction);
    const walletPk = state.wallet.publicKey;
    const stakeFormatted = formatTokenAmount(state.config?.stakeAmount ?? BATTLEWAY_CONFIG.stakeAmount);

    const headerMeta = `
      <div class="lobby-meta" style="flex-wrap:wrap;">
        <span>PROGRAM: <a class="tx-link" href="${explorerAccountUrl(BATTLEWAY_CONFIG.programId)}" target="_blank" rel="noreferrer">${shortKey(BATTLEWAY_CONFIG.programId, 4)}</a></span>
        <span>STAKE: <strong>${stakeFormatted} USDC</strong></span>
        <span>FEE: <strong>${(state.config?.feeBps ?? BATTLEWAY_CONFIG.feeBps) / 100}%</strong></span>
        <span>LOBBIES: <strong>${state.config?.lobbyCount.toString() ?? '0'}</strong></span>
      </div>
    `;

    // Lobby browser view (no lobby selected)
    if (!lobby) {
      const rows = state.lobbies.length
        ? state.lobbies
            .map(
              (l) => `
                <div class="lobby-row">
                  <div>
                    <strong>LOBBY #${l.id.toString()}</strong>
                    <span class="lobby-status-pill ${l.status.toLowerCase()}">${l.status}</span>
                    <div class="lobby-row-sub">${l.joined}/${BATTLEWAY_CONFIG.maxPlayers} players • creator ${shortKey(l.creator, 3)}</div>
                  </div>
                  <button class="secondary-btn" data-select-lobby="${l.id.toString()}" style="padding:7px 12px;">
                    OPEN
                  </button>
                </div>
              `
            )
            .join('')
        : `<div class="lobby-empty">No lobbies created on devnet yet. Create Lobby #0 to begin!</div>`;

      return `
        <div class="modal-backdrop">
          <div class="modal-card" style="width:min(94vw, 540px)">
            <div class="modal-title" style="color:var(--cyan)">BATTLEWAY // DEVNET</div>
            <div class="modal-sub">
              Live Solana Devnet + MagicBlock Ephemeral Rollups (${state.statusText})
            </div>
            ${headerMeta}
            <div class="modal-actions" style="margin-bottom:12px;">
              ${
                !state.wallet.connected
                  ? `<button id="btn-modal-wallet" class="play-again-btn" style="flex:1">CONNECT WALLET</button>`
                  : `<button id="btn-create-lobby" class="play-again-btn" style="flex:1" ${busy ? 'disabled' : ''}>${state.pendingAction === 'Create Lobby' ? 'CREATING…' : '+ CREATE LOBBY'}</button>`
              }
              <button id="btn-modal-refresh" class="secondary-btn">↻ REFRESH</button>
              <button class="secondary-btn" data-mode="LOCAL">LOCAL</button>
            </div>
            <div class="lobby-list">${rows}</div>
            <div class="modal-footer-links">
              <a class="tx-link" href="${explorerTxUrl(BATTLEWAY_CONFIG.initConfigTx)}" target="_blank" rel="noreferrer">init_config tx ↗</a>
              <a class="tx-link" href="${explorerAccountUrl(BATTLEWAY_CONFIG.configPda)}" target="_blank" rel="noreferrer">Config PDA ↗</a>
            </div>
          </div>
        </div>
      `;
    }

    // Selected Lobby / Game view
    const alreadyJoined = Boolean(
      walletPk && lobby.players.slice(0, lobby.joined).includes(walletPk)
    );
    const joinedSlots = lobby.players
      .slice(0, lobby.joined)
      .map((pk, idx) => ({ pk, idx }))
      .filter(({ pk }) => pk !== DEFAULT_PUBKEY_STR);
    const slotsHtml = joinedSlots.length
      ? joinedSlots
          .map(({ pk, idx }) => {
            const isYou = pk === walletPk;
            const lives = game ? game.lives[idx] : 3;
            const winner =
              game && (game.status === 'Finished' || game.status === 'Settled')
                ? (game.winnersMask & (1 << idx)) !== 0
                : false;
            return `
              <div class="standing-item ${isYou ? 'local' : ''}">
                <span>#${idx + 1} ${shortKey(pk, 5)}${isYou ? ' (YOU)' : ''}</span>
                <span>${winner ? '🏆 WINNER' : game ? `♥ ${Math.max(0, lives)}/3` : 'JOINED'}</span>
              </div>
            `;
          })
          .join('')
      : `<div class="lobby-empty">No players joined yet — be the first!</div>`;

    const startControlsHtml = (noteHtml = ''): string => `
      ${noteHtml}
      <div class="modal-actions" style="margin-bottom:10px; justify-content:center;">
        <button class="lvl-pill ${state.selectedIntervalSecs === 5 ? 'active' : ''}" data-interval="5">5s WINDOW</button>
        <button class="lvl-pill ${state.selectedIntervalSecs === 10 ? 'active' : ''}" data-interval="10">10s WINDOW</button>
      </div>
      <button id="btn-start-game" class="play-again-btn" ${busy || !alreadyJoined ? 'disabled' : ''}>
        ${alreadyJoined ? (busy ? state.pendingAction : `START GAME (${state.selectedIntervalSecs}s)`) : 'ONLY JOINED PLAYERS CAN START'}
      </button>
    `;

    let actionHtml = '';
    if (!state.wallet.connected) {
      actionHtml = `<button id="btn-modal-wallet" class="play-again-btn">CONNECT WALLET TO ACT</button>`;
    } else if (!game) {
      if (lobby.status === 'Waiting') {
        if (!alreadyJoined) {
          const readyNote =
            lobby.joined >= BATTLEWAY_CONFIG.minPlayers
              ? `<div class="feed-banner" style="margin-bottom:8px;">${lobby.joined}/${BATTLEWAY_CONFIG.maxPlayers} JOINED — JOIN TO PLAY OR WAIT FOR MORE</div>`
              : '';
          actionHtml = `${readyNote}<button id="btn-join-lobby" class="play-again-btn" ${busy ? 'disabled' : ''}>${busy ? state.pendingAction : `JOIN LOBBY (${stakeFormatted} USDC)`}</button>`;
        } else if (lobby.joined >= BATTLEWAY_CONFIG.minPlayers) {
          actionHtml = startControlsHtml(
            `<div class="lobby-row-sub" style="text-align:center; margin-bottom:8px;">${lobby.joined}/${BATTLEWAY_CONFIG.maxPlayers} joined — start now or wait for more (up to ${BATTLEWAY_CONFIG.maxPlayers})</div>`
          );
        } else {
          actionHtml = `<div class="feed-banner">WAITING FOR AT LEAST 1 MORE PLAYER (${BATTLEWAY_CONFIG.minPlayers}-${BATTLEWAY_CONFIG.maxPlayers} PLAYERS)…</div>`;
        }
      } else if (lobby.status === 'Active') {
        actionHtml = startControlsHtml();
      } else {
        actionHtml = `<div class="feed-banner">LOBBY ${lobby.status.toUpperCase()}</div>`;
      }
    } else if (game.status === 'Created' && !state.delegation.isDelegated) {
      actionHtml = `
        ${
          !state.sessionActive
            ? `<button id="btn-modal-session" class="secondary-btn" style="width:100%; margin-bottom:8px;" ${busy ? 'disabled' : ''}>⚡ ENABLE 1-TAP PLAY (NO WALLET POPUPS IN GAME)</button>`
            : `<div class="feed-banner" style="margin-bottom:8px; color:var(--emerald)">⚡ 1-TAP SESSION KEY ACTIVE (ZERO POPUPS)</div>`
        }
        <button id="btn-delegate-game" class="play-again-btn" ${busy || !alreadyJoined ? 'disabled' : ''}>${busy ? state.pendingAction : 'DELEGATE GAME TO MAGICBLOCK ER'}</button>
      `;
    } else if (game.status === 'Created' && state.delegation.isDelegated) {
      actionHtml = `
        ${
          !state.sessionActive
            ? `<button id="btn-modal-session" class="secondary-btn" style="width:100%; margin-bottom:8px;" ${busy ? 'disabled' : ''}>⚡ ENABLE 1-TAP PLAY (NO WALLET POPUPS IN GAME)</button>`
            : `<div class="feed-banner" style="margin-bottom:8px; color:var(--emerald)">⚡ 1-TAP SESSION KEY ACTIVE (ZERO POPUPS)</div>`
        }
        <button id="btn-oc-open" class="play-again-btn" ${busy ? 'disabled' : ''}>${busy ? state.pendingAction : 'OPEN WINDOW #1 (ON ER)'}</button>
      `;
    } else if (game.status === 'Finished' && state.delegation.isDelegated) {
      actionHtml = `<button id="btn-oc-finalize" class="play-again-btn" ${busy ? 'disabled' : ''}>${busy ? state.pendingAction : 'FINALIZE (COMMIT & UNDELEGATE)'}</button>`;
    } else if (game.status === 'Finished' && !state.delegation.isDelegated) {
      actionHtml = `<button id="btn-oc-payout" class="play-again-btn" ${busy ? 'disabled' : ''}>${busy ? state.pendingAction : 'SETTLE PAYOUT (BASE LAYER)'}</button>`;
    } else {
      actionHtml = `<div class="feed-banner" style="color:var(--emerald)">MATCH SETTLED ON-CHAIN!</div>`;
    }

    const lobbyIdStr = lobby.id.toString();
    const inviteUrlHtml = escapeHtml(this.buildInviteUrl(lobbyIdStr));
    const inviteHtml =
      lobby.status === 'Waiting'
        ? `
          <div class="lobby-share">
            <div class="lobby-share-label">INVITE LINK — OTHERS OPEN THIS, CONNECT A WALLET &amp; JOIN</div>
            <div class="lobby-share-row">
              <div class="lobby-share-url" title="${inviteUrlHtml}">${inviteUrlHtml}</div>
              <button id="btn-copy-invite" class="secondary-btn" data-copy-lobby="${lobbyIdStr}" title="Copy lobby invite link">
                ${this.copyButtonLabel(lobbyIdStr)}
              </button>
            </div>
          </div>
        `
        : '';

    return `
      <div class="modal-backdrop">
        <div class="modal-card" style="width:min(94vw, 520px)">
          <div class="modal-title" style="color:var(--cyan)">
            LOBBY #${lobbyIdStr} ${game ? `• ${game.status.toUpperCase()}` : `• ${lobby.status.toUpperCase()}`}
          </div>
          <div class="modal-sub">
            Pot: <strong>${formatTokenAmount(lobby.stakeAmount * BigInt(lobby.joined))} USDC</strong> •
            ${lobby.joined}/${BATTLEWAY_CONFIG.maxPlayers} players •
            ${state.delegation.isDelegated ? `ER: <strong>${state.delegation.fqdn}</strong>` : 'Layer: <strong>Solana Devnet Base</strong>'}
          </div>
          ${inviteHtml}
          <div class="standings-list">${slotsHtml}</div>
          ${actionHtml}
          <div class="modal-actions" style="margin-top:12px;">
            <button id="btn-modal-back" class="secondary-btn" style="flex:1">← ALL LOBBIES</button>
            <button id="btn-modal-refresh" class="secondary-btn">↻</button>
            <button class="secondary-btn" data-mode="LOCAL">LOCAL</button>
          </div>
        </div>
      </div>
    `;
  }

  private wireOnChainEvents(state: OnChainViewState): void {
    const toggleWallet = () => {
      this.engine.audio.unlock();
      if (state.wallet.connected) {
        void this.onChain.disconnectWallet();
      } else {
        void this.onChain.connectWallet();
      }
    };

    this.root.querySelector('#btn-wallet')?.addEventListener('click', toggleWallet);
    this.root.querySelector('#btn-modal-wallet')?.addEventListener('click', () => {
      this.engine.audio.unlock();
      void this.onChain.connectWallet();
    });
    this.root.querySelector('#btn-mute')?.addEventListener('click', () => {
      this.engine.audio.setMuted(!this.engine.audio.isMuted());
    });
    this.root.querySelector('#btn-refresh')?.addEventListener('click', () => {
      void this.onChain.refreshAll();
    });
    this.root.querySelector('#btn-modal-refresh')?.addEventListener('click', () => {
      void this.onChain.refreshAll();
    });
    this.root.querySelector('#btn-back-lobbies')?.addEventListener('click', () => {
      this.onChain.selectLobby(null);
    });
    this.root.querySelector('#btn-modal-back')?.addEventListener('click', () => {
      this.onChain.selectLobby(null);
    });
    this.root.querySelector('#btn-toggle-keeper')?.addEventListener('click', () => {
      this.onChain.setAutoKeeper(!state.autoKeeper);
    });
    this.root.querySelector('#btn-enable-session')?.addEventListener('click', () => {
      void this.onChain.enableSessionKey();
    });
    this.root.querySelector('#btn-modal-session')?.addEventListener('click', () => {
      void this.onChain.enableSessionKey();
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-select-lobby]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.selectLobby ?? null;
        this.onChain.selectLobby(id);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-copy-lobby]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.copyLobby;
        if (id) void this.copyInviteLink(id);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-interval]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const secs = btn.dataset.interval === '10' ? 10 : 5;
        this.onChain.setIntervalSecs(secs);
      });
    });

    this.root.querySelector('#btn-create-lobby')?.addEventListener('click', () => {
      void this.onChain.createLobby();
    });
    this.root.querySelector('#btn-join-lobby')?.addEventListener('click', () => {
      if (state.selectedLobbyId) void this.onChain.joinLobby(state.selectedLobbyId);
    });
    this.root.querySelector('#btn-start-game')?.addEventListener('click', () => {
      void this.onChain.startGame(state.selectedIntervalSecs);
    });
    this.root.querySelector('#btn-delegate-game')?.addEventListener('click', () => {
      void this.onChain.delegateGame();
    });
    this.root.querySelector('#btn-oc-jump')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestMarketCall('HIGHER');
    });
    this.root.querySelector('#btn-oc-slide')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.engine.requestMarketCall('LOWER');
    });
    this.root.querySelector('#btn-oc-open')?.addEventListener('click', () => {
      void this.onChain.openWindow();
    });
    this.root.querySelector('#btn-oc-up')?.addEventListener('click', () => {
      void this.onChain.predict('HIGHER');
    });
    this.root.querySelector('#btn-oc-down')?.addEventListener('click', () => {
      void this.onChain.predict('LOWER');
    });
    this.root.querySelector('#btn-oc-lock')?.addEventListener('click', () => {
      void this.onChain.lockWindow();
    });
    this.root.querySelector('#btn-oc-settle')?.addEventListener('click', () => {
      void this.onChain.settleWindow();
    });
    this.root.querySelector('#btn-oc-timeout')?.addEventListener('click', () => {
      void this.onChain.finishTimeout();
    });
    this.root.querySelector('#btn-oc-finalize')?.addEventListener('click', () => {
      void this.onChain.finalizeGame();
    });
    this.root.querySelector('#btn-oc-payout')?.addEventListener('click', () => {
      void this.onChain.settlePayout();
    });
  }

  private buildLobbyModalHtml(snapshot: RoomSnapshot): string {
    const isHost = this.simulator.isHost();
    const humans = this.simulator.getHumanCount();
    const npcsOn = this.simulator.isNpcsEnabled();

    return `
      <div class="modal-backdrop">
        <div class="modal-card" style="width:min(94vw, 500px)">
          <div class="modal-title" style="color:var(--cyan)">BATTLEWAY // ARENA LOBBY</div>
          <div class="modal-sub">
            Level ${snapshot.level}: <strong>${snapshot.levelName}</strong> (${snapshot.tickerPair})
          </div>

          <div class="lobby-meta">
            <span>YOUR ID: <strong>${this.simulator.localPlayerId}</strong></span>
            <span>ROOM: <strong>${this.simulator.roomId}</strong></span>
            <span>HUMANS: <strong>${humans}</strong></span>
          </div>

          <div class="lobby-rules">
            <div style="color:var(--gold); font-weight:800; margin-bottom:4px;">HOW TO WIN OR LOSE:</div>
            <div>1. <strong>BRAWL (0:00–0:30):</strong> Survive with 3 HP! Dash (<strong>A/D</strong> or <strong>←/→</strong>), Jump over red lasers (<strong>W/↑</strong>), Slide (<strong>S/↓</strong>), Strike (<strong>SPACE/F</strong>), Shoot (<strong>E/K</strong>). 0 HP = Eliminated.</div>
            <div style="margin-top:4px;">2. <strong>CANDLE GATE (0:30–0:33):</strong> Predict if ${snapshot.tickerPair} closes <strong>HIGHER (W/↑ Jump)</strong> or <strong>LOWER (S/↓ Slide)</strong> than Start Price. Match it to <strong>WIN</strong> — miss it and get <strong>LIQUIDATED</strong>!</div>
          </div>

          <div class="modal-actions" style="margin-bottom:10px;">
            <button id="btn-open-tab" class="secondary-btn" style="flex:1">+ OPEN 2ND HUMAN TAB</button>
            <button id="btn-toggle-npcs" class="secondary-btn" style="flex:1">NPCs: ${npcsOn ? 'ON' : 'OFF'}</button>
          </div>

          <div class="modal-actions">
            ${
              isHost
                ? `<button id="btn-start-match" class="play-again-btn" style="flex:2">START MATCH (LVL ${snapshot.level})</button>`
                : `<div class="feed-banner" style="flex:2;">WAITING FOR HOST TO START…</div>`
            }
            <button id="btn-switch-devnet-modal" class="next-lvl-btn" style="flex:1" data-mode="DEVNET">DEVNET</button>
          </div>
        </div>
      </div>
    `;
  }

  private buildEndModalHtml(snapshot: RoomSnapshot, isBull: boolean, decimals: number): string {
    const local = snapshot.players.find((p) => p.isLocal);
    const survived = local?.gateOutcome === 'SURVIVED';
    const title = survived
      ? 'VICTORY // CANDLE CLEARED'
      : local?.gateOutcome === 'LIQUIDATED'
        ? 'LIQUIDATED AT GATE'
        : 'ELIMINATED IN BRAWL';
    const titleColor = survived ? 'var(--emerald)' : 'var(--crimson)';
    const dirLabel = isBull ? 'HIGHER (BULLISH)' : 'LOWER (BEARISH)';

    const sorted = [...snapshot.players].sort((a, b) => b.score - a.score);
    const standings = sorted
      .map((p, idx) => {
        const status =
          p.gateOutcome === 'SURVIVED'
            ? 'SURVIVED'
            : p.gateOutcome === 'LIQUIDATED'
              ? 'LIQUIDATED'
              : 'KO';
        return `
          <div class="standing-item ${p.isLocal ? 'local' : ''}">
            <span>#${idx + 1} ${p.name}</span>
            <span>${status} • ${p.score} PTS</span>
          </div>
        `;
      })
      .join('');

    const hasNext = snapshot.level < LEVELS.length;

    return `
      <div class="modal-backdrop">
        <div class="modal-card">
          <div class="modal-title" style="color:${titleColor}">${title}</div>
          <div class="modal-sub">
            LVL ${snapshot.level} ${snapshot.levelName} • ${snapshot.tickerPair} closed <strong>${dirLabel}</strong> ($${snapshot.startPrice.toFixed(decimals)} → $${snapshot.currentPrice.toFixed(decimals)})
          </div>
          <div class="standings-list">${standings}</div>
          <div class="modal-actions">
            <button id="btn-play-again" class="play-again-btn">RETRY LVL ${snapshot.level}</button>
            ${hasNext ? `<button id="btn-next-level" class="next-lvl-btn">NEXT: LVL ${snapshot.level + 1} →</button>` : ''}
          </div>
        </div>
      </div>
    `;
  }
}
