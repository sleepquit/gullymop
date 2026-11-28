import * as THREE from "three";
import { TGALoader } from "three/addons/loaders/TGALoader.js";
import type { TextureSize } from "@gullymop/mapcore";
import { normalizePath, type VFile } from "./vfs";

/**
 * Resolves texture names from a map to GPU textures.
 *
 * A face stores only a name such as `base/wall01`. We find a matching image
 * anywhere in the loaded files by matching path suffixes, so it does not
 * matter whether the user picked a game folder, a `textures` folder or a
 * project root. Anything we cannot find (or everything, in placeholder
 * mode) gets a flat color with its name written on it.
 */

export interface LoadedTexture {
  texture: THREE.Texture;
  width: number;
  height: number;
  placeholder: boolean;
}

const IMAGE_EXT = /\.(png|jpe?g|webp|tga)$/i;
/** Size assumed for placeholders, so Valve UV math has something to work with. */
const PLACEHOLDER_SIZE = 64;

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function configure(tex: THREE.Texture): THREE.Texture {
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export function makePlaceholder(name: string): LoadedTexture {
  const px = 128;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = px;
  const ctx = canvas.getContext("2d")!;
  const hue = hash(name) % 360;
  ctx.fillStyle = `hsl(${hue} 42% 36%)`;
  ctx.fillRect(0, 0, px, px);
  ctx.strokeStyle = `hsl(${hue} 42% 62%)`;
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, px - 4, px - 4);

  // Name, broken into short lines.
  const lines: string[] = [];
  for (const part of name.split("/")) {
    for (let i = 0; i < part.length; i += 11) lines.push(part.slice(i, i + 11));
  }
  const shown = lines.slice(-5);
  ctx.fillStyle = "#fff";
  ctx.font = "bold 15px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lineHeight = 19;
  const top = px / 2 - ((shown.length - 1) * lineHeight) / 2;
  shown.forEach((line, i) => ctx.fillText(line, px / 2, top + i * lineHeight));

  const texture = configure(new THREE.CanvasTexture(canvas));
  texture.magFilter = THREE.LinearFilter;
  return { texture, width: PLACEHOLDER_SIZE, height: PLACEHOLDER_SIZE, placeholder: true };
}

async function loadImage(file: File): Promise<LoadedTexture> {
  if (/\.tga$/i.test(file.name)) {
    const tex = new TGALoader().parse(await file.arrayBuffer());
    const image = tex.image as { width: number; height: number };
    return { texture: configure(tex), width: image.width, height: image.height, placeholder: false };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const tex = configure(new THREE.Texture(img));
    return { texture: tex, width: img.naturalWidth, height: img.naturalHeight, placeholder: false };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** An image uploaded to the room. */
export interface RemoteTexture {
  hash: string;
  ext: string;
}

const normalizeName = (name: string): string => name.replace(/\\/g, "/").toLowerCase();

export class TextureLibrary {
  private index = new Map<string, File>();
  private cache = new Map<string, LoadedTexture>();
  /** Which room upload (by hash) each cached texture came from; "" for local files and placeholders. */
  private source = new Map<string, string>();
  private remote = new Map<string, RemoteTexture>();
  private fetchRemote: ((hash: string) => Promise<Blob>) | undefined;
  /** When false, every texture is shown as a placeholder. */
  useRealTextures = true;

  /** Image files available, for display. */
  imageCount = 0;

  setFiles(entries: VFile[]): void {
    this.disposeAll();
    this.index.clear();
    const images = entries
      .filter((e) => IMAGE_EXT.test(e.path))
      .sort((a, b) => a.path.length - b.path.length);
    this.imageCount = images.length;
    for (const { path, file } of images) {
      const segments = normalizePath(path).replace(IMAGE_EXT, "").toLowerCase().split("/");
      for (let k = 0; k < segments.length; k++) {
        const key = segments.slice(k).join("/");
        if (!this.index.has(key)) this.index.set(key, file);
      }
    }
  }

  private lookup(name: string): File | undefined {
    const key = normalizeName(name);
    return this.index.get(key) ?? this.index.get(key.replace(/^textures\//, ""));
  }

  /** A file from the user's own folder that matches this texture name, if any. */
  localFileFor(name: string): File | undefined {
    return this.lookup(name);
  }

  /**
   * Sets the room's uploaded textures. They take priority over the user's own
   * files, so a replacement uploaded by anyone shows up for everyone. Returns
   * the names whose image changed, so the caller can rebuild the view.
   */
  setRemote(entries: Map<string, RemoteTexture>, fetchBlob: (hash: string) => Promise<Blob>): void {
    this.remote = new Map([...entries].map(([name, e]) => [normalizeName(name), e]));
    this.fetchRemote = fetchBlob;
  }

  clearRemote(): void {
    this.remote.clear();
    this.fetchRemote = undefined;
  }

  private remoteFor(name: string): RemoteTexture | undefined {
    const key = normalizeName(name);
    return this.remote.get(key) ?? this.remote.get(key.replace(/^textures\//, ""));
  }

  hasRemote(name: string): boolean {
    return this.remoteFor(name) !== undefined;
  }

  /** Uploaded textures available, for display. */
  get remoteCount(): number {
    return this.remote.size;
  }

  /** Loads (or generates) every named texture. Call before building a scene. */
  async load(names: string[]): Promise<{ found: number; missing: string[] }> {
    let found = 0;
    const missing: string[] = [];
    await Promise.all(
      names.map(async (name) => {
        const remote = this.useRealTextures ? this.remoteFor(name) : undefined;
        const wanted = remote?.hash ?? "";
        const cached = this.cache.get(name);
        if (cached && this.source.get(name) === wanted) return;
        if (cached) {
          cached.texture.dispose();
          this.cache.delete(name);
        }

        if (remote && this.fetchRemote) {
          try {
            const blob = await this.fetchRemote(remote.hash);
            this.cache.set(name, await loadImage(new File([blob], `${name}.${remote.ext}`)));
            this.source.set(name, wanted);
            found++;
            return;
          } catch {
            // fall through to a local file or a placeholder
          }
        }
        const file = this.useRealTextures ? this.lookup(name) : undefined;
        if (file) {
          try {
            this.cache.set(name, await loadImage(file));
            this.source.set(name, remote ? wanted : "");
            found++;
            return;
          } catch {
            // fall through to placeholder
          }
        }
        if (this.useRealTextures) missing.push(name);
        this.cache.set(name, makePlaceholder(name));
        this.source.set(name, remote ? wanted : "");
      }),
    );
    return { found, missing };
  }

  get(name: string): LoadedTexture {
    let t = this.cache.get(name);
    if (!t) {
      t = makePlaceholder(name);
      this.cache.set(name, t);
    }
    return t;
  }

  sizeOf = (name: string): TextureSize => {
    const t = this.get(name);
    return { width: t.width, height: t.height };
  };

  /** Drops cached textures (keeps the file index). */
  reset(): void {
    this.disposeAll();
  }

  private disposeAll(): void {
    for (const t of this.cache.values()) t.texture.dispose();
    this.cache.clear();
    this.source.clear();
  }
}
