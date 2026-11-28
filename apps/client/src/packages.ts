// Quake-family packages: PAK archives (files inside files) and WAD2 / WAD3
// texture collections. Pure parsing; textures.ts and vfs use them.

export interface PakEntry {
  name: string;
  offset: number;
  length: number;
}

const ascii = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) {
    if (b === 0) break;
    s += String.fromCharCode(b);
  }
  return s;
};

/** The directory of a PAK file, or null if it is not one. */
export function parsePak(buf: ArrayBuffer): PakEntry[] | null {
  if (buf.byteLength < 12) return null;
  const view = new DataView(buf);
  if (ascii(new Uint8Array(buf, 0, 4)) !== "PACK") return null;
  const dirOffset = view.getInt32(4, true);
  const dirLength = view.getInt32(8, true);
  if (dirOffset < 12 || dirLength < 0 || dirLength % 64 !== 0 || dirOffset + dirLength > buf.byteLength) return null;
  const out: PakEntry[] = [];
  for (let at = dirOffset; at < dirOffset + dirLength; at += 64) {
    const name = ascii(new Uint8Array(buf, at, 56)).replace(/\\/g, "/");
    const offset = view.getInt32(at + 56, true);
    const length = view.getInt32(at + 60, true);
    if (!name || offset < 0 || length < 0 || offset + length > buf.byteLength) continue;
    out.push({ name, offset, length });
  }
  return out;
}

export interface WadTexture {
  /** As written in maps (case kept; match it case-insensitively). */
  name: string;
  offset: number;
  size: number;
  /** 2: Quake (needs palette.lmp); 3: Half-Life (palette inside). */
  version: 2 | 3;
}

/** The textures in a WAD2 or WAD3 file, or null if it is not one. */
export function parseWad(buf: ArrayBuffer): WadTexture[] | null {
  if (buf.byteLength < 12) return null;
  const magic = ascii(new Uint8Array(buf, 0, 4));
  if (magic !== "WAD2" && magic !== "WAD3") return null;
  const version = magic === "WAD2" ? 2 : 3;
  const view = new DataView(buf);
  const count = view.getInt32(4, true);
  const dir = view.getInt32(8, true);
  if (count < 0 || dir < 12 || dir + count * 32 > buf.byteLength) return null;
  const out: WadTexture[] = [];
  for (let i = 0; i < count; i++) {
    const at = dir + i * 32;
    const offset = view.getInt32(at, true);
    const diskSize = view.getInt32(at + 4, true);
    const type = view.getUint8(at + 12);
    const compression = view.getUint8(at + 13);
    const name = ascii(new Uint8Array(buf, at + 16, 16));
    // 0x44 'D' is a mip texture (0x43 'C' in some Half-Life WADs).
    if ((type !== 0x44 && type !== 0x43) || compression !== 0 || !name) continue;
    if (offset < 0 || offset + diskSize > buf.byteLength) continue;
    out.push({ name, offset, size: diskSize, version });
  }
  return out;
}

export interface Rgba {
  width: number;
  height: number;
  /** Rows top to bottom, 4 bytes a pixel. */
  pixels: Uint8ClampedArray;
}

/**
 * Decodes the full-size image of a mip texture. `palette` (768 bytes) is
 * needed for WAD2; WAD3 textures carry their own. Quake's "{" textures are
 * see-through at index 255, Half-Life's at pure blue.
 */
export function decodeMiptex(buf: ArrayBuffer, tex: WadTexture, palette: Uint8Array | null): Rgba | null {
  const view = new DataView(buf, tex.offset);
  if (tex.size < 40) return null;
  const width = view.getUint32(16, true);
  const height = view.getUint32(20, true);
  const offset0 = view.getUint32(24, true);
  if (width === 0 || height === 0 || width > 4096 || height > 4096 || offset0 + width * height > tex.size) return null;
  const indices = new Uint8Array(buf, tex.offset + offset0, width * height);
  let pal = palette;
  if (tex.version === 3) {
    // After the fourth (1/8 size) mip level: a 2-byte color count, then the palette.
    const offset3 = view.getUint32(36, true);
    const at = tex.offset + offset3 + Math.max(1, (width >> 3) * (height >> 3));
    if (at + 2 + 768 > tex.offset + tex.size + 2 || at + 2 + 768 > buf.byteLength) return null;
    pal = new Uint8Array(buf, at + 2, 768);
  }
  if (!pal || pal.length < 768) return null;
  const seeThrough = tex.name.startsWith("{");
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < indices.length; i++) {
    const c = indices[i]!;
    const r = pal[c * 3]!;
    const g = pal[c * 3 + 1]!;
    const b = pal[c * 3 + 2]!;
    pixels[i * 4] = r;
    pixels[i * 4 + 1] = g;
    pixels[i * 4 + 2] = b;
    const clear = seeThrough && (tex.version === 2 ? c === 255 : r === 0 && g === 0 && b === 255);
    pixels[i * 4 + 3] = clear ? 0 : 255;
  }
  return { width, height, pixels };
}

/** A gray ramp, for Quake WADs when no palette.lmp was found. */
export function grayPalette(): Uint8Array {
  const p = new Uint8Array(768);
  for (let i = 0; i < 256; i++) p[i * 3] = p[i * 3 + 1] = p[i * 3 + 2] = i;
  return p;
}

/**
 * Decodes a Quake 2 .wal texture (largest mip level) with the game palette
 * (from pics/colormap.pcx). Index 255 is see-through, as in Quake 2.
 */
export function decodeWal(buf: ArrayBuffer, palette: Uint8Array): Rgba | null {
  if (buf.byteLength < 100 || palette.length < 768) return null;
  const v = new DataView(buf);
  const width = v.getUint32(32, true);
  const height = v.getUint32(36, true);
  const offset0 = v.getUint32(40, true);
  if (width === 0 || height === 0 || width > 4096 || height > 4096 || offset0 < 100 || offset0 + width * height > buf.byteLength) return null;
  const indices = new Uint8Array(buf, offset0, width * height);
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < indices.length; i++) {
    const c = indices[i]!;
    pixels[i * 4] = palette[c * 3]!;
    pixels[i * 4 + 1] = palette[c * 3 + 1]!;
    pixels[i * 4 + 2] = palette[c * 3 + 2]!;
    pixels[i * 4 + 3] = c === 255 ? 0 : 255;
  }
  return { width, height, pixels };
}

/** The 256-color palette at the end of an 8-bit PCX file (Quake 2's pics/colormap.pcx). */
export function pcxPalette(buf: ArrayBuffer): Uint8Array | null {
  const b = new Uint8Array(buf);
  if (b.length < 128 + 769 || b[0] !== 0x0a || b[3] !== 8) return null;
  if (b[b.length - 769] !== 0x0c) return null;
  return b.slice(b.length - 768);
}

/**
 * Quake 3 shader scripts (scripts/*.shader): for each shader, the image the
 * editor should show: its qer_editorimage, else the first stage's map
 * (skipping $lightmap and $whiteimage). Names are lower case, with a
 * leading "textures/" removed; image paths keep their extension.
 */
export function parseShaders(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const src = text.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const tokens = src.match(/[{}]|"[^"]*"|[^\s{}]+/g) ?? [];
  let i = 0;
  while (i < tokens.length) {
    const name = tokens[i++]!;
    if (name === "{" || name === "}") continue;
    if (tokens[i] !== "{") continue;
    i++;
    let depth = 1;
    let editor: string | undefined;
    let firstMap: string | undefined;
    while (i < tokens.length && depth > 0) {
      const t = tokens[i++]!;
      if (t === "{") depth++;
      else if (t === "}") depth--;
      else {
        const key = t.toLowerCase();
        if (key === "qer_editorimage" && depth === 1) editor ??= tokens[i];
        else if ((key === "map" || key === "clampmap") && depth === 2 && !firstMap && tokens[i] && !tokens[i]!.startsWith("$")) firstMap = tokens[i];
        else if (key === "animmap" && depth === 2 && !firstMap && tokens[i + 1] && !tokens[i + 1]!.startsWith("$")) firstMap = tokens[i + 1];
      }
    }
    const image = (editor ?? firstMap)?.replace(/^"|"$/g, "");
    if (image) out.set(name.replace(/^"|"$/g, "").toLowerCase().replace(/^textures\//, ""), image);
  }
  return out;
}

/** Decodes an 8-bit (paletted) PCX image, as Quake 2 model skins use. Null for other kinds. */
export function decodePcx(buf: ArrayBuffer): Rgba | null {
  const b = new Uint8Array(buf);
  if (b.length < 128 + 769 || b[0] !== 0x0a || b[2] !== 1 || b[3] !== 8 || b[65] !== 1) return null;
  const v = new DataView(buf);
  const width = v.getUint16(8, true) - v.getUint16(4, true) + 1;
  const height = v.getUint16(10, true) - v.getUint16(6, true) + 1;
  const stride = v.getUint16(66, true);
  if (width <= 0 || height <= 0 || width > 4096 || height > 4096 || stride < width) return null;
  const palette = pcxPalette(buf);
  if (!palette) return null;
  const indices = new Uint8Array(stride * height);
  let o = 0;
  let i = 128;
  const end = b.length - 769;
  while (o < indices.length && i < end) {
    const c = b[i++]!;
    if (c >= 0xc0) {
      const run = c & 0x3f;
      const val = b[i++] ?? 0;
      for (let k = 0; k < run && o < indices.length; k++) indices[o++] = val;
    } else indices[o++] = c;
  }
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = indices[y * stride + x]!;
      const p = (y * width + x) * 4;
      pixels[p] = palette[c * 3]!;
      pixels[p + 1] = palette[c * 3 + 1]!;
      pixels[p + 2] = palette[c * 3 + 2]!;
      pixels[p + 3] = 255;
    }
  }
  return { width, height, pixels };
}
