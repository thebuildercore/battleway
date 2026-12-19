import { GameEngine } from './GameEngine';
import {
  BOT_NAMES,
  BRAWL_DURATION,
  GATE_DURATION,
  LANE_COUNT,
  LEVELS,
  MAX_HP,
  PLAYER_COLORS,
} from './constants';
import type {
  AttackType,
  CombatEvent,
  CrateState,
  HazardState,
  LevelConfig,
  MarketDirection,
  MatchPhase,
  PlayerState,
  PowerUpType,
  ProjectileState,
  RoomSnapshot,
} from './types';

export interface MatchUpdateListener {
  (snapshot: RoomSnapshot, lastFeedMessage?: string): void;
}

interface RemoteHuman {
  id: string;
  name: string;
  joinedAt: number;
  lastSeen: number;
}

type ChannelMessage =
  | { type: 'HELLO'; player: RemoteHuman }
  | { type: 'BYE'; playerId: string }
  | { type: 'SNAPSHOT'; snapshot: RoomSnapshot; feed?: string }
  | { type: 'COMBAT_EVENT'; event: CombatEvent }
  | { type: 'INPUT_LANE'; playerId: string; targetLane: number }
  | { type: 'INPUT_ACTION'; playerId: string; action: 'JUMP' | 'SLIDE' }
  | { type: 'INPUT_ATTACK'; playerId: string; attackType: AttackType }
  | { type: 'INPUT_GATE'; playerId: string; direction: MarketDirection };

/**
 * 6-player match simulator supporting:
 * - Lobby state (no auto-start until user clicks START MATCH)
 * - Real multi-human multiplayer across browser tabs via BroadcastChannel
 *   (each human gets a unique ID & controls their own runner; remaining slots filled by NPCs)
 * - Jump-over-lasers & Slide during Brawl, plus Strike/Shot/Shoulder-Check combat
 */
export class LocalMatchSimulator {
  private engine: GameEngine;
  private onUpdate: MatchUpdateListener;

  public readonly roomId: string;
  public readonly localPlayerId: string;
  public readonly localPlayerName: string;
  private readonly joinedAt = Date.now();

  private channel: BroadcastChannel | null = null;
  private remoteHumans = new Map<string, RemoteHuman>();
  private npcsEnabled = true;

  private currentLevelIndex = 0;
  private levelConfig: LevelConfig = LEVELS[0];

  private phase: MatchPhase = 'LOBBY';
  private elapsedTime = 0;
  private startPrice = 184.5;
  private currentPrice = 184.5;
  private priceMomentum = 0;
  private priceTickTimer = 0;

  private players: PlayerState[] = [];
  private crates: CrateState[] = [];
  private hazards: HazardState[] = [];
  private projectiles: ProjectileState[] = [];

  private crateSpawnTimer = 2.0;
  private hazardSpawnTimer = 2.5;
  private nextEntityId = 1;
  private botDecisionTimers = new Map<string, number>();
  private lastCountdownSecond = -1;
  private gateWarningPlayed = false;

  private rafId: number | null = null;
  private lastFrameTime = 0;
  private running = false;
  private heartbeatTimer: number | null = null;

  constructor(engine: GameEngine, onUpdate: MatchUpdateListener, roomId = 'arena-1') {
    this.engine = engine;
    this.onUpdate = onUpdate;
    this.roomId = roomId;

    const shortCode = Math.random().toString(36).substring(2, 6).toUpperCase();
    this.localPlayerId = `HUMAN-${shortCode}`;
    this.localPlayerName = `PLAYER-${shortCode}`;

    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(`battleway-${this.roomId}`);
      this.channel.onmessage = (ev: MessageEvent<ChannelMessage>) => {
        this.handleChannelMessage(ev.data);
      };
      this.broadcastHello();
      this.heartbeatTimer = window.setInterval(() => {
        this.broadcastHello();
        this.pruneStaleHumans();
      }, 1500);
    }
  }

  public isHost(): boolean {
    for (const h of this.remoteHumans.values()) {
      if (h.joinedAt < this.joinedAt || (h.joinedAt === this.joinedAt && h.id < this.localPlayerId)) {
        return false;
      }
    }
    return true;
  }

  public getHumanCount(): number {
    return 1 + this.remoteHumans.size;
  }

  public isNpcsEnabled(): boolean {
    return this.npcsEnabled;
  }

  public setNpcsEnabled(enabled: boolean): void {
    this.npcsEnabled = enabled;
    if (this.phase === 'LOBBY') {
      this.enterLobby(this.levelConfig.level);
    }
  }

  public getCurrentLevel(): number {
    return this.levelConfig.level;
  }

  /**
   * Enters the pre-match Lobby so the game does NOT run automatically before the player is ready.
   */
  public enterLobby(levelNumber = 1): void {
    this.stopLoop();
    this.currentLevelIndex = Math.max(0, Math.min(LEVELS.length - 1, levelNumber - 1));
    this.levelConfig = LEVELS[this.currentLevelIndex];
    this.engine.setLevelTheme(this.levelConfig);

    this.phase = 'LOBBY';
    this.elapsedTime = 0;
    this.startPrice = this.levelConfig.startPrice;
    this.currentPrice = this.startPrice;
    this.crates = [];
    this.hazards = [];
    this.projectiles = [];

    this.buildRoster();
    this.engine.setMarketPrice(this.currentPrice, this.startPrice);
    this.pushSnapshot(`LOBBY READY — LVL ${this.levelConfig.level}: ${this.levelConfig.name}`);
  }

  public startNewMatch(levelNumber?: number): void {
    this.stopLoop();

    if (levelNumber !== undefined) {
      this.currentLevelIndex = Math.max(0, Math.min(LEVELS.length - 1, levelNumber - 1));
    }
    this.levelConfig = LEVELS[this.currentLevelIndex];
    this.engine.setLevelTheme(this.levelConfig);

    this.phase = 'BRAWL';
    this.elapsedTime = 0;
    this.startPrice = this.levelConfig.startPrice * (0.985 + Math.random() * 0.03);
    this.currentPrice = this.startPrice;
    this.priceMomentum = (Math.random() - 0.5) * this.levelConfig.volatility;
    this.priceTickTimer = 0;

    this.crates = [];
    this.hazards = [];
    this.projectiles = [];
    // 2.2s grace period before first hazard so players can orient themselves
    this.crateSpawnTimer = 1.4;
    this.hazardSpawnTimer = 2.4;
    this.lastCountdownSecond = -1;
    this.gateWarningPlayed = false;
    this.botDecisionTimers.clear();

    this.buildRoster();
    this.engine.setMarketPrice(this.currentPrice, this.startPrice);
    this.pushSnapshot(`LVL ${this.levelConfig.level}: ${this.levelConfig.name} — FIGHT!`);

    this.running = true;
    this.lastFrameTime = performance.now();
    this.tick();
  }

  private buildRoster(): void {
    const allHumans: { id: string; name: string; isLocal: boolean }[] = [
      { id: this.localPlayerId, name: this.localPlayerName, isLocal: true },
      ...Array.from(this.remoteHumans.values()).map((h) => ({
        id: h.id,
        name: h.name,
        isLocal: false,
      })),
    ];

    // Sort deterministically so all tabs see same slot order
    allHumans.sort((a, b) => a.id.localeCompare(b.id));

    const initialLanes = [2, 0, 4, 1, 3, 2];
    const zOffsets = [0, -0.8, 0.8, -1.5, 1.2, -2.2];

    const roster: PlayerState[] = [];
    let slot = 0;

    for (const h of allHumans.slice(0, 6)) {
      roster.push({
        id: h.id,
        name: h.isLocal ? `${h.name} (YOU)` : h.name,
        isLocal: h.isLocal,
        isBot: false,
        lane: initialLanes[slot],
        targetLane: initialLanes[slot],
        hp: MAX_HP,
        maxHp: MAX_HP,
        alive: true,
        activePowerUp: null,
        powerUpExpiresAt: 0,
        hasShield: false,
        score: 0,
        kills: 0,
        marketCall: null,
        gateOutcome: 'PENDING',
        color: PLAYER_COLORS[slot % PLAYER_COLORS.length],
        zOffset: zOffsets[slot % zOffsets.length],
        actionPose: 'NONE',
        actionExpiresAt: 0,
        strikeReadyAt: 0,
        shotReadyAt: 0,
      });
      slot++;
    }

    if (this.npcsEnabled) {
      let botIdx = 0;
      while (slot < 6 && botIdx < BOT_NAMES.length) {
        const botId = `NPC-${BOT_NAMES[botIdx]}`;
        this.botDecisionTimers.set(botId, 0.5 + Math.random() * 0.6);
        roster.push({
          id: botId,
          name: `${BOT_NAMES[botIdx]} [NPC]`,
          isLocal: false,
          isBot: true,
          lane: initialLanes[slot],
          targetLane: initialLanes[slot],
          hp: MAX_HP,
          maxHp: MAX_HP,
          alive: true,
          activePowerUp: null,
          powerUpExpiresAt: 0,
          hasShield: false,
          score: 0,
          kills: 0,
          marketCall: null,
          gateOutcome: 'PENDING',
          color: PLAYER_COLORS[slot % PLAYER_COLORS.length],
          zOffset: zOffsets[slot % zOffsets.length],
          actionPose: 'NONE',
          actionExpiresAt: 0,
          strikeReadyAt: 0,
          shotReadyAt: 0,
        });
        slot++;
        botIdx++;
      }
    }

    this.players = roster;
  }

  public stop(): void {
    this.stopLoop();
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.channel) {
      this.channel.postMessage({ type: 'BYE', playerId: this.localPlayerId } satisfies ChannelMessage);
      this.channel.close();
      this.channel = null;
    }
  }

  private stopLoop(): void {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  // --- Local Player Input Handlers ---

  public handleLocalLaneMove(targetLane: number): void {
    if (!this.isHost()) {
      this.channel?.postMessage({
        type: 'INPUT_LANE',
        playerId: this.localPlayerId,
        targetLane,
      } satisfies ChannelMessage);
      return;
    }
    this.applyPlayerLaneMove(this.localPlayerId, targetLane);
  }

  public handleLocalAction(action: 'JUMP' | 'SLIDE'): void {
    if (!this.isHost()) {
      this.channel?.postMessage({
        type: 'INPUT_ACTION',
        playerId: this.localPlayerId,
        action,
      } satisfies ChannelMessage);
      return;
    }
    this.applyPlayerAction(this.localPlayerId, action);
  }

  public handleLocalAttack(attackType: AttackType): void {
    if (!this.isHost()) {
      this.channel?.postMessage({
        type: 'INPUT_ATTACK',
        playerId: this.localPlayerId,
        attackType,
      } satisfies ChannelMessage);
      return;
    }
    this.applyPlayerAttack(this.localPlayerId, attackType);
  }

  public handleLocalMarketCall(direction: MarketDirection): void {
    if (!this.isHost()) {
      this.channel?.postMessage({
        type: 'INPUT_GATE',
        playerId: this.localPlayerId,
        direction,
      } satisfies ChannelMessage);
      return;
    }
    this.applyPlayerMarketCall(this.localPlayerId, direction);
  }

  // --- Authoritative Input Application (Host) ---

  private applyPlayerLaneMove(playerId: string, targetLane: number): void {
    if (this.phase !== 'BRAWL') return;
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.alive) return;
    this.executeLaneDash(player, targetLane);
  }

  private applyPlayerAction(playerId: string, action: 'JUMP' | 'SLIDE'): void {
    if (this.phase !== 'BRAWL') return;
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.alive) return;
    player.actionPose = action;
    player.actionExpiresAt = this.elapsedTime + (action === 'JUMP' ? 0.68 : 0.55);
  }

  private applyPlayerAttack(playerId: string, attackType: AttackType): void {
    if (this.phase !== 'BRAWL') return;
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.alive) return;
    this.executeAttack(player, attackType);
  }

  private applyPlayerMarketCall(playerId: string, direction: MarketDirection): void {
    if (this.phase !== 'CANDLE_GATE') return;
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.alive) return;
    player.marketCall = direction;
    this.pushSnapshot(`${player.name} LOCKED IN: ${direction === 'HIGHER' ? 'HIGHER (LONG)' : 'LOWER (SHORT)'}`);
  }

  // --- BroadcastChannel Sync ---

  private broadcastHello(): void {
    this.channel?.postMessage({
      type: 'HELLO',
      player: {
        id: this.localPlayerId,
        name: this.localPlayerName,
        joinedAt: this.joinedAt,
        lastSeen: Date.now(),
      },
    } satisfies ChannelMessage);
  }

  private pruneStaleHumans(): void {
    const now = Date.now();
    let changed = false;
    for (const [id, h] of this.remoteHumans.entries()) {
      if (now - h.lastSeen > 5000) {
        this.remoteHumans.delete(id);
        changed = true;
      }
    }
    if (changed && this.phase === 'LOBBY') {
      this.enterLobby(this.levelConfig.level);
    }
  }

  private handleChannelMessage(msg: ChannelMessage): void {
    if (msg.type === 'HELLO') {
      if (msg.player.id === this.localPlayerId) return;
      const isNew = !this.remoteHumans.has(msg.player.id);
      this.remoteHumans.set(msg.player.id, { ...msg.player, lastSeen: Date.now() });
      if (isNew) {
        this.broadcastHello();
        if (this.phase === 'LOBBY') {
          this.buildRoster();
          this.pushSnapshot(`${msg.player.name} JOINED THE ROOM!`);
        }
      }
      return;
    }

    if (msg.type === 'BYE') {
      this.remoteHumans.delete(msg.playerId);
      if (this.phase === 'LOBBY') {
        this.buildRoster();
        this.pushSnapshot();
      }
      return;
    }

    if (msg.type === 'SNAPSHOT' && !this.isHost()) {
      const remapped: RoomSnapshot = {
        ...msg.snapshot,
        players: msg.snapshot.players.map((p) => ({
          ...p,
          isLocal: p.id === this.localPlayerId,
        })),
      };
      this.phase = remapped.phase;
      this.engine.setMarketPrice(remapped.currentPrice, remapped.startPrice);
      this.engine.syncRoomState(remapped);
      this.onUpdate(remapped, msg.feed);
      return;
    }

    if (msg.type === 'COMBAT_EVENT' && !this.isHost()) {
      this.engine.emitCombatEvent(msg.event);
      return;
    }

    // Host processes remote human inputs
    if (this.isHost()) {
      if (msg.type === 'INPUT_LANE') this.applyPlayerLaneMove(msg.playerId, msg.targetLane);
      if (msg.type === 'INPUT_ACTION') this.applyPlayerAction(msg.playerId, msg.action);
      if (msg.type === 'INPUT_ATTACK') this.applyPlayerAttack(msg.playerId, msg.attackType);
      if (msg.type === 'INPUT_GATE') this.applyPlayerMarketCall(msg.playerId, msg.direction);
    }
  }

  // --- Simulation Loop ---

  private tick = (): void => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.tick);

    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;

    if (this.phase === 'FINISHED' || this.phase === 'LOBBY') return;

    this.elapsedTime += dt;
    this.updateMarketPrice(dt);

    // Expire temporary Jump/Slide poses & 2x Boosts
    for (const p of this.players) {
      if (!p.alive) continue;
      const mult = p.activePowerUp === 'BOOST_2X' ? 2 : 1;
      p.score += Math.round(dt * 10 * mult);

      if (p.activePowerUp === 'BOOST_2X' && this.elapsedTime >= p.powerUpExpiresAt) {
        p.activePowerUp = null;
      }
      if (p.actionPose && p.actionPose !== 'NONE' && this.elapsedTime >= (p.actionExpiresAt ?? 0)) {
        p.actionPose = 'NONE';
      }
    }

    if (this.phase === 'BRAWL') {
      this.updateBrawlPhase(dt);
      if (this.elapsedTime >= BRAWL_DURATION) {
        this.enterCandleGatePhase();
      }
    } else if (this.phase === 'CANDLE_GATE') {
      this.updateCandleGatePhase(dt);
    }

    this.pushSnapshot();
  };

  private updateMarketPrice(dt: number): void {
    this.priceTickTimer += dt;
    if (this.priceTickTimer >= 0.22) {
      this.priceTickTimer = 0;
      const vol = this.levelConfig.volatility;
      const scale = this.startPrice * 0.0025 * vol;
      this.priceMomentum = this.priceMomentum * 0.8 + (Math.random() - 0.5) * scale;
      const spike = Math.random() < 0.09 ? (Math.random() - 0.5) * scale * 2.5 : 0;
      this.currentPrice = Math.max(this.startPrice * 0.5, this.currentPrice + this.priceMomentum + spike);
      this.engine.setMarketPrice(this.currentPrice, this.startPrice);
    }
  }

  private updateBrawlPhase(dt: number): void {
    const speed = this.levelConfig.speed;

    // Spawn crates
    this.crateSpawnTimer -= dt;
    if (this.crateSpawnTimer <= 0) {
      this.crateSpawnTimer = this.levelConfig.crateInterval + Math.random() * 1.1;
      this.crates.push({
        id: `crate-${this.nextEntityId++}`,
        lane: Math.floor(Math.random() * LANE_COUNT),
        z: -110,
        collected: false,
      });
    }

    // Spawn laser hazards
    this.hazardSpawnTimer -= dt;
    if (this.hazardSpawnTimer <= 0) {
      this.hazardSpawnTimer = this.levelConfig.hazardInterval + Math.random() * 0.8;
      const laneA = Math.floor(Math.random() * LANE_COUNT);
      this.hazards.push({
        id: `haz-${this.nextEntityId++}`,
        lane: laneA,
        z: -110,
        active: true,
      });
      if (Math.random() < 0.25 + this.levelConfig.level * 0.08) {
        const laneB = (laneA + 1 + Math.floor(Math.random() * 3)) % LANE_COUNT;
        this.hazards.push({
          id: `haz-${this.nextEntityId++}`,
          lane: laneB,
          z: -110,
          active: true,
        });
      }
    }

    // Advance crates & check pickups
    for (const crate of this.crates) {
      if (crate.collected) continue;
      crate.z += speed * dt;
      for (const p of this.players) {
        if (!p.alive) continue;
        const pz = p.zOffset ?? 0;
        if (p.targetLane === crate.lane && Math.abs(crate.z - pz) < 1.35) {
          crate.collected = true;
          this.grantPowerUp(p, crate.id);
          break;
        }
      }
    }
    this.crates = this.crates.filter((c) => !c.collected && c.z < 12);

    // Advance hazards & check collisions (JUMP clears ground lasers!)
    for (const haz of this.hazards) {
      if (!haz.active) continue;
      haz.z += speed * dt;
      for (const p of this.players) {
        if (!p.alive) continue;
        if (p.actionPose === 'JUMP') continue; // Jumped cleanly over the laser!
        const pz = p.zOffset ?? 0;
        if (p.targetLane === haz.lane && Math.abs(haz.z - pz) < 1.0) {
          haz.active = false;
          this.applyDamage(p, 1, 'LASER_HIT');
          break;
        }
      }
    }
    this.hazards = this.hazards.filter((h) => h.active && h.z < 12);

    // Advance projectiles & check hits
    for (const proj of this.projectiles) {
      if (!proj.active) continue;
      proj.z -= 48 * dt;
      for (const target of this.players) {
        if (!target.alive || target.id === proj.ownerId) continue;
        const tz = target.zOffset ?? 0;
        if (target.targetLane === proj.lane && Math.abs(proj.z - tz) < 1.3) {
          proj.active = false;
          const attacker = this.players.find((p) => p.id === proj.ownerId);
          this.applyDamage(target, 1, 'SHOT_HIT', attacker);
          if (attacker?.isLocal) {
            this.engine.notifyPlayerHit(target.id, 1);
          }
          break;
        }
      }
    }
    this.projectiles = this.projectiles.filter((pr) => pr.active && pr.z > -40 && pr.z < 10);

    // AI Bot decisions (only for NPCs!)
    for (const bot of this.players) {
      if (!bot.isBot || !bot.alive) continue;
      const timer = (this.botDecisionTimers.get(bot.id) ?? 0.5) - dt;
      if (timer <= 0) {
        this.botDecisionTimers.set(bot.id, 0.35 + Math.random() * 0.45);
        this.runBotBrawlAI(bot);
      } else {
        this.botDecisionTimers.set(bot.id, timer);
      }
    }

    // Countdown ticks for final 3 seconds of brawl
    const remaining = Math.ceil(BRAWL_DURATION - this.elapsedTime);
    if (remaining <= 3 && remaining > 0 && remaining !== this.lastCountdownSecond) {
      this.lastCountdownSecond = remaining;
      this.engine.audio.playTick(remaining === 1);
    }
  }

  private runBotBrawlAI(bot: PlayerState): void {
    const danger = this.hazards.find(
      (h) => h.active && h.lane === bot.targetLane && h.z > -28 && h.z < 1
    );
    if (danger) {
      if (Math.random() < 0.35) {
        this.applyPlayerAction(bot.id, 'JUMP');
        return;
      }
      const options = [-1, 1]
        .map((d) => bot.targetLane + d)
        .filter((l) => l >= 0 && l < LANE_COUNT)
        .filter((l) => !this.hazards.some((h) => h.active && h.lane === l && h.z > -24 && h.z < 2));
      if (options.length > 0) {
        this.executeLaneDash(bot, options[Math.floor(Math.random() * options.length)]);
        return;
      }
    }

    const crate = this.crates.find(
      (c) => !c.collected && c.z > -40 && c.z < -2 && Math.abs(c.lane - bot.targetLane) === 1
    );
    if (crate && Math.random() < 0.65) {
      this.executeLaneDash(bot, crate.lane);
      return;
    }

    const aggro = this.levelConfig.botAggression * 0.6;
    const nearbyRival = this.players.find(
      (other) =>
        other.id !== bot.id &&
        other.alive &&
        Math.abs(other.targetLane - bot.targetLane) <= 1 &&
        Math.abs((other.zOffset ?? 0) - (bot.zOffset ?? 0)) < 2.6
    );
    if (nearbyRival && Math.random() < aggro * 0.35) {
      this.executeAttack(bot, 'STRIKE');
      return;
    }

    const aheadRival = this.players.find(
      (other) =>
        other.id !== bot.id &&
        other.alive &&
        other.targetLane === bot.targetLane &&
        (other.zOffset ?? 0) < (bot.zOffset ?? 0)
    );
    if (aheadRival && Math.random() < aggro * 0.3) {
      this.executeAttack(bot, 'SHOT');
    }
  }

  private executeAttack(attacker: PlayerState, attackType: AttackType): void {
    if (attackType === 'STRIKE') {
      if (this.elapsedTime < (attacker.strikeReadyAt ?? 0)) return;
      attacker.strikeReadyAt = this.elapsedTime + 1.4;

      this.emitAndBroadcastCombat({
        type: 'STRIKE_SWING',
        playerId: attacker.id,
        lane: attacker.targetLane,
      });

      const targets = this.players.filter(
        (p) =>
          p.id !== attacker.id &&
          p.alive &&
          Math.abs(p.targetLane - attacker.targetLane) <= 1 &&
          Math.abs((p.zOffset ?? 0) - (attacker.zOffset ?? 0)) < 3.2
      );

      for (const victim of targets) {
        const pushDir = victim.targetLane >= attacker.targetLane ? 1 : -1;
        const pushLane = Math.max(0, Math.min(LANE_COUNT - 1, victim.targetLane + pushDir));
        if (pushLane !== victim.targetLane) {
          victim.lane = victim.targetLane;
          victim.targetLane = pushLane;
        }
        this.applyDamage(victim, 1, 'STRIKE_HIT', attacker);
        if (attacker.isLocal) {
          this.engine.notifyPlayerHit(victim.id, 1);
        }
      }
    } else if (attackType === 'SHOT') {
      if (this.elapsedTime < (attacker.shotReadyAt ?? 0)) return;
      attacker.shotReadyAt = this.elapsedTime + 1.6;

      this.projectiles.push({
        id: `proj-${this.nextEntityId++}`,
        ownerId: attacker.id,
        lane: attacker.targetLane,
        z: (attacker.zOffset ?? 0) - 0.9,
        active: true,
        color: attacker.color,
      });
    }
  }

  private executeLaneDash(attacker: PlayerState, targetLane: number): void {
    const clamped = Math.max(0, Math.min(LANE_COUNT - 1, targetLane));
    if (clamped === attacker.targetLane) return;

    const dir = clamped > attacker.targetLane ? 1 : -1;
    attacker.lane = attacker.targetLane;
    attacker.targetLane = clamped;

    const victim = this.players.find(
      (p) =>
        p.id !== attacker.id &&
        p.alive &&
        p.targetLane === clamped &&
        Math.abs((p.zOffset ?? 0) - (attacker.zOffset ?? 0)) < 2.5
    );

    if (victim) {
      const pushLane = Math.max(0, Math.min(LANE_COUNT - 1, victim.targetLane + dir));
      if (pushLane !== victim.targetLane) {
        victim.lane = victim.targetLane;
        victim.targetLane = pushLane;
      }
      this.applyDamage(victim, 1, 'SHOULDER_CHECK', attacker);
      if (attacker.isLocal) {
        this.engine.notifyPlayerHit(victim.id, 1);
      }
    }
  }

  private applyDamage(
    victim: PlayerState,
    amount: number,
    source: 'SHOULDER_CHECK' | 'STRIKE_HIT' | 'SHOT_HIT' | 'LASER_HIT',
    attacker?: PlayerState
  ): void {
    if (!victim.alive) return;

    if (victim.hasShield) {
      victim.hasShield = false;
      this.emitAndBroadcastCombat({
        type: 'SHIELD_BREAK',
        playerId: victim.id,
        lane: victim.targetLane,
      });
      this.pushSnapshot(`${victim.name}'s SHIELD ABSORBED HIT!`);
      return;
    }

    victim.hp = Math.max(0, victim.hp - amount);
    this.emitAndBroadcastCombat({
      type: source,
      playerId: victim.id,
      targetId: attacker?.id,
      lane: victim.targetLane,
    });

    if (victim.hp <= 0) {
      victim.alive = false;
      if (attacker) {
        attacker.kills += 1;
        attacker.score += 150;
      }
      this.pushSnapshot(`${victim.name} SHATTERED!`);
    } else if (attacker) {
      attacker.score += 50;
      const verb = source === 'STRIKE_HIT' ? 'STRUCK' : source === 'SHOT_HIT' ? 'SNIPED' : 'SHOULDER-CHECKED';
      this.pushSnapshot(`${attacker.name} ${verb} ${victim.name}!`);
    }
  }

  private grantPowerUp(player: PlayerState, crateId: string): void {
    const roll = Math.random();
    const powerUp: PowerUpType =
      roll < 0.34 ? 'SHOCKWAVE' : roll < 0.67 ? 'SHIELD' : 'BOOST_2X';

    if (player.isLocal) {
      this.engine.notifyCratePickup(crateId);
    }

    this.emitAndBroadcastCombat({
      type: 'CRATE_PICKUP',
      playerId: player.id,
      lane: player.targetLane,
      powerUp,
    });

    if (powerUp === 'SHIELD') {
      player.hasShield = true;
      this.pushSnapshot(`${player.name} EQUIPPED SHIELD!`);
    } else if (powerUp === 'BOOST_2X') {
      player.activePowerUp = 'BOOST_2X';
      player.powerUpExpiresAt = this.elapsedTime + 6.0;
      this.pushSnapshot(`${player.name} ACTIVATED 2X BOOST!`);
    } else if (powerUp === 'SHOCKWAVE') {
      this.emitAndBroadcastCombat({
        type: 'SHOCKWAVE',
        playerId: player.id,
        lane: player.targetLane,
      });
      for (const other of this.players) {
        if (other.id === player.id || !other.alive) continue;
        const diff = other.targetLane - player.targetLane;
        if (Math.abs(diff) <= 1) {
          const pushDir = diff >= 0 ? 1 : -1;
          const nextLane = Math.max(0, Math.min(LANE_COUNT - 1, other.targetLane + pushDir));
          other.lane = other.targetLane;
          other.targetLane = nextLane;
        }
      }
      this.pushSnapshot(`${player.name} UNLEASHED SHOCKWAVE!`);
    }
  }

  private enterCandleGatePhase(): void {
    this.phase = 'CANDLE_GATE';
    this.crates = [];
    this.hazards = [];
    this.projectiles = [];
    for (const p of this.players) {
      p.actionPose = 'NONE';
    }
    if (!this.gateWarningPlayed) {
      this.gateWarningPlayed = true;
      this.engine.audio.playGateWarning();
    }

    for (const bot of this.players) {
      if (!bot.isBot || !bot.alive) continue;
      const bullishBias = this.currentPrice >= this.startPrice ? 0.65 : 0.35;
      bot.marketCall = Math.random() < bullishBias ? 'HIGHER' : 'LOWER';
    }

    this.pushSnapshot('CANDLE GATE INCOMING — JUMP (LONG) OR SLIDE (SHORT)!');
  }

  private updateCandleGatePhase(_dt: number): void {
    const gateElapsed = this.elapsedTime - BRAWL_DURATION;
    if (gateElapsed >= GATE_DURATION) {
      this.resolveGate();
    }
  }

  private resolveGate(): void {
    this.phase = 'FINISHED';
    const winningDir: MarketDirection =
      this.currentPrice >= this.startPrice ? 'HIGHER' : 'LOWER';

    for (const p of this.players) {
      if (!p.alive) continue;
      if (p.marketCall === winningDir) {
        p.gateOutcome = 'SURVIVED';
        p.score += 300;
      } else if (p.hasShield && p.marketCall !== null) {
        p.hasShield = false;
        p.gateOutcome = 'SURVIVED';
        p.score += 150;
      } else {
        p.gateOutcome = 'LIQUIDATED';
        p.alive = false;
      }
    }

    const decimals = this.startPrice < 1 ? 4 : 2;
    this.pushSnapshot(
      `CANDLE CLOSED ${winningDir} ($${this.currentPrice.toFixed(decimals)})`
    );
    this.engine.resolveCandleGate(this.currentPrice);
  }

  private emitAndBroadcastCombat(event: CombatEvent): void {
    this.engine.emitCombatEvent(event);
    if (this.isHost()) {
      this.channel?.postMessage({ type: 'COMBAT_EVENT', event } satisfies ChannelMessage);
    }
  }

  private pushSnapshot(feedMessage?: string): void {
    const gateProgress =
      this.phase === 'BRAWL' || this.phase === 'LOBBY'
        ? 0
        : this.phase === 'CANDLE_GATE'
          ? Math.min(1, (this.elapsedTime - BRAWL_DURATION) / GATE_DURATION)
          : 1;

    const phaseTimeRemaining =
      this.phase === 'LOBBY'
        ? BRAWL_DURATION
        : this.phase === 'BRAWL'
          ? Math.max(0, BRAWL_DURATION - this.elapsedTime)
          : this.phase === 'CANDLE_GATE'
            ? Math.max(0, BRAWL_DURATION + GATE_DURATION - this.elapsedTime)
            : 0;

    const snapshot: RoomSnapshot = {
      roomId: this.roomId,
      level: this.levelConfig.level,
      levelName: this.levelConfig.name,
      tickerPair: this.levelConfig.pair,
      phase: this.phase,
      elapsedTime: this.elapsedTime,
      phaseTimeRemaining,
      players: this.players.map((p) => ({ ...p })),
      crates: this.crates.map((c) => ({ ...c })),
      hazards: this.hazards.map((h) => ({ ...h })),
      projectiles: this.projectiles.map((pr) => ({ ...pr })),
      startPrice: this.startPrice,
      currentPrice: this.currentPrice,
      gateProgress,
    };

    this.engine.syncRoomState(snapshot);
    this.onUpdate(snapshot, feedMessage);

    if (this.isHost()) {
      this.channel?.postMessage({
        type: 'SNAPSHOT',
        snapshot,
        feed: feedMessage,
      } satisfies ChannelMessage);
    }
  }
}
