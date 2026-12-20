import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';

export type CharacterAssetKey = 'hero' | 'cyber' | 'bot';
export type BuildingAssetKey =
  | 'b1Large'
  | 'b1Small'
  | 'b2Large'
  | 'b2Small'
  | 'b3Big'
  | 'b4'
  | 'house1';
export type PropAssetKey =
  | 'streetlight'
  | 'trafficLight'
  | 'stopSign'
  | 'tree1'
  | 'tree2'
  | 'bush1'
  | 'cloud1'
  | 'cloud2'
  | 'chest'
  | 'coin'
  | 'fence';

const CHARACTER_URLS: Record<CharacterAssetKey, string> = {
  hero: '/assets/models/chars/runner_hero.glb',
  cyber: '/assets/models/chars/runner_cyber.glb',
  bot: '/assets/models/chars/runner_bot.glb',
};

const BUILDING_URLS: Record<BuildingAssetKey, string> = {
  b1Large: '/assets/models/city/Building1_Large.glb',
  b1Small: '/assets/models/city/Building1_Small.glb',
  b2Large: '/assets/models/city/Building2_Large.glb',
  b2Small: '/assets/models/city/Building2_Small.glb',
  b3Big: '/assets/models/city/Building3_Big.glb',
  b4: '/assets/models/city/Building4.glb',
  house1: '/assets/models/city/House1.glb',
};

const PROP_URLS: Record<PropAssetKey, string> = {
  streetlight: '/assets/models/props/Streetlight_Double.glb',
  trafficLight: '/assets/models/props/TrafficLight.glb',
  stopSign: '/assets/models/props/Sign_Stop.glb',
  tree1: '/assets/models/props/Tree1.glb',
  tree2: '/assets/models/props/Tree2.glb',
  bush1: '/assets/models/props/Bush1.glb',
  cloud1: '/assets/models/props/Cloud_1.glb',
  cloud2: '/assets/models/props/Cloud_2.glb',
  chest: '/assets/models/props/Chest.glb',
  coin: '/assets/models/props/Coin.glb',
  fence: '/assets/models/props/Fence.glb',
};

export interface LoadedCharacter {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
}

export class AssetLibrary {
  private static instance: AssetLibrary | null = null;
  private gltfLoader = new GLTFLoader();
  private texLoader = new THREE.TextureLoader();

  private chars = new Map<CharacterAssetKey, GLTF>();
  private buildings = new Map<BuildingAssetKey, GLTF>();
  private props = new Map<PropAssetKey, GLTF>();
  private textures = new Map<string, THREE.Texture>();
  private readyListeners: (() => void)[] = [];
  private loaded = false;
  private loadStarted = false;

  public static get(): AssetLibrary {
    if (!AssetLibrary.instance) {
      AssetLibrary.instance = new AssetLibrary();
    }
    return AssetLibrary.instance;
  }

  public isLoaded(): boolean {
    return this.loaded;
  }

  public onReady(cb: () => void): void {
    if (this.loaded) {
      cb();
    } else {
      this.readyListeners.push(cb);
    }
  }

  public preloadAll(): void {
    if (this.loadStarted) return;
    this.loadStarted = true;

    const tasks: Promise<void>[] = [];

    for (const [key, url] of Object.entries(CHARACTER_URLS) as [CharacterAssetKey, string][]) {
      tasks.push(
        this.loadGltf(url)
          .then((g) => {
            this.chars.set(key, g);
          })
          .catch((e) => console.warn('Failed to load char', key, e))
      );
    }

    for (const [key, url] of Object.entries(BUILDING_URLS) as [BuildingAssetKey, string][]) {
      tasks.push(
        this.loadGltf(url)
          .then((g) => {
            this.buildings.set(key, g);
          })
          .catch((e) => console.warn('Failed to load building', key, e))
      );
    }

    for (const [key, url] of Object.entries(PROP_URLS) as [PropAssetKey, string][]) {
      tasks.push(
        this.loadGltf(url)
          .then((g) => {
            this.props.set(key, g);
          })
          .catch((e) => console.warn('Failed to load prop', key, e))
      );
    }

    const texList: [string, string, number, number][] = [
      ['track', '/assets/textures/subway_track.jpg', 1, 14],
      ['sidewalk', '/assets/textures/sidewalk.jpg', 3, 20],
      ['billboard', '/assets/textures/billboard_battleway.jpg', 1, 1],
    ];
    for (const [key, url, rx, ry] of texList) {
      tasks.push(
        this.loadTexture(url, rx, ry)
          .then((t) => {
            this.textures.set(key, t);
          })
          .catch((e) => console.warn('Failed to load texture', key, e))
      );
    }

    void Promise.allSettled(tasks).then(() => {
      this.loaded = true;
      for (const cb of this.readyListeners) cb();
      this.readyListeners = [];
    });
  }

  private loadGltf(url: string): Promise<GLTF> {
    return new Promise((resolve, reject) => {
      this.gltfLoader.load(url, resolve, undefined, reject);
    });
  }

  private loadTexture(url: string, repeatX: number, repeatY: number): Promise<THREE.Texture> {
    return new Promise((resolve, reject) => {
      this.texLoader.load(
        url,
        (tex) => {
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
          tex.repeat.set(repeatX, repeatY);
          tex.anisotropy = 8;
          resolve(tex);
        },
        undefined,
        reject
      );
    });
  }

  public getTexture(key: 'track' | 'sidewalk' | 'billboard'): THREE.Texture | null {
    return this.textures.get(key) ?? null;
  }

  /**
   * Normalizes an Object3D so its height equals `targetHeight` and its base rests on `y = 0`.
   */
  public static normalizeToHeight(obj: THREE.Object3D, targetHeight: number): THREE.Object3D {
    const wrapper = new THREE.Group();
    wrapper.add(obj);
    obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const scale = size.y > 0.0001 ? targetHeight / size.y : 1;
    obj.scale.multiplyScalar(scale);
    obj.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
    return wrapper;
  }

  private static enableShadowsAndMat(obj: THREE.Object3D, castShadow: boolean, receiveShadow: boolean): void {
    obj.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        mesh.castShadow = castShadow;
        mesh.receiveShadow = receiveShadow;
      }
    });
  }

  public cloneCharacter(key: CharacterAssetKey, targetHeight = 2.05): LoadedCharacter | null {
    const gltf = this.chars.get(key);
    if (!gltf) return null;

    const cloned = SkeletonUtils.clone(gltf.scene);
    AssetLibrary.enableShadowsAndMat(cloned, true, false);
    // Clone materials per runner so slot tint / hit flash don't bleed across players
    cloned.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        const mesh = child as THREE.Mesh;
        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map((m) => m.clone());
        } else if (mesh.material) {
          mesh.material = mesh.material.clone();
        }
      }
    });

    const normalized = AssetLibrary.normalizeToHeight(cloned, targetHeight);
    // Face away from the camera down the track (-Z)
    normalized.rotation.y = Math.PI;
    return { scene: normalized, animations: gltf.animations };
  }

  public cloneBuilding(key: BuildingAssetKey, targetHeight: number): THREE.Object3D | null {
    const gltf = this.buildings.get(key);
    if (!gltf) return null;
    const cloned = gltf.scene.clone(true);
    AssetLibrary.enableShadowsAndMat(cloned, true, true);
    return AssetLibrary.normalizeToHeight(cloned, targetHeight);
  }

  public cloneProp(
    key: PropAssetKey,
    targetHeight: number,
    castShadow = true,
    receiveShadow = true
  ): THREE.Object3D | null {
    const gltf = this.props.get(key);
    if (!gltf) return null;
    const cloned = gltf.scene.clone(true);
    AssetLibrary.enableShadowsAndMat(cloned, castShadow, receiveShadow);
    return AssetLibrary.normalizeToHeight(cloned, targetHeight);
  }

  public getBuildingKeys(): BuildingAssetKey[] {
    return Array.from(this.buildings.keys());
  }
}
