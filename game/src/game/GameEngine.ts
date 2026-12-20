import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { AssetLibrary } from './AssetLibrary';
import { AudioSynth } from './AudioSynth';
import {
  CandleGateEntity,
  CrateEntity,
  HazardEntity,
  ParticleSystem,
  ProjectileEntity,
  RunnerEntity,
  SkyDome,
  TrackSystem,
} from './Entities';
import { LANE_COUNT, RUN_SPEED, laneToX } from './constants';
import type {
  AttackType,
  CombatEvent,
  GameCallbacks,
  LevelConfig,
  MarketDirection,
  RoomSnapshot,
} from './types';

export class GameEngine {
  private container: HTMLElement;
  private callbacks: GameCallbacks;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private skyDome: SkyDome;
  private track: TrackSystem;
  private particles: ParticleSystem;
  private candleGate: CandleGateEntity;

  private runners = new Map<string, RunnerEntity>();
  private crates = new Map<string, CrateEntity>();
  private hazards = new Map<string, HazardEntity>();
  private projectiles = new Map<string, ProjectileEntity>();
  private trackSpeed = RUN_SPEED;

  public readonly audio = new AudioSynth();

  private snapshot: RoomSnapshot | null = null;
  private startPrice = 180;
  private currentPrice = 180;
  private lastTickSpawnPrice = 180;

  private rafId: number | null = null;
  private lastTime = performance.now();
  private hitstopTimer = 0;
  private shakeIntensity = 0;
  private baseCameraPos = new THREE.Vector3(0, 6.2, 11.5);
  private disposed = false;

  // Touch swipe tracking
  private touchStartX = 0;
  private touchStartY = 0;

  constructor(container: HTMLElement, callbacks: GameCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    // Preload all CC0 GLB models and textures right away
    AssetLibrary.get().preloadAll();

    // Bright daylight urban scene setup
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9fd8ff);
    this.scene.fog = new THREE.Fog(0x9fd8ff, 58, 165);

    this.skyDome = new SkyDome();
    this.scene.add(this.skyDome.mesh);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    const aspect = width / height;
    this.camera = new THREE.PerspectiveCamera(aspect < 0.85 ? 74 : 58, aspect, 0.1, 320);
    if (aspect < 0.85) {
      this.baseCameraPos.set(0, 7.2, 13.8);
    }
    this.camera.position.copy(this.baseCameraPos);
    this.camera.lookAt(0, 1.8, -14);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    container.appendChild(this.renderer.domElement);

    // Subtle PBR environment reflections for metallic rails & buildings
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // Crisp sunlit hemisphere + warm directional sunlight with shadows
    const hemi = new THREE.HemisphereLight(0xbbe4ff, 0x9c8873, 1.15);
    this.scene.add(hemi);

    const sunLight = new THREE.DirectionalLight(0xfff4d4, 2.2);
    sunLight.position.set(18, 32, 16);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(1024, 1024);
    sunLight.shadow.camera.near = 2;
    sunLight.shadow.camera.far = 120;
    sunLight.shadow.camera.left = -26;
    sunLight.shadow.camera.right = 26;
    sunLight.shadow.camera.top = 36;
    sunLight.shadow.camera.bottom = -42;
    sunLight.shadow.bias = -0.0005;
    this.scene.add(sunLight);

    const fillLight = new THREE.DirectionalLight(0x90e0ef, 0.65);
    fillLight.position.set(-16, 12, -20);
    this.scene.add(fillLight);

    // World entities
    this.track = new TrackSystem();
    this.scene.add(this.track.group);

    this.particles = new ParticleSystem(220);
    this.scene.add(this.particles.group);

    this.candleGate = new CandleGateEntity();
    this.track.group.add(this.candleGate.group);

    // Input & resize listeners
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('resize', this.handleResize);
    this.container.addEventListener('touchstart', this.handleTouchStart, { passive: true });
    this.container.addEventListener('touchend', this.handleTouchEnd, { passive: true });

    this.lastTime = performance.now();
    this.loop();
  }

  /**
   * Synchronizes the 3D scene with the latest room snapshot.
   */
  public syncRoomState(snapshot: RoomSnapshot): void {
    const prevSnapshot = this.snapshot;
    this.snapshot = snapshot;
    this.startPrice = snapshot.startPrice;
    this.currentPrice = snapshot.currentPrice;

    // Sync runners
    const activePlayerIds = new Set<string>();
    for (let idx = 0; idx < snapshot.players.length; idx++) {
      const p = snapshot.players[idx];
      activePlayerIds.add(p.id);
      let entity = this.runners.get(p.id);
      if (!entity) {
        entity = new RunnerEntity(p, idx);
        this.runners.set(p.id, entity);
        this.track.group.add(entity.group);
      }

      // Detect elimination transition for particle shatter
      const prevPlayer = prevSnapshot?.players.find((op) => op.id === p.id);
      if (prevPlayer && prevPlayer.alive && !p.alive) {
        this.particles.emitBurst(
          new THREE.Vector3(laneToX(p.lane), 1.1, p.zOffset ?? 0),
          p.color,
          36,
          14,
          6
        );
        this.audio.playElimination();
        this.triggerShake(0.45);
      } else if (prevPlayer && p.hp < prevPlayer.hp && p.alive) {
        entity.triggerHitFlash();
      }
    }

    // Remove stale runners
    for (const [id, entity] of this.runners.entries()) {
      if (!activePlayerIds.has(id)) {
        this.track.group.remove(entity.group);
        this.runners.delete(id);
      }
    }

    // Sync crates
    const activeCrateIds = new Set<string>();
    for (const c of snapshot.crates) {
      if (c.collected) continue;
      activeCrateIds.add(c.id);
      let entity = this.crates.get(c.id);
      if (!entity) {
        entity = new CrateEntity();
        this.crates.set(c.id, entity);
        this.track.group.add(entity.group);
      }
      entity.group.position.x = laneToX(c.lane);
      entity.group.position.z = c.z;
    }
    for (const [id, entity] of this.crates.entries()) {
      if (!activeCrateIds.has(id)) {
        this.track.group.remove(entity.group);
        this.crates.delete(id);
      }
    }

    // Sync laser hazards
    const activeHazardIds = new Set<string>();
    for (const h of snapshot.hazards) {
      if (!h.active) continue;
      activeHazardIds.add(h.id);
      let entity = this.hazards.get(h.id);
      if (!entity) {
        entity = new HazardEntity();
        this.hazards.set(h.id, entity);
        this.track.group.add(entity.group);
      }
      entity.group.position.x = laneToX(h.lane);
      entity.group.position.z = h.z;
    }
    for (const [id, entity] of this.hazards.entries()) {
      if (!activeHazardIds.has(id)) {
        this.track.group.remove(entity.group);
        this.hazards.delete(id);
      }
    }

    // Sync projectiles
    const activeProjIds = new Set<string>();
    for (const proj of snapshot.projectiles) {
      if (!proj.active) continue;
      activeProjIds.add(proj.id);
      let entity = this.projectiles.get(proj.id);
      if (!entity) {
        entity = new ProjectileEntity(proj.color);
        this.projectiles.set(proj.id, entity);
        this.track.group.add(entity.group);
      }
      entity.group.position.x = laneToX(proj.lane);
      entity.group.position.z = proj.z;
    }
    for (const [id, entity] of this.projectiles.entries()) {
      if (!activeProjIds.has(id)) {
        this.track.group.remove(entity.group);
        this.projectiles.delete(id);
      }
    }

    // Update Candle Gate
    const showGate = snapshot.phase === 'CANDLE_GATE' || snapshot.phase === 'FINISHED';
    this.candleGate.update(
      showGate,
      snapshot.gateProgress,
      snapshot.currentPrice >= snapshot.startPrice
    );
  }

  /**
   * Updates live market price and spawns bullish/bearish candlestick pillars on ticks.
   */
  public setMarketPrice(price: number, startPrice: number): void {
    this.startPrice = startPrice;
    this.currentPrice = price;

    const deltaFromLast = price - this.lastTickSpawnPrice;
    if (Math.abs(deltaFromLast) >= 0.08) {
      const bullish = deltaFromLast >= 0;
      const magnitude = Math.min(2.5, Math.abs(deltaFromLast) * 2.5);
      this.track.spawnCandlestick(bullish, magnitude);
      this.lastTickSpawnPrice = price;
    }
  }

  /**
   * Triggers the 30-second Candle Gate resolution (pass / liquidation VFX & SFX).
   */
  public resolveCandleGate(finalPrice: number): void {
    this.currentPrice = finalPrice;
    if (!this.snapshot) return;

    const winningDir: MarketDirection = finalPrice >= this.startPrice ? 'HIGHER' : 'LOWER';
    let localSurvived = false;

    for (const p of this.snapshot.players) {
      if (!p.alive && p.gateOutcome !== 'LIQUIDATED') continue;
      const pos = new THREE.Vector3(laneToX(p.lane), 1.2, p.zOffset ?? 0);

      if (p.gateOutcome === 'SURVIVED' || p.marketCall === winningDir) {
        this.particles.emitBurst(pos, '#00ff88', 28, 12, 7);
        if (p.isLocal) localSurvived = true;
      } else {
        this.particles.emitBurst(pos, '#ff2a55', 38, 15, 6);
      }
    }

    if (localSurvived) {
      this.audio.playVictory();
    } else {
      this.audio.playElimination();
      this.triggerShake(0.6);
    }
  }

  public setLevelTheme(level: LevelConfig): void {
    this.trackSpeed = level.speed;
    this.track.applyLevelTheme(level);
    this.skyDome.applyLevel(level.level);
    const fogColor = new THREE.Color(level.fogColor);
    this.scene.background = fogColor;
    this.scene.fog = new THREE.Fog(level.fogColor, 58, 165);
  }

  /**
   * Triggers hitstop, camera shake, particles, and SFX for combat events.
   */
  public emitCombatEvent(event: CombatEvent): void {
    const pos = new THREE.Vector3(laneToX(event.lane), 1.1, 0);
    switch (event.type) {
      case 'SHOULDER_CHECK':
      case 'STRIKE_HIT':
        this.hitstopTimer = 0.055;
        this.triggerShake(0.34);
        this.particles.emitBurst(pos, '#ff2a85', 18, 10, 3);
        this.audio.playHit();
        break;
      case 'SHOT_HIT':
        this.hitstopTimer = 0.04;
        this.triggerShake(0.28);
        this.particles.emitBurst(pos, '#00f5d4', 18, 11, 3);
        this.audio.playHit();
        break;
      case 'STRIKE_SWING': {
        const runner = this.runners.get(event.playerId);
        runner?.triggerStrikePose();
        this.audio.playStrike();
        break;
      }
      case 'LASER_HIT':
        this.hitstopTimer = 0.045;
        this.triggerShake(0.28);
        this.particles.emitBurst(pos, '#ff1e56', 18, 10, 4);
        this.audio.playLaserZap();
        break;
      case 'SHOCKWAVE':
        this.triggerShake(0.4);
        this.particles.emitShockwaveRing(pos, '#00f5d4');
        this.audio.playShockwave();
        break;
      case 'SHIELD_BREAK':
        this.particles.emitBurst(pos, '#00e5ff', 20, 11, 3);
        this.audio.playShieldBlock();
        break;
      case 'CRATE_PICKUP':
        this.particles.emitBurst(pos, '#ffe600', 18, 8, 5);
        this.audio.playCratePickup();
        break;
    }
  }

  /**
   * Public input helpers (also usable by on-screen touch/button controls).
   */
  public requestLaneMove(delta: -1 | 1): void {
    this.audio.unlock();
    if (!this.snapshot || this.snapshot.phase !== 'BRAWL') return;
    const local = this.snapshot.players.find((p) => p.isLocal);
    if (!local || !local.alive) return;

    const nextLane = Math.max(0, Math.min(LANE_COUNT - 1, local.targetLane + delta));
    if (nextLane !== local.targetLane) {
      this.audio.playDash(local.activePowerUp === 'BOOST_2X');
      this.callbacks.onLaneMove?.(nextLane);
    }
  }

  public requestMarketCall(direction: MarketDirection): void {
    this.audio.unlock();
    if (!this.snapshot) return;
    const local = this.snapshot.players.find((p) => p.isLocal);
    if (!local || !local.alive) return;

    if (this.snapshot.phase === 'BRAWL') {
      const action = direction === 'HIGHER' ? 'JUMP' : 'SLIDE';
      this.audio.playDash(direction === 'HIGHER');
      this.callbacks.onPlayerAction?.(action);
      return;
    }

    if (this.snapshot.phase === 'CANDLE_GATE') {
      if (local.marketCall !== direction) {
        this.audio.playMarketLock(direction);
        this.callbacks.onMarketCall?.(direction);
      }
    }
  }

  public requestAttack(attackType: AttackType): void {
    this.audio.unlock();
    if (!this.snapshot || this.snapshot.phase !== 'BRAWL') return;
    const local = this.snapshot.players.find((p) => p.isLocal);
    if (!local || !local.alive) return;

    if (attackType === 'SHOT') {
      this.audio.playShot();
    }
    this.callbacks.onPlayerAttack?.(attackType);
  }

  /** Notify engine of external hit/crate callback if needed */
  public notifyPlayerHit(targetPlayerId: string, damage: number): void {
    this.callbacks.onPlayerHit?.(targetPlayerId, damage);
  }

  public notifyCratePickup(crateId: string): void {
    this.callbacks.onCratePickup?.(crateId);
  }

  private triggerShake(intensity: number): void {
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    const key = e.key.toLowerCase();

    // Prevent focused HUD buttons from hijacking Space/Enter/Arrows
    if (
      key === ' ' ||
      key === 'enter' ||
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown'
    ) {
      e.preventDefault();
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }

    if (key === 'a' || e.key === 'ArrowLeft') {
      this.requestLaneMove(-1);
    } else if (key === 'd' || e.key === 'ArrowRight') {
      this.requestLaneMove(1);
    } else if (key === 'w' || e.key === 'ArrowUp') {
      this.requestMarketCall('HIGHER');
    } else if (key === 's' || e.key === 'ArrowDown') {
      this.requestMarketCall('LOWER');
    } else if (key === ' ' || key === 'f' || key === 'j') {
      this.requestAttack('STRIKE');
    } else if (key === 'e' || key === 'k' || key === 'enter') {
      this.requestAttack('SHOT');
    }
  };

  private handleTouchStart = (e: TouchEvent): void => {
    if (e.touches.length === 0) return;
    this.touchStartX = e.touches[0].clientX;
    this.touchStartY = e.touches[0].clientY;
  };

  private handleTouchEnd = (e: TouchEvent): void => {
    if (e.changedTouches.length === 0) return;
    const dx = e.changedTouches[0].clientX - this.touchStartX;
    const dy = e.changedTouches[0].clientY - this.touchStartY;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);
    if (Math.max(absX, absY) < 24) return;

    if (absX > absY) {
      this.requestLaneMove(dx > 0 ? 1 : -1);
    } else {
      this.requestMarketCall(dy < 0 ? 'HIGHER' : 'LOWER');
    }
  };

  private handleResize = (): void => {
    if (this.disposed) return;
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.85 ? 74 : 60;
    if (aspect < 0.85) {
      this.baseCameraPos.set(0, 7.2, 13.8);
    } else {
      this.baseCameraPos.set(0, 6.2, 11.5);
    }
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

  private loop = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const now = performance.now();
    let dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    // Hitstop freeze frame for juicy combat impacts
    if (this.hitstopTimer > 0) {
      this.hitstopTimer -= dt;
      dt *= 0.08;
    }

    const timeSec = now / 1000;
    const priceDeltaPct = this.startPrice > 0 ? (this.currentPrice - this.startPrice) / this.startPrice : 0;

    // Speed scales slightly when local player has 2x Boost
    const localPlayer = this.snapshot?.players.find((p) => p.isLocal);
    const speedMultiplier = localPlayer?.activePowerUp === 'BOOST_2X' ? 1.25 : 1.0;

    this.track.update(dt, this.trackSpeed * speedMultiplier, priceDeltaPct);
    this.particles.update(dt);

    // Camera follow & shake
    const targetCamX = localPlayer && localPlayer.alive ? laneToX(localPlayer.lane) * 0.32 : 0;
    this.camera.position.x += (targetCamX - this.camera.position.x) * Math.min(1, dt * 6);
    this.camera.position.y = this.baseCameraPos.y;
    this.camera.position.z = this.baseCameraPos.z;

    if (this.shakeIntensity > 0.005) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeIntensity;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity *= Math.pow(0.04, dt);
    } else {
      this.shakeIntensity = 0;
    }

    // Update runners
    if (this.snapshot) {
      const isLobby = this.snapshot.phase === 'LOBBY';
      for (const p of this.snapshot.players) {
        const entity = this.runners.get(p.id);
        entity?.sync(p, dt, this.camera.position, isLobby);
      }
    }

    // Rotate crates
    for (const crate of this.crates.values()) {
      crate.update(dt, timeSec);
    }

    this.renderer.render(this.scene, this.camera);
  };

  public destroy(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
    }
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('resize', this.handleResize);
    this.container.removeEventListener('touchstart', this.handleTouchStart);
    this.container.removeEventListener('touchend', this.handleTouchEnd);
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
