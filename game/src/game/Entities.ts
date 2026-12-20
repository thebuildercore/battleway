import * as THREE from 'three';
import {
  AssetLibrary,
  type BuildingAssetKey,
  type CharacterAssetKey,
} from './AssetLibrary';
import {
  LANE_COUNT,
  LANE_WIDTH,
  TRACK_LENGTH,
  TRACK_WIDTH,
  laneToX,
} from './constants';
import type { LevelConfig, PlayerState } from './types';

const CHAR_CYCLE: CharacterAssetKey[] = ['hero', 'cyber', 'bot'];

/**
 * Sky gradient dome with glowing sun disc (adapts dynamically per level theme).
 */
export class SkyDome {
  public readonly mesh: THREE.Mesh;
  private uniforms: {
    topColor: { value: THREE.Color };
    bottomColor: { value: THREE.Color };
    sunColor: { value: THREE.Color };
    sunDir: { value: THREE.Vector3 };
  };

  constructor() {
    this.uniforms = {
      topColor: { value: new THREE.Color(0x1f8fff) },
      bottomColor: { value: new THREE.Color(0xbce8ff) },
      sunColor: { value: new THREE.Color(0xfff5c0) },
      sunDir: { value: new THREE.Vector3(0.32, 0.34, -0.88).normalize() },
    };

    const geo = new THREE.SphereGeometry(220, 32, 20);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: this.uniforms,
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 bottomColor;
        uniform vec3 sunColor;
        uniform vec3 sunDir;
        varying vec3 vWorldDir;
        void main() {
          float h = clamp(vWorldDir.y * 1.35 + 0.12, 0.0, 1.0);
          vec3 col = mix(bottomColor, topColor, pow(h, 0.65));
          float sunDot = max(dot(normalize(vWorldDir), normalize(sunDir)), 0.0);
          float sunHalo = pow(sunDot, 10.0) * 0.38;
          float sunCore = smoothstep(0.994, 0.9985, sunDot) * 1.15;
          col += sunColor * (sunHalo + sunCore);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    this.mesh = new THREE.Mesh(geo, mat);
  }

  public applyLevel(level: number): void {
    switch (level) {
      case 2: // Golden sunset
        this.uniforms.topColor.value.set(0x3a5ba0);
        this.uniforms.bottomColor.value.set(0xffbe7b);
        this.uniforms.sunColor.value.set(0xffe194);
        break;
      case 3: // Twilight crossing
        this.uniforms.topColor.value.set(0x3c1e70);
        this.uniforms.bottomColor.value.set(0xd7a6f3);
        this.uniforms.sunColor.value.set(0xffc8dd);
        break;
      case 4: // Sunset express
        this.uniforms.topColor.value.set(0x8e2de2);
        this.uniforms.bottomColor.value.set(0xffa6c1);
        this.uniforms.sunColor.value.set(0xfff0aa);
        break;
      case 5: // Emerald dawn
        this.uniforms.topColor.value.set(0x008b8b);
        this.uniforms.bottomColor.value.set(0xc9ffe5);
        this.uniforms.sunColor.value.set(0xffffd1);
        break;
      default: // Sunny Metro (Subway Surfers daylight blue!)
        this.uniforms.topColor.value.set(0x1f8fff);
        this.uniforms.bottomColor.value.set(0xc8eeff);
        this.uniforms.sunColor.value.set(0xfff6c8);
        break;
    }
  }
}

/**
 * Pooled particle system for hits, crate pickups, shockwaves, and celebrations.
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

  constructor(poolSize = 220) {
    const geo = new THREE.BoxGeometry(0.19, 0.19, 0.19);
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
      p.mesh.scale.setScalar(0.75 + Math.random() * 0.9);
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
      p.vel.y -= 18 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.mesh.rotation.x += 6 * dt;
      p.mesh.rotation.y += 5 * dt;
      const t = 1 - p.life / p.maxLife;
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = t;
      p.mesh.scale.setScalar(Math.max(0.05, t));
    }
  }
}

interface SceneryChunk {
  group: THREE.Group;
  z: number;
}

/**
 * Vibrant Subway-Surfers-inspired 5-lane railway track surrounded by concrete sidewalks,
 * hazard curbs, scrolling CC0 city buildings, streetlights, trees, bushes, drifting clouds,
 * overhead BATTLEWAY billboard gantries, and live market candlestick beacons.
 */
export class TrackSystem {
  public readonly group = new THREE.Group();
  private trackMaterials: THREE.MeshStandardMaterial[] = [];
  private sidewalkMaterials: THREE.MeshStandardMaterial[] = [];
  private trackTextures: THREE.Texture[] = [];
  private sidewalkTextures: THREE.Texture[] = [];
  private billboardMats: THREE.MeshBasicMaterial[] = [];
  private leftCurbMat!: THREE.MeshStandardMaterial;
  private rightCurbMat!: THREE.MeshStandardMaterial;

  private cityChunks: SceneryChunk[] = [];
  private clouds: SceneryChunk[] = [];
  private gantries: SceneryChunk[] = [];
  private candles: { group: THREE.Group; active: boolean; z: number }[] = [];

  private currentTiltZ = 0;
  private scrollDistance = 0;
  private cityPopulated = false;

  private readonly chunkSpacing = 21;
  private readonly chunkCount = 7;

  constructor() {
    // Wide warm ground skirt beyond sidewalks so horizon never shows gaps
    const groundGeo = new THREE.PlaneGeometry(240, 260);
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x6ea85d,
      roughness: 0.95,
      metalness: 0.0,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(0, -0.18, -TRACK_LENGTH / 2 + 16);
    ground.receiveShadow = true;
    this.group.add(ground);

    // 5 parallel railway track strips (textured with subway_track.jpg once loaded)
    const laneGeo = new THREE.PlaneGeometry(LANE_WIDTH, TRACK_LENGTH + 40);
    for (let i = 0; i < LANE_COUNT; i++) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xb7ab9a,
        roughness: 0.88,
        metalness: 0.1,
      });
      const strip = new THREE.Mesh(laneGeo, mat);
      strip.rotation.x = -Math.PI / 2;
      strip.position.set(laneToX(i), 0, -TRACK_LENGTH / 2 + 16);
      strip.receiveShadow = true;
      this.group.add(strip);
      this.trackMaterials.push(mat);

      // Subtle painted yellow tie divider edge
      if (i > 0) {
        const edgeX = -((LANE_COUNT * LANE_WIDTH) / 2) + i * LANE_WIDTH;
        const seam = new THREE.Mesh(
          new THREE.BoxGeometry(0.12, 0.03, TRACK_LENGTH + 40),
          new THREE.MeshStandardMaterial({ color: 0xe9d8a6, roughness: 0.7 })
        );
        seam.position.set(edgeX, 0.015, -TRACK_LENGTH / 2 + 16);
        seam.receiveShadow = true;
        this.group.add(seam);
      }
    }

    // Left & right raised concrete sidewalks
    const sidewalkWidth = 10;
    const sidewalkGeo = new THREE.BoxGeometry(sidewalkWidth, 0.36, TRACK_LENGTH + 40);
    for (const side of [-1, 1]) {
      const sMat = new THREE.MeshStandardMaterial({
        color: 0xded6c5,
        roughness: 0.82,
        metalness: 0.05,
      });
      const sidewalk = new THREE.Mesh(sidewalkGeo, sMat);
      sidewalk.position.set(
        side * (TRACK_WIDTH / 2 + sidewalkWidth / 2 - 0.3),
        0.16,
        -TRACK_LENGTH / 2 + 16
      );
      sidewalk.receiveShadow = true;
      this.group.add(sidewalk);
      this.sidewalkMaterials.push(sMat);
    }

    // Bright painted curbs bordering the track
    const curbGeo = new THREE.BoxGeometry(0.45, 0.42, TRACK_LENGTH + 40);
    this.leftCurbMat = new THREE.MeshStandardMaterial({
      color: 0x00d9c0,
      roughness: 0.45,
      metalness: 0.2,
    });
    this.rightCurbMat = new THREE.MeshStandardMaterial({
      color: 0xff5d8f,
      roughness: 0.45,
      metalness: 0.2,
    });
    const leftCurb = new THREE.Mesh(curbGeo, this.leftCurbMat);
    leftCurb.position.set(-TRACK_WIDTH / 2 + 0.1, 0.21, -TRACK_LENGTH / 2 + 16);
    leftCurb.castShadow = true;
    leftCurb.receiveShadow = true;
    const rightCurb = new THREE.Mesh(curbGeo, this.rightCurbMat);
    rightCurb.position.set(TRACK_WIDTH / 2 - 0.1, 0.21, -TRACK_LENGTH / 2 + 16);
    rightCurb.castShadow = true;
    rightCurb.receiveShadow = true;
    this.group.add(leftCurb, rightCurb);

    // Build placeholder gantry frames (upgraded with billboard texture once loaded)
    for (let i = 0; i < 2; i++) {
      const g = this.buildGantry();
      const z = -42 - i * 68;
      g.position.set(0, 0, z);
      this.group.add(g);
      this.gantries.push({ group: g, z });
    }

    // Pre-allocate market candlestick beacons along track edges
    for (let i = 0; i < 20; i++) {
      const cGroup = new THREE.Group();
      cGroup.visible = false;
      this.group.add(cGroup);
      this.candles.push({ group: cGroup, active: false, z: 0 });
    }

    // Populate CC0 city scenery, trees, streetlights, and clouds once assets load
    AssetLibrary.get().onReady(() => {
      this.applyTextures();
      this.populateCity();
    });
  }

  private buildGantry(): THREE.Group {
    const g = new THREE.Group();
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x3b4252,
      roughness: 0.45,
      metalness: 0.75,
    });
    const span = TRACK_WIDTH + 1.8;

    const legGeo = new THREE.BoxGeometry(0.55, 11.5, 0.55);
    const leftLeg = new THREE.Mesh(legGeo, steelMat);
    leftLeg.position.set(-span / 2, 5.75, 0);
    leftLeg.castShadow = true;
    const rightLeg = new THREE.Mesh(legGeo, steelMat);
    rightLeg.position.set(span / 2, 5.75, 0);
    rightLeg.castShadow = true;

    const beam = new THREE.Mesh(new THREE.BoxGeometry(span + 0.6, 0.7, 0.65), steelMat);
    beam.position.set(0, 11.2, 0);
    beam.castShadow = true;

    const boardMat = new THREE.MeshBasicMaterial({ color: 0x102138 });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(span - 0.8, 4.1), boardMat);
    board.position.set(0, 10.6, 0.42);
    this.billboardMats.push(boardMat);

    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(span - 0.4, 4.45, 0.25),
      new THREE.MeshStandardMaterial({ color: 0xf4a261, roughness: 0.4, metalness: 0.4 })
    );
    frame.position.set(0, 10.6, 0.25);

    g.add(leftLeg, rightLeg, beam, frame, board);
    return g;
  }

  private applyTextures(): void {
    const lib = AssetLibrary.get();
    const trackTex = lib.getTexture('track');
    if (trackTex) {
      this.trackMaterials.forEach((mat) => {
        const t = trackTex.clone();
        t.needsUpdate = true;
        t.repeat.set(1, 22);
        mat.map = t;
        mat.color.setHex(0xffffff);
        mat.needsUpdate = true;
        this.trackTextures.push(t);
      });
    }

    const sidewalkTex = lib.getTexture('sidewalk');
    if (sidewalkTex) {
      this.sidewalkMaterials.forEach((mat) => {
        const t = sidewalkTex.clone();
        t.needsUpdate = true;
        t.repeat.set(2.5, 22);
        mat.map = t;
        mat.color.setHex(0xffffff);
        mat.needsUpdate = true;
        this.sidewalkTextures.push(t);
      });
    }

    const billboardTex = lib.getTexture('billboard');
    if (billboardTex) {
      for (const bm of this.billboardMats) {
        bm.map = billboardTex;
        bm.color.setHex(0xffffff);
        bm.needsUpdate = true;
      }
    }
  }

  private populateCity(): void {
    if (this.cityPopulated) return;
    this.cityPopulated = true;

    const lib = AssetLibrary.get();
    const bKeys: BuildingAssetKey[] = lib.getBuildingKeys();
    const buildingOrder: BuildingAssetKey[] = bKeys.length
      ? bKeys
      : ['b1Large', 'b2Large', 'b3Big', 'b4', 'b1Small', 'b2Small', 'house1'];

    for (let i = 0; i < this.chunkCount; i++) {
      const chunkGroup = new THREE.Group();
      const z = 18 - i * this.chunkSpacing;
      chunkGroup.position.z = z;

      for (const side of [-1, 1]) {
        // Primary front-row city building facing the railway
        const bKey = buildingOrder[(i * 2 + (side > 0 ? 1 : 0)) % buildingOrder.length];
        const targetH = bKey.includes('Large') || bKey.includes('Big') || bKey === 'b4' ? 14 + (i % 3) * 3 : 9.5 + (i % 2) * 2;
        const bldg = lib.cloneBuilding(bKey, targetH);
        if (bldg) {
          bldg.traverse((ch) => {
            if ((ch as THREE.Mesh).isMesh) {
              ch.castShadow = false;
              ch.receiveShadow = false;
            }
          });
          bldg.position.set(side * 14.5, 0.34, 0);
          bldg.rotation.y = side === -1 ? Math.PI / 2 : -Math.PI / 2;
          chunkGroup.add(bldg);
        }

        // Occasional tall background skyline building for urban depth
        if (i % 2 === 0) {
          const backKey = buildingOrder[(i + (side > 0 ? 3 : 5)) % buildingOrder.length];
          const backBldg = lib.cloneBuilding(backKey, 20 + ((i + 1) % 3) * 4);
          if (backBldg) {
            backBldg.traverse((ch) => {
              if ((ch as THREE.Mesh).isMesh) {
                ch.castShadow = false;
                ch.receiveShadow = false;
              }
            });
            backBldg.position.set(side * 26.5, 0.0, -5);
            backBldg.rotation.y = side === -1 ? Math.PI / 2 : -Math.PI / 2;
            chunkGroup.add(backBldg);
          }
        }

        // Streetlight along the curb edge
        const lamp = lib.cloneProp('streetlight', 5.8, false, false);
        if (lamp) {
          lamp.position.set(side * (TRACK_WIDTH / 2 + 1.15), 0.34, -5.5);
          chunkGroup.add(lamp);
        }

        // Alternate leafy trees, bushes, traffic lights, and stop signs
        if (i % 2 === 0) {
          const treeKey = (i + (side > 0 ? 1 : 0)) % 2 === 0 ? 'tree1' : 'tree2';
          const tree = lib.cloneProp(treeKey, 5.2 + (i % 2) * 1.1, false, false);
          if (tree) {
            tree.position.set(side * (TRACK_WIDTH / 2 + 2.4), 0.34, 3.2);
            chunkGroup.add(tree);
          }
          const bush = lib.cloneProp('bush1', 1.25, false, false);
          if (bush) {
            bush.position.set(side * (TRACK_WIDTH / 2 + 2.2), 0.34, 5.1);
            chunkGroup.add(bush);
          }
        } else {
          const sign = lib.cloneProp(
            side === -1 ? 'trafficLight' : 'stopSign',
            side === -1 ? 4.4 : 2.9,
            false,
            false
          );
          if (sign) {
            sign.position.set(side * (TRACK_WIDTH / 2 + 1.4), 0.34, 3.5);
            sign.rotation.y = side === -1 ? Math.PI / 2 : 0;
            chunkGroup.add(sign);
          }
        }
      }

      this.group.add(chunkGroup);
      this.cityChunks.push({ group: chunkGroup, z });
    }

    // Floating CC0 clouds high above the city skyline
    for (let i = 0; i < 8; i++) {
      const cloudKey = i % 2 === 0 ? 'cloud1' : 'cloud2';
      const cloud = lib.cloneProp(cloudKey, 3.8 + (i % 3) * 1.2, false, false);
      if (cloud) {
        const g = new THREE.Group();
        g.add(cloud);
        const z = -15 - i * 21;
        g.position.set((i % 2 === 0 ? -1 : 1) * (12 + (i % 3) * 14), 24 + (i % 3) * 5, z);
        this.group.add(g);
        this.clouds.push({ group: g, z });
      }
    }
  }

  public applyLevelTheme(level: LevelConfig): void {
    this.leftCurbMat.color.set(level.railLeftColor);
    this.rightCurbMat.color.set(level.railRightColor);
  }

  public spawnCandlestick(bullish: boolean, magnitude = 1): void {
    const slot = this.candles.find((c) => !c.active);
    if (!slot) return;

    while (slot.group.children.length > 0) {
      slot.group.remove(slot.group.children[0]);
    }

    const color = bullish ? 0x00e676 : 0xff2a55;
    const height = Math.min(8.5, 2.0 + magnitude * 3.0 + Math.random() * 1.4);
    const bodyMat = new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.88,
      roughness: 0.25,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.65, height, 0.65), bodyMat);
    body.position.y = height / 2 + 0.5;
    const wick = new THREE.Mesh(new THREE.BoxGeometry(0.14, height + 1.8, 0.14), bodyMat);
    wick.position.y = height / 2 + 0.5;
    slot.group.add(body, wick);

    const side = Math.random() > 0.5 ? 1 : -1;
    slot.z = -115;
    slot.group.position.set(side * (TRACK_WIDTH / 2 + 0.7), 0, slot.z);
    slot.group.visible = true;
    slot.active = true;
  }

  public update(dt: number, speed: number, priceDeltaPct: number): void {
    this.scrollDistance += speed * dt;

    // Scroll track & sidewalk textures smoothly toward the camera (+Z)
    const trackRepeatRate = 22 / (TRACK_LENGTH + 40);
    for (const tex of this.trackTextures) {
      tex.offset.y = (this.scrollDistance * trackRepeatRate) % 1;
    }
    for (const tex of this.sidewalkTextures) {
      tex.offset.y = (this.scrollDistance * trackRepeatRate) % 1;
    }

    // Recycle city streetscape chunks
    const totalLen = this.chunkCount * this.chunkSpacing;
    for (const chunk of this.cityChunks) {
      chunk.z += speed * dt;
      if (chunk.z > 24) {
        chunk.z -= totalLen;
      }
      chunk.group.position.z = chunk.z;
    }

    // Recycle overhead billboard gantries
    for (const gantry of this.gantries) {
      gantry.z += speed * dt;
      if (gantry.z > 22) {
        gantry.z -= 136;
      }
      gantry.group.position.z = gantry.z;
    }

    // Gently drift clouds overhead
    for (const cloud of this.clouds) {
      cloud.z += speed * 0.16 * dt;
      if (cloud.z > 24) {
        cloud.z -= 168;
      }
      cloud.group.position.z = cloud.z;
    }

    // Scroll market candlestick beacons
    for (const c of this.candles) {
      if (!c.active) continue;
      c.z += speed * dt;
      c.group.position.z = c.z;
      if (c.z > 20) {
        c.active = false;
        c.group.visible = false;
      }
    }

    // Subtle dynamic lean on market swings
    const clamped = Math.max(-0.04, Math.min(0.04, priceDeltaPct));
    const targetTiltZ = -clamped * 0.35;
    this.currentTiltZ += (targetTiltZ - this.currentTiltZ) * Math.min(1, dt * 4);
    this.group.rotation.z = this.currentTiltZ;
  }
}

/**
 * Animated CC0 3D Character Runner (`hero`, `cyber`, or `bot`) with AnimationMixer,
 * glowing slot-color foot ring, shield bubble, boost wings, jump/slide auras, and HP bar.
 */
export class RunnerEntity {
  public readonly group = new THREE.Group();
  private bodyGroup = new THREE.Group();
  private fallbackMesh: THREE.Group;
  private modelLoaded = false;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<string, THREE.AnimationAction>();
  private currentAnim = '';

  private shieldMesh: THREE.Mesh;
  private boostWings: THREE.Group;
  private jumpAura: THREE.Group;
  private slideAura: THREE.Mesh;
  private hpPips: THREE.Mesh[] = [];
  private hpBarGroup = new THREE.Group();

  private hitFlashTimer = 0;
  private strikeSpinTimer = 0;
  private hitAnimTimer = 0;
  private dashTilt = 0;
  private currentX = 0;
  private bobPhase = Math.random() * Math.PI * 2;
  private baseColor: THREE.Color;
  private charKey: CharacterAssetKey;

  constructor(player: PlayerState, slotIndex = 0) {
    this.baseColor = new THREE.Color(player.color);
    this.charKey = CHAR_CYCLE[Math.abs(slotIndex) % CHAR_CYCLE.length];
    this.currentX = laneToX(player.lane);
    this.group.position.set(this.currentX, 0, player.zOffset ?? 0);
    this.group.add(this.bodyGroup);

    // Subtle glowing team-color foot ring so every player stands out sharply
    const ringGeo = new THREE.RingGeometry(0.62, 0.86, 28);
    const ringMat = new THREE.MeshBasicMaterial({
      color: this.baseColor,
      transparent: true,
      opacity: player.isLocal ? 0.92 : 0.65,
      side: THREE.DoubleSide,
    });
    const footRing = new THREE.Mesh(ringGeo, ringMat);
    footRing.rotation.x = -Math.PI / 2;
    footRing.position.y = 0.04;
    this.group.add(footRing);

    // Lightweight fallback shown only until GLB loads
    this.fallbackMesh = this.createFallbackRunner();
    this.bodyGroup.add(this.fallbackMesh);

    // Shield bubble
    this.shieldMesh = new THREE.Mesh(
      new THREE.SphereGeometry(1.25, 18, 14),
      new THREE.MeshBasicMaterial({
        color: 0x00e5ff,
        wireframe: true,
        transparent: true,
        opacity: 0.55,
      })
    );
    this.shieldMesh.position.y = 1.1;
    this.shieldMesh.visible = false;
    this.bodyGroup.add(this.shieldMesh);

    // 2x Boost golden wings
    this.boostWings = new THREE.Group();
    const wingMat = new THREE.MeshBasicMaterial({
      color: 0xffe600,
      transparent: true,
      opacity: 0.9,
    });
    const lw = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.12, 0.52), wingMat);
    lw.position.set(-0.92, 1.35, 0.25);
    lw.rotation.z = 0.35;
    const rw = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.12, 0.52), wingMat);
    rw.position.set(0.92, 1.35, 0.25);
    rw.rotation.z = -0.35;
    this.boostWings.add(lw, rw);
    this.boostWings.visible = false;
    this.bodyGroup.add(this.boostWings);

    // Jump (UP) emerald ring
    this.jumpAura = new THREE.Group();
    const jr = new THREE.Mesh(
      new THREE.TorusGeometry(0.9, 0.08, 8, 24),
      new THREE.MeshBasicMaterial({ color: 0x00e676, transparent: true, opacity: 0.9 })
    );
    jr.rotation.x = Math.PI / 2;
    jr.position.y = 0.15;
    this.jumpAura.add(jr);
    this.jumpAura.visible = false;
    this.bodyGroup.add(this.jumpAura);

    // Slide (DOWN) crimson ring
    this.slideAura = new THREE.Mesh(
      new THREE.RingGeometry(0.65, 1.12, 24),
      new THREE.MeshBasicMaterial({
        color: 0xff2a55,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
      })
    );
    this.slideAura.rotation.x = -Math.PI / 2;
    this.slideAura.position.y = 0.08;
    this.slideAura.visible = false;
    this.group.add(this.slideAura);

    // Floating 3-segment HP bar above runner
    this.hpBarGroup.position.set(0, 2.55, 0);
    const bg = new THREE.Mesh(
      new THREE.PlaneGeometry(1.42, 0.24),
      new THREE.MeshBasicMaterial({
        color: 0x0d111d,
        transparent: true,
        opacity: 0.82,
        side: THREE.DoubleSide,
      })
    );
    this.hpBarGroup.add(bg);
    const pipGeo = new THREE.PlaneGeometry(0.38, 0.14);
    for (let i = 0; i < 3; i++) {
      const pip = new THREE.Mesh(
        pipGeo,
        new THREE.MeshBasicMaterial({ color: 0x00e676, side: THREE.DoubleSide })
      );
      pip.position.set((i - 1) * 0.43, 0, 0.01);
      this.hpBarGroup.add(pip);
      this.hpPips.push(pip);
    }
    this.group.add(this.hpBarGroup);

    // Attach animated CC0 GLB model as soon as AssetLibrary finishes loading
    AssetLibrary.get().onReady(() => this.attachCharacterModel());
  }

  private createFallbackRunner(): THREE.Group {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: this.baseColor,
      roughness: 0.35,
      metalness: 0.3,
    });
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.38, 0.85, 6, 12), mat);
    body.position.y = 0.95;
    body.castShadow = true;
    const head = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 12, 12),
      new THREE.MeshStandardMaterial({ color: 0xfff3e0, roughness: 0.5 })
    );
    head.position.y = 1.72;
    head.castShadow = true;
    g.add(body, head);
    return g;
  }

  private attachCharacterModel(): void {
    if (this.modelLoaded) return;
    const loaded = AssetLibrary.get().cloneCharacter(this.charKey, 2.08);
    if (!loaded) return;

    this.modelLoaded = true;
    this.bodyGroup.remove(this.fallbackMesh);
    this.bodyGroup.add(loaded.scene);

    this.mixer = new THREE.AnimationMixer(loaded.scene);
    for (const clip of loaded.animations) {
      const key = clip.name.split('|').pop()?.toLowerCase() ?? clip.name.toLowerCase();
      this.actions.set(key, this.mixer.clipAction(clip));
    }

    this.playBestAnim(['run', 'running', 'walk'], 1.25);
  }

  private playBestAnim(candidates: string[], timeScale = 1.0): void {
    if (!this.mixer) return;
    for (const name of candidates) {
      const action = this.actions.get(name);
      if (action) {
        if (this.currentAnim === name) {
          action.setEffectiveTimeScale(timeScale);
          return;
        }
        const prev = this.actions.get(this.currentAnim);
        action.reset().setEffectiveTimeScale(timeScale).fadeIn(0.12).play();
        if (prev && prev !== action) {
          prev.fadeOut(0.12);
        }
        this.currentAnim = name;
        return;
      }
    }
  }

  public triggerHitFlash(): void {
    this.hitFlashTimer = 0.24;
    this.hitAnimTimer = 0.35;
  }

  public triggerStrikePose(): void {
    this.strikeSpinTimer = 0.32;
  }

  public sync(state: PlayerState, dt: number, cameraPos: THREE.Vector3, isLobby = false): void {
    this.group.visible = state.alive;
    if (!state.alive) return;

    if (this.mixer) {
      this.mixer.update(dt);
    }

    const targetX = laneToX(state.targetLane);
    const prevX = this.currentX;
    const lerpSpeed = state.activePowerUp === 'BOOST_2X' ? 20 : 14;
    this.currentX += (targetX - this.currentX) * Math.min(1, dt * lerpSpeed);
    const vx = (this.currentX - prevX) / Math.max(dt, 0.001);
    this.dashTilt += (-vx * 0.025 - this.dashTilt) * Math.min(1, dt * 12);

    this.group.position.x = this.currentX;
    this.group.position.z = state.zOffset ?? 0;

    this.bobPhase += dt * 8;
    let targetY = 0;
    let targetPitch = 0;
    let targetScaleY = 1;

    if (this.strikeSpinTimer > 0) {
      this.strikeSpinTimer -= dt;
      this.playBestAnim(['punch', 'sword_slash', 'punch_right', 'run'], 1.6);
    } else if (this.hitAnimTimer > 0) {
      this.hitAnimTimer -= dt;
      this.playBestAnim(['hitreact', 'hitrecieve', 'run'], 1.4);
    } else if (state.marketCall === 'HIGHER' || state.actionPose === 'JUMP') {
      targetY = 1.55 + Math.sin(this.bobPhase * 1.4) * 0.08;
      this.jumpAura.visible = true;
      this.jumpAura.rotation.y += dt * 4;
      this.slideAura.visible = false;
      this.playBestAnim(['jump', 'jump_idle', 'walkjump'], 1.15);
    } else if (state.marketCall === 'LOWER' || state.actionPose === 'SLIDE') {
      targetY = -0.1;
      targetPitch = 0.25;
      targetScaleY = 0.72;
      this.jumpAura.visible = false;
      this.slideAura.visible = true;
      this.playBestAnim(['duck', 'roll', 'sitting'], 1.35);
    } else if (isLobby) {
      this.jumpAura.visible = false;
      this.slideAura.visible = false;
      this.playBestAnim(['idle', 'idle_neutral', 'wave'], 1.0);
    } else {
      this.jumpAura.visible = false;
      this.slideAura.visible = false;
      const runSpeed = state.activePowerUp === 'BOOST_2X' ? 1.65 : 1.28;
      this.playBestAnim(['run', 'running', 'walk'], runSpeed);
    }

    this.bodyGroup.position.y += (targetY - this.bodyGroup.position.y) * Math.min(1, dt * 14);
    this.bodyGroup.rotation.x += (targetPitch - this.bodyGroup.rotation.x) * Math.min(1, dt * 14);
    this.bodyGroup.rotation.z = this.dashTilt;
    this.bodyGroup.scale.y += (targetScaleY - this.bodyGroup.scale.y) * Math.min(1, dt * 14);

    if (this.strikeSpinTimer > 0) {
      this.bodyGroup.rotation.y = Math.sin(this.strikeSpinTimer * 18) * 0.5;
    } else {
      this.bodyGroup.rotation.y = 0;
    }

    this.shieldMesh.visible = state.hasShield;
    if (state.hasShield) {
      this.shieldMesh.rotation.y += dt * 2.2;
    }
    this.boostWings.visible = state.activePowerUp === 'BOOST_2X';

    // Hit flash on child meshes
    if (this.hitFlashTimer > 0) {
      this.hitFlashTimer -= dt;
      this.bodyGroup.scale.x = 1.08;
    } else {
      this.bodyGroup.scale.x = 1.0;
    }

    // HP Pips
    const pipColor = state.hp >= 3 ? 0x00e676 : state.hp === 2 ? 0xffbe0b : 0xff2a55;
    this.hpPips.forEach((pip, idx) => {
      pip.visible = idx < state.hp;
      (pip.material as THREE.MeshBasicMaterial).color.setHex(pipColor);
    });
    this.hpBarGroup.lookAt(cameraPos);
  }
}

/**
 * Mystery Crate pickup using CC0 Treasure Chest + spinning Coin halo!
 */
export class CrateEntity {
  public readonly group = new THREE.Group();
  private spinner = new THREE.Group();
  private upgraded = false;

  constructor() {
    const inner = new THREE.Mesh(
      new THREE.BoxGeometry(0.75, 0.75, 0.75),
      new THREE.MeshStandardMaterial({
        color: 0xffc300,
        emissive: 0xff8800,
        emissiveIntensity: 0.4,
        roughness: 0.25,
        metalness: 0.7,
      })
    );
    inner.castShadow = true;
    this.spinner.add(inner);
    this.group.add(this.spinner);
    this.group.position.y = 0.7;

    AssetLibrary.get().onReady(() => this.upgradeToModel());
  }

  private upgradeToModel(): void {
    if (this.upgraded) return;
    const chest = AssetLibrary.get().cloneProp('chest', 1.15);
    const coin = AssetLibrary.get().cloneProp('coin', 0.65);
    if (!chest) return;
    this.upgraded = true;
    while (this.spinner.children.length > 0) {
      this.spinner.remove(this.spinner.children[0]);
    }
    this.spinner.add(chest);
    if (coin) {
      coin.position.set(0, 1.35, 0);
      this.spinner.add(coin);
    }
  }

  public update(dt: number, time: number): void {
    this.spinner.rotation.y += dt * 2.2;
    this.group.position.y = 0.2 + Math.sin(time * 4.2) * 0.14;
  }
}

/**
 * Subway barricade obstacle using CC0 Fence model + high-visibility yellow/red warning beam!
 */
export class HazardEntity {
  public readonly group = new THREE.Group();
  private upgraded = false;

  constructor() {
    const bar = new THREE.Mesh(
      new THREE.BoxGeometry(LANE_WIDTH * 0.92, 0.32, 0.24),
      new THREE.MeshStandardMaterial({ color: 0xff2a55, roughness: 0.35 })
    );
    bar.position.y = 0.92;
    bar.castShadow = true;

    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(LANE_WIDTH * 0.94, 0.16, 0.26),
      new THREE.MeshStandardMaterial({ color: 0xffd60a, roughness: 0.35 })
    );
    stripe.position.y = 0.62;
    stripe.castShadow = true;

    const postGeo = new THREE.BoxGeometry(0.18, 1.25, 0.22);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x2b2d42, roughness: 0.5 });
    const lp = new THREE.Mesh(postGeo, postMat);
    lp.position.set(-LANE_WIDTH * 0.42, 0.62, 0);
    lp.castShadow = true;
    const rp = new THREE.Mesh(postGeo, postMat);
    rp.position.set(LANE_WIDTH * 0.42, 0.62, 0);
    rp.castShadow = true;

    this.group.add(bar, stripe, lp, rp);

    AssetLibrary.get().onReady(() => this.upgradeToModel());
  }

  private upgradeToModel(): void {
    if (this.upgraded) return;
    const fence = AssetLibrary.get().cloneProp('fence', 1.25);
    if (!fence) return;
    this.upgraded = true;
    fence.scale.set(0.92, 1, 1);
    this.group.add(fence);
  }
}

/**
 * Massive Market Candle Gate gantry arch across all 5 lanes.
 */
export class CandleGateEntity {
  public readonly group = new THREE.Group();
  private topBeamMat: THREE.MeshBasicMaterial;
  private bottomBeamMat: THREE.MeshBasicMaterial;
  private bannerMat: THREE.MeshBasicMaterial;

  constructor() {
    const span = TRACK_WIDTH + 1.8;
    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x222938,
      metalness: 0.78,
      roughness: 0.28,
    });

    const leftPillar = new THREE.Mesh(new THREE.BoxGeometry(1.3, 12, 1.3), steelMat);
    leftPillar.position.set(-span / 2, 6, 0);
    leftPillar.castShadow = true;
    const rightPillar = new THREE.Mesh(new THREE.BoxGeometry(1.3, 12, 1.3), steelMat);
    rightPillar.position.set(span / 2, 6, 0);
    rightPillar.castShadow = true;
    const arch = new THREE.Mesh(new THREE.BoxGeometry(span + 1.3, 1.2, 1.3), steelMat);
    arch.position.set(0, 11.4, 0);
    arch.castShadow = true;

    this.bannerMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(span - 1.2, 3.6), this.bannerMat);
    banner.position.set(0, 9.2, 0.72);

    const beamGeo = new THREE.BoxGeometry(span - 0.5, 0.42, 0.42);
    this.topBeamMat = new THREE.MeshBasicMaterial({
      color: 0x00e676,
      transparent: true,
      opacity: 0.9,
    });
    const topBeam = new THREE.Mesh(beamGeo, this.topBeamMat);
    topBeam.position.set(0, 3.2, 0);

    this.bottomBeamMat = new THREE.MeshBasicMaterial({
      color: 0xff2a55,
      transparent: true,
      opacity: 0.9,
    });
    const bottomBeam = new THREE.Mesh(beamGeo, this.bottomBeamMat);
    bottomBeam.position.set(0, 1.0, 0);

    this.group.add(leftPillar, rightPillar, arch, banner, topBeam, bottomBeam);
    this.group.visible = false;

    AssetLibrary.get().onReady(() => {
      const tex = AssetLibrary.get().getTexture('billboard');
      if (tex) {
        this.bannerMat.map = tex;
        this.bannerMat.color.setHex(0xffffff);
        this.bannerMat.needsUpdate = true;
      }
    });
  }

  public update(visible: boolean, gateProgress: number, isBullish: boolean): void {
    this.group.visible = visible;
    if (!visible) return;
    this.group.position.z = -115 * (1 - gateProgress);
    this.topBeamMat.opacity = isBullish ? 0.98 : 0.42;
    this.bottomBeamMat.opacity = !isBullish ? 0.98 : 0.42;
  }
}

/**
 * Energy projectile fired by players during PvP brawl.
 */
export class ProjectileEntity {
  public readonly group = new THREE.Group();

  constructor(colorHex: string) {
    const core = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.16, 0.9, 4, 8),
      new THREE.MeshBasicMaterial({ color: colorHex })
    );
    core.rotation.x = Math.PI / 2;
    core.position.y = 1.0;

    const halo = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 })
    );
    halo.position.y = 1.0;
    this.group.add(core, halo);
  }
}
