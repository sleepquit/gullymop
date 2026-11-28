import { parseMdl, type ModelRef, type Vec3 } from "@gullymop/mapcore";
import * as THREE from "three";
import { normalizePath, type VirtualFs } from "./vfs";

export interface LoadedModel {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicMaterial;
  bounds: { min: Vec3; max: Vec3 };
}

/**
 * Point entity models from the game folder (loose files or inside PAKs).
 * Quake .mdl only for now; anything else falls back to the entity's box.
 * Loads in the background and calls onLoaded so the scene can be rebuilt.
 */
export class ModelLibrary {
  private cache = new Map<string, LoadedModel | null>();
  private pending = new Set<string>();
  onLoaded: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly vfs: VirtualFs,
    private readonly palette: () => Uint8Array,
  ) {}

  get(ref: ModelRef): LoadedModel | null {
    const key = `${ref.path.toLowerCase()}|${ref.skin}|${ref.frame}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    if (!this.pending.has(key)) {
      this.pending.add(key);
      void this.load(key, ref).then((m) => {
        this.pending.delete(key);
        this.cache.set(key, m);
        // One rebuild for a burst of loads.
        if (m && this.onLoaded) {
          clearTimeout(this.timer);
          this.timer = setTimeout(() => this.onLoaded?.(), 30);
        }
      });
    }
    return null;
  }

  /** Forgets everything (the game folder changed). */
  clear(): void {
    for (const m of this.cache.values()) {
      if (!m) continue;
      m.geometry.dispose();
      m.material.map?.dispose();
      m.material.dispose();
    }
    this.cache.clear();
  }

  private async load(_key: string, ref: ModelRef): Promise<LoadedModel | null> {
    if (!/\.mdl$/i.test(ref.path)) return null;
    const want = normalizePath(ref.path).toLowerCase();
    const path = this.vfs.has(ref.path) ? ref.path : this.vfs.find(new RegExp(`(^|/)${want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"))[0];
    if (!path) return null;
    let buf: ArrayBuffer;
    try {
      buf = await this.vfs.readBuffer(path);
    } catch {
      return null;
    }
    const mdl = parseMdl(buf, ref.skin, ref.frame);
    if (!mdl) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(mdl.positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(mdl.uvs, 2));
    geometry.computeBoundingSphere();
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.FrontSide });
    if (mdl.skin) {
      const pal = this.palette();
      const rgba = new Uint8Array(mdl.skin.length * 4);
      for (let i = 0; i < mdl.skin.length; i++) {
        const c = mdl.skin[i]! * 3;
        rgba[i * 4] = pal[c]!;
        rgba[i * 4 + 1] = pal[c + 1]!;
        rgba[i * 4 + 2] = pal[c + 2]!;
        rgba[i * 4 + 3] = 255;
      }
      const tex = new THREE.DataTexture(rgba, mdl.skinWidth, mdl.skinHeight, THREE.RGBAFormat);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.needsUpdate = true;
      material.map = tex;
    } else {
      material.color.set(0xb0a090);
    }
    return { geometry, material, bounds: mdl.bounds };
  }
}
