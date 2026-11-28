import * as THREE from "three";
import { TGALoader } from "three/addons/loaders/TGALoader.js";
import type { TextureSize } from "@gullymop/mapcore";
import { normalizePath, readVFile, type VFile } from "./vfs";
import { decodeMiptex, decodeWal, grayPalette, parseShaders, parseWad, pcxPalette, type Rgba, type WadTexture } from "./packages";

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

const IMAGE_EXT = /\.(png|jpe?g|webp|tga|bmp|wal)$/i;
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

/** An 8-bit image as a GPU texture (rows stored bottom-up, as the UV math expects). */
function rgbaTexture(img: Rgba): LoadedTexture {
  const rows = new Uint8Array(img.pixels.length);
  const stride = img.width * 4;
  for (let y = 0; y < img.height; y++) rows.set(img.pixels.subarray((img.height - 1 - y) * stride, (img.height - y) * stride), y * stride);
  const texture = configure(new THREE.DataTexture(rows, img.width, img.height, THREE.RGBAFormat));
  return { texture, width: img.width, height: img.height, placeholder: false };
}

async function rgbaToPng(img: Rgba, name: string): Promise<File | undefined> {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(img.pixels), img.width, img.height), 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  return blob ? new File([blob], `${name.replace(/[^A-Za-z0-9_\-.]/g, "_")}.png`, { type: "image/png" }) : undefined;
}

export async function loadImage(file: File): Promise<LoadedTexture> {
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

/** The parts of a GameConfig.cfg "materials" section the library uses. */
export interface MaterialConfig {
  root: string;
  extensions: string[];
  palette?: string;
  excludes: string[];
  /** Folder of Quake 3 shader scripts ("scripts"). */
  shaderSearchPath?: string;
}

/** A TrenchBroom exclude pattern ("*_norm", "skies/*") as a regular expression. */
function globToRegExp(glob: string): RegExp {
  const body = glob
    .toLowerCase()
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`(^|/)${body}$`);
}

export class TextureLibrary {
  private material: MaterialConfig | undefined;
  private index = new Map<string, VFile>();
  private cache = new Map<string, LoadedTexture>();
  /** Which room upload (by hash) each cached texture came from; "" for local files and placeholders. */
  private source = new Map<string, string>();
  private remote = new Map<string, RemoteTexture>();
  private fetchRemote: ((hash: string) => Promise<Blob>) | undefined;
  /** When false, every texture is shown as a placeholder. */
  useRealTextures = true;

  /** Image files available, for display. */
  imageCount = 0;
  /** Texture names offered by the local folder, for the texture browser. */
  private names: string[] = [];

  /** Textures inside WAD files, by lowercase name. */
  /** Textures inside WAD files, by lowercase name: every WAD that has one, in file order. */
  private wadIndex = new Map<string, Array<{ buf: ArrayBuffer; tex: WadTexture; wad: string }>>();
  /** WAD file names (lower case) the map lists in its worldspawn, when the game says to use them; null: all. */
  private wadFilter: Set<string> | null = null;

  /**
   * Limits WAD textures to the WADs a map names (TrenchBroom's
   * materials.attribute, usually the worldspawn "wad" key: paths separated
   * by ";"). Matched by file name. Null or an empty list reads every WAD.
   * Returns whether anything changed.
   */
  setWadList(paths: string[] | null): boolean {
    const next = paths?.length ? new Set(paths.map((p) => normalizePath(p.trim()).split("/").pop()!.toLowerCase()).filter(Boolean)) : null;
    const same = (next === null && this.wadFilter === null) || (next !== null && this.wadFilter !== null && next.size === this.wadFilter.size && [...next].every((w) => this.wadFilter!.has(w)));
    if (same) return false;
    this.wadFilter = next;
    // WAD textures already made may come from a WAD that is now left out.
    for (const name of [...this.cache.keys()]) {
      if (this.wadIndex.has(name.toLowerCase())) {
        this.cache.get(name)?.texture.dispose();
        this.cache.delete(name);
      }
    }
    return true;
  }

  private wadHit(name: string): { buf: ArrayBuffer; tex: WadTexture } | undefined {
    const list = this.wadIndex.get(name.toLowerCase());
    if (!list) return undefined;
    // A listed WAD wins; with a list, a texture only in other WADs still shows rather than going missing.
    return (this.wadFilter && list.find((h) => this.wadFilter!.has(h.wad))) || list[0];
  }
  private palette: Uint8Array | null = null;
  /** Quake 2's palette, for .wal textures. */
  private q2Palette: Uint8Array | null = null;

  /** The game palette (gfx/palette.lmp), or a gray ramp when the folder has none. */
  quakePalette(): Uint8Array {
    return this.palette ?? grayPalette();
  }

  /**
   * Indexes the textures of every WAD among the files (Quake WAD2 and
   * Half-Life WAD3). Loose image files with the same name win.
   */
  async indexWads(entries: VFile[]): Promise<{ wads: number; textures: number; needsPalette: boolean }> {
    this.wadIndex.clear();
    this.palette = null;
    this.q2Palette = null;
    const pal = entries.find((e) => /(^|\/)gfx\/palette\.lmp$/i.test(normalizePath(e.path)));
    if (pal) {
      const bytes = new Uint8Array(await (await readVFile(pal)).arrayBuffer());
      if (bytes.length >= 768) this.palette = bytes.slice(0, 768);
    }
    const colormap = entries.find((e) => /(^|\/)pics\/colormap\.pcx$/i.test(normalizePath(e.path)));
    if (colormap) {
      try {
        this.q2Palette = pcxPalette(await (await readVFile(colormap)).arrayBuffer());
      } catch {
        this.q2Palette = null;
      }
    }
    // A palette named by the game configuration wins over both.
    const configured = this.material?.palette ? normalizePath(this.material.palette).toLowerCase() : "";
    const palEntry = configured ? entries.find((e) => normalizePath(e.path).toLowerCase().endsWith(configured)) : undefined;
    if (palEntry) {
      try {
        const buf = await (await readVFile(palEntry)).arrayBuffer();
        const pal = /\.pcx$/i.test(palEntry.path) ? pcxPalette(buf) : buf.byteLength >= 768 ? new Uint8Array(buf).slice(0, 768) : null;
        if (pal) this.palette = this.q2Palette = pal;
      } catch {
        // keep what was found above
      }
    }
    let wads = 0;
    let needsPalette = false;
    const names = new Set(this.names);
    for (const e of entries.filter((x) => /\.wad$/i.test(x.path))) {
      let buf: ArrayBuffer;
      try {
        buf = await (await readVFile(e)).arrayBuffer();
      } catch {
        continue;
      }
      const list = parseWad(buf);
      if (!list) continue;
      wads++;
      for (const tex of list) {
        const key = tex.name.toLowerCase();
        const wad = normalizePath(e.path).split("/").pop()!.toLowerCase();
        const list = this.wadIndex.get(key);
        if (list) list.push({ buf, tex, wad });
        else this.wadIndex.set(key, [{ buf, tex, wad }]);
        names.add(key);
        if (tex.version === 2 && !this.palette) needsPalette = true;
      }
    }
    this.names = [...names].sort();
    this.imageCount += this.wadIndex.size;
    return { wads, textures: this.wadIndex.size, needsPalette };
  }

  private wadTexture(name: string): LoadedTexture | undefined {
    const hit = this.wadHit(name);
    if (!hit) return undefined;
    const img = decodeMiptex(hit.buf, hit.tex, hit.tex.version === 2 ? (this.palette ?? grayPalette()) : null);
    return img ? rgbaTexture(img) : undefined;
  }


  /**
   * Applies a game configuration's "materials" section: which file types are
   * textures, where the palette is, which names to leave out of the browser,
   * and the folder that texture names start below. Call before setFiles.
   */
  setMaterialConfig(m: MaterialConfig | undefined): void {
    this.material = m;
  }

  /** Whether a palette for .wal textures was found (pics/colormap.pcx or the configured one). */
  hasQuake2Palette(): boolean {
    return this.q2Palette !== null;
  }

  setFiles(entries: VFile[]): void {
    this.disposeAll();
    this.index.clear();
    // A configured list of extensions narrows what counts as a texture (".wal" for Quake 2, say).
    const wanted = (this.material?.extensions ?? []).map((e) => e.replace(/^\./, "").toLowerCase()).filter((e) => IMAGE_EXT.test(`.${e}`));
    const isTexture = (path: string): boolean => IMAGE_EXT.test(path) && (wanted.length === 0 || wanted.includes(path.split(".").pop()!.toLowerCase()));
    const excludes = (this.material?.excludes ?? []).map(globToRegExp);
    const root = (this.material?.root || "textures").toLowerCase().replace(/^\/+|\/+$/g, "");
    const images = entries
      .filter((e) => isTexture(e.path))
      .sort((a, b) => a.path.length - b.path.length);
    this.imageCount = images.length;
    const names = new Set<string>();
    for (const entry of images) {
      const { path } = entry;
      const segments = normalizePath(path).replace(IMAGE_EXT, "").toLowerCase().split("/");
      for (let k = 0; k < segments.length; k++) {
        const key = segments.slice(k).join("/");
        if (!this.index.has(key)) this.index.set(key, entry);
      }
      // Name it the way a map would: the path below the textures folder, else just the file name.
      const joined = segments.join("/");
      const at = joined.lastIndexOf(`${root}/`);
      const name = at >= 0 && (at === 0 || joined[at - 1] === "/") ? joined.slice(at + root.length + 1) : segments[segments.length - 1]!;
      if (name && !excludes.some((re) => re.test(name))) names.add(name);
    }
    this.names = [...names].sort();
  }

  /**
   * Your own images, as files ready to upload under the name a map uses
   * (the path below the textures folder). Formats the server does not take
   * (BMP, WAL) come back as PNG.
   */
  async localUploads(onlyNames?: Set<string>): Promise<Array<{ file: File; name: string }>> {
    const out: Array<{ file: File; name: string }> = [];
    for (const name of this.names) {
      if (onlyNames && !onlyNames.has(name)) continue;
      const file = await this.uploadableFileFor(name);
      if (file) out.push({ file, name });
    }
    return out;
  }

  /** Names of the images in the local folder. */
  localNames(): string[] {
    return this.names;
  }

  /** Names of the room's uploaded textures. */
  remoteNames(): string[] {
    return [...this.remote.keys()];
  }

  /** Draws a loaded texture into a canvas (for browser thumbnails). Returns false if it is not loaded yet. */
  drawThumbnail(name: string, canvas: HTMLCanvasElement): boolean {
    const t = this.cache.get(name);
    if (!t) return false;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    const img = t.texture.image as
      | (CanvasImageSource & { width: number; height: number })
      | { data: Uint8Array | Uint8ClampedArray; width: number; height: number }
      | undefined;
    if (!img) return false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if ("data" in img && img.data) {
      const tmp = document.createElement("canvas");
      tmp.width = img.width;
      tmp.height = img.height;
      const pixels = new Uint8ClampedArray(img.width * img.height * 4);
      pixels.set(img.data.subarray(0, pixels.length));
      const data = new ImageData(pixels, img.width, img.height);
      tmp.getContext("2d")!.putImageData(data, 0, 0);
      ctx.save();
      // Data textures are stored bottom-up.
      ctx.translate(0, canvas.height);
      ctx.scale(1, -1);
      ctx.drawImage(tmp, 0, 0, canvas.width, canvas.height);
      ctx.restore();
    } else {
      ctx.drawImage(img as CanvasImageSource, 0, 0, canvas.width, canvas.height);
    }
    return true;
  }

  /** Pixel size of a texture, if loaded. */
  loadedSize(name: string): { width: number; height: number; placeholder: boolean } | undefined {
    const t = this.cache.get(name);
    return t ? { width: t.width, height: t.height, placeholder: t.placeholder } : undefined;
  }

  private lookup(name: string): VFile | undefined {
    const key = normalizeName(name);
    const direct = this.index.get(key) ?? this.index.get(key.replace(/^textures\//, ""));
    if (direct) return direct;
    // A Quake 3 shader: show the image its script names.
    const image = this.shaders.get(key.replace(/^textures\//, ""));
    return image ? this.index.get(normalizeName(image).replace(IMAGE_EXT, "")) : undefined;
  }

  /** Shader name -> image path, from Quake 3 shader scripts. */
  private shaders = new Map<string, string>();

  /**
   * Reads Quake 3 shader scripts (*.shader in the shader folder, "scripts"
   * unless the game configuration says otherwise) so shader names that are
   * not image files still show a picture. Returns how many were found.
   */
  async indexShaders(entries: VFile[]): Promise<number> {
    this.shaders.clear();
    const folder = (this.material?.shaderSearchPath || "scripts").toLowerCase().replace(/^\/+|\/+$/g, "");
    const scripts = entries.filter((e) => {
      const p = normalizePath(e.path).toLowerCase();
      return p.endsWith(".shader") && (p.startsWith(`${folder}/`) || p.includes(`/${folder}/`));
    });
    for (const e of scripts) {
      try {
        for (const [name, image] of parseShaders(await (await readVFile(e)).text())) if (!this.shaders.has(name)) this.shaders.set(name, image);
      } catch {
        // skip unreadable scripts
      }
    }
    const names = new Set(this.names);
    for (const [name] of this.shaders) if (this.lookup(name)) names.add(name);
    this.names = [...names].sort();
    return this.shaders.size;
  }

  /** The image for a texture as a file: the room's upload first, else your own (WADs as PNG). */
  async fileForBundle(name: string): Promise<File | undefined> {
    const remote = this.remoteFor(name);
    if (remote && this.fetchRemote) {
      try {
        return new File([await this.fetchRemote(remote.hash)], `${name.split("/").pop()}.${remote.ext}`);
      } catch {
        // fall back to your own copy
      }
    }
    return this.uploadableFileFor(name);
  }

  /** Your own image for a texture, as a file; WAD and .wal textures come back as PNG (so they can be uploaded). */
  async uploadableFileFor(name: string): Promise<File | undefined> {
    const entry = this.lookup(name);
    if (entry) {
      const file = await readVFile(entry);
      if (/\.bmp$/i.test(entry.path)) {
        try {
          const bmp = await createImageBitmap(file);
          const canvas = document.createElement("canvas");
          canvas.width = bmp.width;
          canvas.height = bmp.height;
          canvas.getContext("2d")!.drawImage(bmp, 0, 0);
          const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
          return blob ? new File([blob], `${name.replace(/[^A-Za-z0-9_\-.]/g, "_")}.png`, { type: "image/png" }) : undefined;
        } catch {
          return undefined;
        }
      }
      if (!/\.wal$/i.test(entry.path)) return file;
      const img = decodeWal(await file.arrayBuffer(), this.q2Palette ?? grayPalette());
      return img ? rgbaToPng(img, name) : undefined;
    }
    const hit = this.wadHit(name);
    if (!hit) return undefined;
    const img = decodeMiptex(hit.buf, hit.tex, hit.tex.version === 2 ? (this.palette ?? grayPalette()) : null);
    return img ? rgbaToPng(img, name) : undefined;
  }

  /** Reads one of your own images into a texture (.wal with the Quake 2 palette). */
  private async loadEntry(entry: VFile): Promise<LoadedTexture> {
    const file = await readVFile(entry);
    if (/\.wal$/i.test(entry.path)) {
      const img = decodeWal(await file.arrayBuffer(), this.q2Palette ?? grayPalette());
      if (!img) throw new Error("Not a .wal texture");
      return rgbaTexture(img);
    }
    return loadImage(file);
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
        const fromWad = !file && this.useRealTextures ? this.wadTexture(name) : undefined;
        if (fromWad) {
          this.cache.set(name, fromWad);
          this.source.set(name, remote ? wanted : "");
          found++;
          return;
        }
        if (file) {
          try {
            this.cache.set(name, await this.loadEntry(file));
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
