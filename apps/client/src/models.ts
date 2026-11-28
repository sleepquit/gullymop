import { parseBsp, parseHlMdl, parseMd2, parseMd3, parseMdl, type ModelRef, type MultiModel, type Vec3 } from "@gullymop/mapcore";
import * as THREE from "three";
import { decodeMiptex, decodePcx, type Rgba } from "./packages";
import { loadImage } from "./textures";
import { normalizePath, type VirtualFs } from "./vfs";

export interface LoadedModel {
  parts: Array<{ geometry: THREE.BufferGeometry; material: THREE.MeshBasicMaterial }>;
  bounds: { min: Vec3; max: Vec3 };
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function rgbaTexture(img: Rgba): THREE.Texture {
  // Rows top first, not flipped: v grows down the image, as the model's coordinates do.
  const tex = new THREE.DataTexture(new Uint8Array(img.pixels.buffer, img.pixels.byteOffset, img.pixels.length), img.width, img.height, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Point entity models from the game folder (loose files or inside PAK/PK3
 * archives): Quake and Half-Life .mdl, Quake 2 .md2 (with its PCX skin), Quake 3 .md3
 * and Quake/Half-Life .bsp
 * (skins through the texture library, so shaders and loose images work).
 * Anything else falls back to the entity's box. Loads in the background and
 * calls onLoaded so the scene can be rebuilt.
 */
export class ModelLibrary {
  private cache = new Map<string, LoadedModel | null>();
  private pending = new Set<string>();
  onLoaded: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly vfs: VirtualFs,
    private readonly palette: () => Uint8Array,
    /** An image for a texture or shader name (without extension), from the texture library. */
    private readonly imageFor: (name: string) => Promise<File | undefined> = async () => undefined,
  ) {}

  get(ref: ModelRef): LoadedModel | null {
    const key = `${ref.path.toLowerCase()}|${ref.skin}|${ref.frame}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    if (!this.pending.has(key)) {
      this.pending.add(key);
      void this.load(ref)
        .catch(() => null)
        .then((m) => {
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
      for (const p of m?.parts ?? []) {
        p.geometry.dispose();
        p.material.map?.dispose();
        p.material.dispose();
      }
    }
    this.cache.clear();
  }

  private find(path: string): string | undefined {
    if (this.vfs.has(path)) return path;
    return this.vfs.find(new RegExp(`(^|/)${escape(normalizePath(path).toLowerCase())}$`, "i"))[0];
  }

  private async load(ref: ModelRef): Promise<LoadedModel | null> {
    const kind = /\.(mdl|md2|md3|bsp)$/i.exec(ref.path)?.[1]?.toLowerCase();
    if (!kind) return null;
    const path = this.find(ref.path);
    if (!path) return null;
    const buf = await this.vfs.readBuffer(path);
    if (kind === "mdl" && new DataView(buf).getUint32(0, true) === 0x54534449 /* IDST: Half-Life */) {
      const hl = parseHlMdl(buf, ref.skin);
      if (!hl) return null;
      const bytes = new Uint8Array(buf);
      const parts = hl.parts.map((p) => {
        const t = hl.textures.find((x) => x.name === p.skin);
        let map: THREE.Texture | null = null;
        if (t && t.width > 0 && t.height > 0 && t.offset + t.width * t.height + 768 <= bytes.length) {
          const pal = bytes.subarray(t.offset + t.width * t.height, t.offset + t.width * t.height + 768);
          const masked = (t.flags & 0x40) !== 0;
          const pixels = new Uint8ClampedArray(t.width * t.height * 4);
          for (let i = 0; i < t.width * t.height; i++) {
            const c = bytes[t.offset + i]!;
            pixels.set([pal[c * 3]!, pal[c * 3 + 1]!, pal[c * 3 + 2]!, masked && c === 255 ? 0 : 255], i * 4);
          }
          map = rgbaTexture({ width: t.width, height: t.height, pixels });
        }
        const part = this.part(p.positions, p.uvs, map, false);
        if (t && (t.flags & 0x40) !== 0) part.material.alphaTest = 0.5;
        return part;
      });
      return { parts, bounds: hl.bounds };
    }
    if (kind === "mdl") {
      const mdl = parseMdl(buf, ref.skin, ref.frame);
      if (!mdl) return null;
      let map: THREE.Texture | null = null;
      if (mdl.skin) {
        const pal = this.palette();
        const pixels = new Uint8ClampedArray(mdl.skin.length * 4);
        for (let i = 0; i < mdl.skin.length; i++) {
          const c = mdl.skin[i]! * 3;
          pixels.set([pal[c]!, pal[c + 1]!, pal[c + 2]!, 255], i * 4);
        }
        map = rgbaTexture({ width: mdl.skinWidth, height: mdl.skinHeight, pixels });
      }
      return { parts: [this.part(mdl.positions, mdl.uvs, map, false)], bounds: mdl.bounds };
    }
    if (kind === "bsp") {
      const bsp = parseBsp(buf);
      if (!bsp) return null;
      const parts = bsp.parts.map((p) => {
        const t = bsp.textures.find((x) => x.name.toLowerCase() === p.skin.toLowerCase());
        const img = t ? decodeMiptex(buf, { name: t.name, offset: t.offset, size: t.size, version: bsp.version === 30 ? 3 : 2 }, bsp.version === 29 ? this.palette() : null) : null;
        return this.part(p.positions, p.uvs, img ? rgbaTexture(img) : null, false);
      });
      return { parts, bounds: bsp.bounds };
    }
    const model: MultiModel | null = kind === "md2" ? parseMd2(buf, ref.skin, ref.frame) : parseMd3(buf, ref.frame);
    if (!model) return null;
    const parts = await Promise.all(
      model.parts.map(async (p) => {
        const { map, flipped } = await this.skin(p.skin, kind === "md2");
        return this.part(p.positions, p.uvs, map, flipped);
      }),
    );
    return { parts, bounds: model.bounds };
  }

  /** A model skin: a PCX next to the model (Quake 2), else whatever the texture library has under that name. */
  private async skin(name: string, pcxFirst: boolean): Promise<{ map: THREE.Texture | null; flipped: boolean }> {
    if (!name) return { map: null, flipped: false };
    if (pcxFirst || /\.pcx$/i.test(name)) {
      const path = this.find(name.replace(/\.[^./]+$/, "") + ".pcx");
      if (path) {
        const img = decodePcx(await this.vfs.readBuffer(path));
        if (img) return { map: rgbaTexture(img), flipped: false };
      }
    }
    const file = await this.imageFor(name.replace(/\.[^./]+$/, ""));
    if (!file) return { map: null, flipped: false };
    try {
      // Library images are uploaded flipped, like brush textures.
      const t = await loadImage(file);
      return { map: t.texture, flipped: true };
    } catch {
      return { map: null, flipped: false };
    }
  }

  private part(positions: Float32Array, uvs: Float32Array, map: THREE.Texture | null, flipped: boolean): LoadedModel["parts"][number] {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    let uv = uvs;
    if (flipped) {
      uv = new Float32Array(uvs);
      for (let i = 1; i < uv.length; i += 2) uv[i] = -uv[i]!;
    }
    geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    geometry.computeBoundingSphere();
    // Both sides: model formats do not agree on winding, and a hole looks worse than a back face.
    const material = new THREE.MeshBasicMaterial({ color: map ? 0xffffff : 0xb0a090, side: THREE.DoubleSide });
    if (map) material.map = map;
    return { geometry, material };
  }
}
