import * as THREE from 'three';
import {
  LANE_COUNT,
  LANE_WIDTH,
  TRACK_LENGTH,
  TRACK_WIDTH,
  laneToX,
} from './constants';
import type { LevelConfig, PlayerState } from './types';

/**
 * Pooled neon particle system for eliminations, hits, shockwaves, and victory bursts.
 */
export class ParticleSystem {
  public readonly group = new THREE.Group();
  private particles: {
    mesh: THREE.Mesh;
    vel: THREE.Vector3;
    life: number;
    maxLife: number;
    active: boolean;
  }[] = [];

  constructor(poolSize = 180) {
    const geo = new THREE.BoxGeometry(0.18, 0.18, 0.18);
    for (let i = 0; i < poolSize; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 1,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      this.group.add(mesh);
      this.particles.push({
        mesh,
        vel: new THREE.Vector3(),
        life: 0,
        maxLife: 1,
        active: false,
      });
    }
  }

  public emitBurst(
    pos: THREE.Vector3,
    colorHex: string | number,
    count = 24,
    speed = 11,
    upwardBias = 4
  ): void {
    let spawned = 0;
    for (const p of this.particles) {
      if (p.active) continue;
      p.active = true;
      p.life = 0;
      p.maxLife = 0.45 + Math.random() * 0.45;
      p.mesh.visible = true;
      p.mesh.position.copy(pos);
      p.mesh.scale.setScalar(0.7 + Math.random() * 0.9);
      (p.mesh.material as THREE.MeshBasicMaterial).color.set(colorHex);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = 1;

      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * Math.PI;
      const s = speed * (0.4 + Math.random() * 0.8);
      p.vel.set(
        Math.sin(phi) * Math.cos(theta) * s,
        Math.abs(Math.cos(phi)) * s + upwardBias,
        Math.sin(phi) * Math.sin(theta) * s
      );

      spawned++;
      if (spawned >= count) break;
    }
  }

  public emitShockwaveRing(pos: THREE.Vector3, colorHex = '#00f5d4'): void {
    this.emitBurst(pos, colorHex, 30, 14, 1.5);
  }

  public update(dt: number): void {
    for (const p of this.particles) {
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      p.vel.y -= 18 * dt; // gravity
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += 6 * dt;
      p.mesh.rotation.y += 5 * dt;
      const t = 1 - p.life / p.maxLife;
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = t;
      p.mesh.scale.setScalar(Math.max(0.05, t));
    }
  }
}

/**
 * 5-lane synthwave neon runway + scrolling grid + outer candlestick pillars.
 */
export class TrackSystem {
  public readonly group = new THREE.Group();
  private gridLines: THREE.Mesh[] = [];
  private dividerMat!: THREE.MeshBasicMaterial;
  private leftRailMat!: THREE.MeshBasicMaterial;
  private rightRailMat!: THREE.MeshBasicMaterial;
  private crossMat!: THREE.MeshBasicMaterial;
  private candles: {
    group: THREE.Group;
    active: boolean;
    z: number;
  }[] = [];
  private starField: THREE.Points;
  private currentTiltX = 0;
  private currentTiltZ = 0;

  constructor() {
    // Main runway deck
    const deckGeo = new THREE.BoxGeometry(TRACK_WIDTH, 0.4, TRACK_LENGTH);
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0x090b18,
      roughness: 0.35,
      metalness: 0.7,
    });
    const deck = new THREE.Mesh(deckGeo, deckMat);
    deck.position.set(0, -0.2, -TRACK_LENGTH / 2 + 16);
    this.group.add(deck);

    // Subtle under-glow plane
    const underGeo = new THREE.PlaneGeometry(TRACK_WIDTH + 2, TRACK_LENGTH);
    const underMat = new THREE.MeshBasicMaterial({
      color: 0x1a0b3b,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });
    const under = new THREE.Mesh(underGeo, underMat);
    under.rotation.x = Math.PI / 2;
    under.position.set(0, -0.45, -TRACK_LENGTH / 2 + 16);
    this.group.add(under);

    // Lane dividers (4 inner dividers + 2 outer neon rails)
    const dividerGeo = new THREE.BoxGeometry(0.06, 0.04, TRACK_LENGTH);
    this.dividerMat = new THREE.MeshBasicMaterial({
      color: 0x00f5d4,
      transparent: true,
      opacity: 0.42,
    });

    for (let i = 1; i < LANE_COUNT; i++) {
      const x = -((LANE_COUNT * LANE_WIDTH) / 2) + i * LANE_WIDTH;
      const line = new THREE.Mesh(dividerGeo, this.dividerMat);
      line.position.set(x, 0.02, -TRACK_LENGTH / 2 + 16);
      this.group.add(line);
    }

    // Outer neon rails
    const railGeo = new THREE.BoxGeometry(0.22, 0.28, TRACK_LENGTH);
    this.leftRailMat = new THREE.MeshBasicMaterial({ color: 0x00f5d4 });
    this.rightRailMat = new THREE.MeshBasicMaterial({ color: 0xff2a85 });

    const leftRail = new THREE.Mesh(railGeo, this.leftRailMat);
    leftRail.position.set(-TRACK_WIDTH / 2 + 0.1, 0.12, -TRACK_LENGTH / 2 + 16);
    this.group.add(leftRail);

    const rightRail = new THREE.Mesh(railGeo, this.rightRailMat);
    rightRail.position.set(TRACK_WIDTH / 2 - 0.1, 0.12, -TRACK_LENGTH / 2 + 16);
    this.group.add(rightRail);

    // Scrolling cross-grid bars for speed sensation
    const crossGeo = new THREE.BoxGeometry(TRACK_WIDTH - 0.4, 0.02, 0.12);
    this.crossMat = new THREE.MeshBasicMaterial({
      color: 0x6a00f4,
      transparent: true,
      opacity: 0.35,
    });
    const spacing = 6;
    const count = Math.ceil(TRACK_LENGTH / spacing);
    for (let i = 0; i < count; i++) {
      const bar = new THREE.Mesh(crossGeo, this.crossMat);
      bar.position.set(0, 0.015, 16 - i * spacing);
      this.group.add(bar);
      this.gridLines.push(bar);
    }

    // Pre-allocate candlestick pillars along outer edges
    for (let i = 0; i < 24; i++) {
      const cGroup = new THREE.Group();
      cGroup.visible = false;
      this.group.add(cGroup);
      this.candles.push({ group: cGroup, active: false, z: 0 });
    }

    // Space starfield (attached outside track tilt or inside group)
    const starCount = 650;
    const positions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 180;
      positions[i * 3 + 1] = (Math.random() - 0.3) * 90 + 10;
      positions[i * 3 + 2] = -Math.random() * 180 + 20;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0x9ef0ff,
      size: 0.35,
      transparent: true,
      opacity: 0.75,
    });
    this.starField = new THREE.Points(starGeo, starMat);
    this.group.add(this.starField);
  }

  public applyLevelTheme(level: LevelConfig): void {
    this.dividerMat.color.set(level.accentColor);
    this.leftRailMat.color.set(level.railLeftColor);
    this.rightRailMat.color.set(level.railRightColor);
    this.crossMat.color.set(level.railRightColor);
  }

  /**
   * Spawns a glowing green (bullish) or crimson (bearish) candlestick pillar on the outer edge.
   */
  public spawnCandlestick(bullish: boolean, magnitude = 1): void {
    const slot = this.candles.find((c) => !c.active);
    if (!slot) return;

    while (slot.group.children.length > 0) {
      slot.group.remove(slot.group.children[0]);
    }

    const color = bullish ? 0x00ff88 : 0xff2a55;
    const height = Math.min(14, 2.8 + magnitude * 5.5 + Math.random() * 2.5);
    const bodyGeo = new THREE.BoxGeometry(0.95, height, 0.95);
    const bodyMat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.85,
    });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = height / 2 - 1.5;

    const wickGeo = new THREE.BoxGeometry(0.16, height + 2.8, 0.16);
    const wick = new THREE.Mesh(wickGeo, bodyMat);
    wick.position.y = height / 2 - 1.5;

    slot.group.add(body, wick);

    const side = Math.random() > 0.5 ? 1 : -1;
    const x = side * (TRACK_WIDTH / 2 + 2.4 + Math.random() * 3.5);
    slot.z = -115;
    slot.group.position.set(x, 0, slot.z);
    slot.group.visible = true;
    slot.active = true;
  }

  public update(dt: number, speed: number, priceDeltaPct: number): void {
    // Scroll grid bars toward +Z
    const spacing = 6;
    const minZ = 16 - this.gridLines.length * spacing;
    for (const bar of this.gridLines) {
      bar.position.z += speed * dt;
      if (bar.position.z > 16) {
        bar.position.z += minZ - 16;
      }
    }

    // Scroll candlestick pillars
    for (const c of this.candles) {
      if (!c.active) continue;
      c.z += speed * dt;
      c.group.position.z = c.z;
      if (c.z > 20) {
        c.active = false;
        c.group.visible = false;
      }
    }

    // Gentle track tilt based on live market price delta
    const clampedDelta = Math.max(-0.04, Math.min(0.04, priceDeltaPct));
    const targetTiltX = clampedDelta * 1.4; // pitch up when bullish, down when bearish
    const targetTiltZ = -clampedDelta * 0.8;
    this.currentTiltX += (targetTiltX - this.currentTiltX) * Math.min(1, dt * 4);
    this.currentTiltZ += (targetTiltZ - this.currentTiltZ) * Math.min(1, dt * 4);
    this.group.rotation.x = this.currentTiltX;
    this.group.rotation.z = this.currentTiltZ;
  }
}

/**
 * Stylized 3D Cyber-Runner entity with floating HP bar, power-up auras, and Jump/Slide poses.
 */
export class RunnerEntity {
  public readonly group = new THREE.Group();
  private bodyGroup = new THREE.Group();
  private chassisMat: THREE.MeshStandardMaterial;
  private trimMat: THREE.MeshBasicMaterial;
  private shieldMesh: THREE.Mesh;
  private boostWings: THREE.Group;
  private jumpAura: THREE.Group;
  private slideAura: THREE.Mesh;
  private hpPips: THREE.Mesh[] = [];
  private hpBarGroup = new THREE.Group();
  private hitFlashTimer = 0;
  private strikeSpinTimer = 0;
  private dashTilt = 0;
  private currentX = 0;
  private bobPhase = Math.random() * Math.PI * 2;
  private baseColor: THREE.Color;

  constructor(player: PlayerState) {
    this.baseColor = new THREE.Color(player.color);
    this.currentX = laneToX(player.lane);
    this.group.position.set(this.currentX, 0, player.zOffset ?? 0);

    // Body group (tilts on dash / drops on slide / lifts on jump)
    this.group.add(this.bodyGroup);

    this.chassisMat = new THREE.MeshStandardMaterial({
      color: 0x161b33,
      roughness: 0.25,
      metalness: 0.85,
      emissive: this.baseColor.clone().multiplyScalar(0.15),
    });
    this.trimMat = new THREE.MeshBasicMaterial({ color: this.baseColor });

    // Torso / Hover-chassis
    const torsoGeo = new THREE.BoxGeometry(0.95, 1.05, 0.7);
    const torso = new THREE.Mesh(torsoGeo, this.chassisMat);
    torso.position.y = 0.95;
    this.bodyGroup.add(torso);

    // Shoulder pads (for shoulder-check silhouette)
    const shoulderGeo = new THREE.BoxGeometry(1.32, 0.34, 0.56);
    const shoulders = new THREE.Mesh(shoulderGeo, this.trimMat);
    shoulders.position.y = 1.32;
    this.bodyGroup.add(shoulders);

    // Head + Glowing Visor
    const headGeo = new THREE.BoxGeometry(0.56, 0.52, 0.54);
    const head = new THREE.Mesh(headGeo, this.chassisMat);
    head.position.y = 1.82;
    this.bodyGroup.add(head);

    const visorGeo = new THREE.BoxGeometry(0.5, 0.16, 0.14);
    const visor = new THREE.Mesh(visorGeo, this.trimMat);
    visor.position.set(0, 1.84, -0.25);
    this.bodyGroup.add(visor);

    // Hover-skates / Thruster base
    const skateGeo = new THREE.BoxGeometry(0.85, 0.22, 1.25);
    const skate = new THREE.Mesh(skateGeo, this.chassisMat);
    skate.position.y = 0.22;
    this.bodyGroup.add(skate);

    const thrusterGeo = new THREE.BoxGeometry(0.5, 0.14, 0.22);
    const thruster = new THREE.Mesh(thrusterGeo, this.trimMat);
    thruster.position.set(0, 0.24, 0.65);
    this.bodyGroup.add(thruster);

    // Shield bubble
    const shieldGeo = new THREE.SphereGeometry(1.25, 18, 14);
    const shieldMat = new THREE.MeshBasicMaterial({
      color: 0x00e5ff,
      wireframe: true,
      transparent: true,
      opacity: 0.48,
    });
    this.shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
    this.shieldMesh.position.y = 1.1;
    this.shieldMesh.visible = false;
    this.bodyGroup.add(this.shieldMesh);

    // 2x Boost neon wings
    this.boostWings = new THREE.Group();
    const wingGeo = new THREE.BoxGeometry(0.95, 0.12, 0.55);
    const wingMat = new THREE.MeshBasicMaterial({
      color: 0xffe600,
      transparent: true,
      opacity: 0.85,
    });
    const leftWing = new THREE.Mesh(wingGeo, wingMat);
    leftWing.position.set(-0.95, 1.2, 0.25);
    leftWing.rotation.z = 0.35;
    const rightWing = new THREE.Mesh(wingGeo, wingMat);
    rightWing.position.set(0.95, 1.2, 0.25);
    rightWing.rotation.z = -0.35;
    this.boostWings.add(leftWing, rightWing);
    this.boostWings.visible = false;
    this.bodyGroup.add(this.boostWings);

    // Jump (HIGHER) emerald upward aura
    this.jumpAura = new THREE.Group();
    const ringGeo = new THREE.TorusGeometry(0.95, 0.07, 8, 24);
    const emeraldMat = new THREE.MeshBasicMaterial({
      color: 0x00ff88,
      transparent: true,
      opacity: 0.9,
    });
    const ring = new THREE.Mesh(ringGeo, emeraldMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.15;
    const beamGeo = new THREE.CylinderGeometry(0.75, 0.95, 2.4, 16, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x00ff88,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.y = 1.1;
    this.jumpAura.add(ring, beam);
    this.jumpAura.visible = false;
    this.bodyGroup.add(this.jumpAura);

    // Slide (LOWER) crimson underglow
    const slideGeo = new THREE.RingGeometry(0.6, 1.1, 20);
    const slideMat = new THREE.MeshBasicMaterial({
      color: 0xff2a55,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
    });
    this.slideAura = new THREE.Mesh(slideGeo, slideMat);
    this.slideAura.rotation.x = -Math.PI / 2;
    this.slideAura.position.y = 0.08;
    this.slideAura.visible = false;
    this.group.add(this.slideAura);

    // Floating 3-segment HP bar above runner
    this.hpBarGroup.position.set(0, 2.65, 0);
    const bgGeo = new THREE.PlaneGeometry(1.48, 0.24);
    const bgMat = new THREE.MeshBasicMaterial({
      color: 0x050711,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
    });
    const bg = new THREE.Mesh(bgGeo, bgMat);
    this.hpBarGroup.add(bg);

    const pipGeo = new THREE.PlaneGeometry(0.4, 0.14);
    for (let i = 0; i < 3; i++) {
      const pipMat = new THREE.MeshBasicMaterial({
        color: 0x00ff88,
        side: THREE.DoubleSide,
      });
      const pip = new THREE.Mesh(pipGeo, pipMat);
      pip.position.set((i - 1) * 0.45, 0, 0.01);
      this.hpBarGroup.add(pip);
      this.hpPips.push(pip);
    }
    this.group.add(this.hpBarGroup);
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.22;
  }

  public triggerStrikePose(): void {
    this.strikeSpinTimer = 0.24;
  }

  public sync(state: PlayerState, dt: number, cameraPos: THREE.Vector3): void {
    this.group.visible = state.alive;
    if (!state.alive) return;

    // Smooth lateral dash interpolation
    const targetX = laneToX(state.targetLane);
    const prevX = this.currentX;
    const lerpSpeed = state.activePowerUp === 'BOOST_2X' ? 20 : 14;
    this.currentX += (targetX - this.currentX) * Math.min(1, dt * lerpSpeed);
    const vx = (this.currentX - prevX) / Math.max(dt, 0.001);
    this.dashTilt += (-vx * 0.028 - this.dashTilt) * Math.min(1, dt * 12);

    this.group.position.x = this.currentX;
    this.group.position.z = state.zOffset ?? 0;

    // Bobbing & Candle Gate poses
    this.bobPhase += dt * 8;
    let targetY = Math.sin(this.bobPhase) * 0.06;
    let targetPitch = 0;
    let targetScaleY = 1;

    if (state.marketCall === 'HIGHER' || state.actionPose === 'JUMP') {
      targetY = 1.65 + Math.sin(this.bobPhase * 1.4) * 0.12;
      this.jumpAura.visible = true;
      this.jumpAura.rotation.y += dt * 4;
      this.slideAura.visible = false;
    } else if (state.marketCall === 'LOWER' || state.actionPose === 'SLIDE') {
      targetY = -0.15;
      targetPitch = 0.55; // low cyber-slide lean
      targetScaleY = 0.62;
      this.jumpAura.visible = false;
      this.slideAura.visible = true;
    } else {
      this.jumpAura.visible = false;
      this.slideAura.visible = false;
    }

    this.bodyGroup.position.y += (targetY - this.bodyGroup.position.y) * Math.min(1, dt * 14);
    this.bodyGroup.rotation.x += (targetPitch - this.bodyGroup.rotation.x) * Math.min(1, dt * 14);
    this.bodyGroup.rotation.z = this.dashTilt;
    this.bodyGroup.scale.y += (targetScaleY - this.bodyGroup.scale.y) * Math.min(1, dt * 14);

    if (this.strikeSpinTimer > 0) {
      this.strikeSpinTimer -= dt;
      this.bodyGroup.rotation.y += dt * 26;
    } else {
      this.bodyGroup.rotation.y = 0;
    }

    // Shield & Boost visuals
    this.shieldMesh.visible = state.hasShield;
    if (state.hasShield) {
      this.shieldMesh.rotation.y += dt * 2.2;
    }
    this.boostWings.visible = state.activePowerUp === 'BOOST_2X';

    // Hit flash
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      this.chassisMat.emissive.setHex(0xffffff);
    } else {
      this.chassisMat.emissive.copy(this.baseColor).multiplyScalar(0.18);
    }

    // HP Pips
    const pipColor =
      state.hp >= 3 ? 0x00ff88 : state.hp === 2 ? 0xffd166 : 0xff2a55;
    this.hpPips.forEach((pip, idx) => {
      pip.visible = idx < state.hp;
      (pip.material as THREE.MeshBasicMaterial).color.setHex(pipColor);
    });
    this.hpBarGroup.lookAt(cameraPos);
  }
}

/**
 * Floating golden Mystery Crate cube.
 */
export class CrateEntity {
  public readonly group = new THREE.Group();
  private inner: THREE.Mesh;
  private outer: THREE.Mesh;

  constructor() {
    const innerGeo = new THREE.BoxGeometry(0.7, 0.7, 0.7);
    const innerMat = new THREE.MeshStandardMaterial({
      color: 0xffc300,
      emissive: 0xff8800,
      emissiveIntensity: 0.75,
      roughness: 0.2,
      metalness: 0.8,
    });
    this.inner = new THREE.Mesh(innerGeo, innerMat);

    const outerGeo = new THREE.BoxGeometry(1.02, 1.02, 1.02);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xfff3b0,
      wireframe: true,
    });
    this.outer = new THREE.Mesh(outerGeo, outerMat);

    this.group.add(this.inner, this.outer);
    this.group.position.y = 1.05;
  }

  public update(dt: number, time: number): void {
    this.inner.rotation.y += dt * 2.4;
    this.inner.rotation.x += dt * 1.3;
    this.outer.rotation.y -= dt * 1.8;
    this.group.position.y = 1.05 + Math.sin(time * 4) * 0.16;
  }
}

/**
 * Track laser hazard spanning 1 lane.
 */
export class HazardEntity {
  public readonly group = new THREE.Group();

  constructor() {
    const beamGeo = new THREE.CylinderGeometry(0.1, 0.1, LANE_WIDTH * 0.9, 10);
    const beamMat = new THREE.MeshBasicMaterial({ color: 0xff1e56 });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.rotation.z = Math.PI / 2;
    beam.position.y = 0.85;

    const glowGeo = new THREE.BoxGeometry(LANE_WIDTH * 0.9, 0.38, 0.22);
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xff2a85,
      transparent: true,
      opacity: 0.35,
    });
    const glow = new THREE.Mesh(glowGeo, glowMat);
    glow.position.y = 0.85;

    const pylonGeo = new THREE.BoxGeometry(0.2, 1.35, 0.25);
    const pylonMat = new THREE.MeshStandardMaterial({
      color: 0x22263d,
      emissive: 0xff1e56,
      emissiveIntensity: 0.4,
    });
    const leftPylon = new THREE.Mesh(pylonGeo, pylonMat);
    leftPylon.position.set(-LANE_WIDTH * 0.44, 0.68, 0);
    const rightPylon = new THREE.Mesh(pylonGeo, pylonMat);
    rightPylon.position.set(LANE_WIDTH * 0.44, 0.68, 0);

    this.group.add(beam, glow, leftPylon, rightPylon);
  }
}

/**
 * Massive Market Candle Gate that approaches at 0:30 - 0:33 across all 5 lanes.
 */
export class CandleGateEntity {
  public readonly group = new THREE.Group();
  private topBeamMat: THREE.MeshBasicMaterial;
  private bottomBeamMat: THREE.MeshBasicMaterial;

  constructor() {
    const span = TRACK_WIDTH + 1.5;

    // Left & right towering neon pillars
    const pillarGeo = new THREE.BoxGeometry(1.4, 12, 1.4);
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0x101426,
      emissive: 0x6a00f4,
      emissiveIntensity: 0.5,
      metalness: 0.8,
      roughness: 0.2,
    });
    const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
    leftPillar.position.set(-span / 2, 5.5, 0);
    const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
    rightPillar.position.set(span / 2, 5.5, 0);
    this.group.add(leftPillar, rightPillar);

    // Top Arch
    const archGeo = new THREE.BoxGeometry(span + 1.4, 1.1, 1.4);
    const arch = new THREE.Mesh(archGeo, pillarMat);
    arch.position.set(0, 11.2, 0);
    this.group.add(arch);

    // Upper Emerald Laser (JUMP = HIGHER)
    const beamGeo = new THREE.BoxGeometry(span - 0.5, 0.35, 0.35);
    this.topBeamMat = new THREE.MeshBasicMaterial({
      color: 0x00ff88,
      transparent: true,
      opacity: 0.85,
    });
    const topBeam = new THREE.Mesh(beamGeo, this.topBeamMat);
    topBeam.position.set(0, 3.2, 0);
    this.group.add(topBeam);

    // Lower Crimson Laser (SLIDE = LOWER)
    this.bottomBeamMat = new THREE.MeshBasicMaterial({
      color: 0xff2a55,
      transparent: true,
      opacity: 0.85,
    });
    const bottomBeam = new THREE.Mesh(beamGeo, this.bottomBeamMat);
    bottomBeam.position.set(0, 1.0, 0);
    this.group.add(bottomBeam);

    this.group.visible = false;
  }

  public update(visible: boolean, gateProgress: number, isBullish: boolean): void {
    this.group.visible = visible;
    if (!visible) return;
    // Approaches from z = -115 to z = 0
    this.group.position.z = -115 * (1 - gateProgress);
    this.topBeamMat.opacity = isBullish ? 0.95 : 0.45;
    this.bottomBeamMat.opacity = !isBullish ? 0.95 : 0.45;
  }
}

/**
 * Placeholder neon energy projectile fired by players during PvP brawl.
 */
export class ProjectileEntity {
  public readonly group = new THREE.Group();

  constructor(colorHex: string) {
    const coreGeo = new THREE.BoxGeometry(0.28, 0.28, 1.35);
    const coreMat = new THREE.MeshBasicMaterial({ color: colorHex });
    const core = new THREE.Mesh(coreGeo, coreMat);
    core.position.y = 0.95;

    const haloGeo = new THREE.BoxGeometry(0.5, 0.5, 1.5);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.3,
    });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.position.y = 0.95;

    this.group.add(core, halo);
  }
}
