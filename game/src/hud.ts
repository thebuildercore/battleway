import type { GameEngine } from './game/GameEngine';
import type { LocalMatchSimulator } from './game/LocalMatchSimulator';
import { LEVELS } from './game/constants';
import type { RoomSnapshot } from './game/types';

export class HudOverlay {
  private root: HTMLElement;
  private engine: GameEngine;
  private simulator: LocalMatchSimulator;
  private lastFeed = 'LOBBY READY — CLICK START MATCH';

  constructor(
    root: HTMLElement,
    engine: GameEngine,
    simulator: LocalMatchSimulator
  ) {
    this.root = root;
    this.engine = engine;
    this.simulator = simulator;
  }

  public render(snapshot: RoomSnapshot, feedMessage?: string): void {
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
      snapshot.phase === 'FINISHED'
        ? '00.0s'
        : `${snapshot.phaseTimeRemaining.toFixed(1)}s`;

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
      ? Array.from({ length: local.maxHp }, (_, i) =>
          `<div class="hp-seg ${i < local.hp ? 'filled' : ''}"></div>`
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

    // Wire interactive buttons
    this.root.querySelectorAll<HTMLButtonElement>('.lvl-pill').forEach((btn) => {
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
      this.render(snapshot);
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

    // Mobile thumb controls (pointerdown for zero-latency tap response)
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

          ${
            isHost
              ? `<button id="btn-start-match" class="play-again-btn">START MATCH (LVL ${snapshot.level})</button>`
              : `<div class="feed-banner" style="margin-top:8px;">WAITING FOR HOST TO START MATCH...</div>`
          }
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
