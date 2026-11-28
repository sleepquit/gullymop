import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Content-addressed file store for uploaded textures. A file is named by the
 * SHA-256 of its bytes, so the same image uploaded twice (by anyone, to any
 * room) is stored once. Files are deleted when no room refers to them.
 */

export type ImageExt = "png" | "jpg" | "webp" | "tga";

export const CONTENT_TYPES: Record<ImageExt, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  tga: "application/octet-stream",
};

const HASH = /^[0-9a-f]{64}$/;
const isExt = (ext: string): ext is ImageExt => Object.prototype.hasOwnProperty.call(CONTENT_TYPES, ext);
export const isHash = (s: string): boolean => HASH.test(s);

/** Works out the image type from the file's own bytes (never from its name, except TGA which has no signature). */
export function sniffImage(buf: Buffer, tgaHint: boolean): ImageExt | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (tgaHint && buf.length >= 18) {
    const colorMapType = buf[1]!;
    const imageType = buf[2]!;
    const width = buf.readUInt16LE(12);
    const height = buf.readUInt16LE(14);
    const depth = buf[16]!;
    if (
      colorMapType <= 1 &&
      [1, 2, 3, 9, 10, 11].includes(imageType) &&
      width > 0 &&
      height > 0 &&
      [8, 15, 16, 24, 32].includes(depth)
    ) {
      return "tga";
    }
  }
  return null;
}

/**
 * Width and height from an image's header, without decoding it. Null when the
 * header is missing or malformed (the upload is then refused).
 */
export function imageSize(buf: Buffer, ext: ImageExt): { width: number; height: number } | null {
  try {
    if (ext === "png") {
      if (buf.length < 24 || buf.toString("ascii", 12, 16) !== "IHDR") return null;
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (ext === "tga") return { width: buf.readUInt16LE(12), height: buf.readUInt16LE(14) };
    if (ext === "webp") {
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8 " && buf.length >= 30) return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (chunk === "VP8L" && buf.length >= 25) {
        const b = buf.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
      if (chunk === "VP8X" && buf.length >= 30) return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
      return null;
    }
    // JPEG: walk the segments to the frame header.
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) return null;
      const marker = buf[i + 1]!;
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        i += 2;
        continue;
      }
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      }
      if (len < 2) return null;
      i += 2 + len;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Removes metadata (text, EXIF with its GPS position, XMP, ICC profiles,
 * comments, timestamps) from an image without decoding it: PNG chunks, JPEG
 * segments and WebP chunks that carry no pixels are dropped. Returns the
 * input unchanged if it does not parse.
 */
export function stripMetadata(buf: Buffer, ext: ImageExt): Buffer {
  try {
    if (ext === "png") {
      const keep = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "sRGB", "cHRM", "sBIT", "pHYs", "acTL", "fcTL", "fdAT"]);
      const out: Buffer[] = [buf.subarray(0, 8)];
      let i = 8;
      while (i + 12 <= buf.length) {
        const len = buf.readUInt32BE(i);
        const type = buf.toString("ascii", i + 4, i + 8);
        const end = i + 12 + len;
        if (end > buf.length) return buf;
        if (keep.has(type)) out.push(buf.subarray(i, end));
        i = end;
        if (type === "IEND") break;
      }
      return Buffer.concat(out);
    }
    if (ext === "jpg") {
      const out: Buffer[] = [buf.subarray(0, 2)];
      let i = 2;
      while (i + 4 <= buf.length) {
        if (buf[i] !== 0xff) return buf;
        const marker = buf[i + 1]!;
        if (marker === 0xda) {
          out.push(buf.subarray(i)); // start of scan: the rest is image data
          return Buffer.concat(out);
        }
        const len = buf.readUInt16BE(i + 2);
        const end = i + 2 + len;
        if (end > buf.length) return buf;
        // Keep JFIF (APP0) and Adobe (APP14, for color transforms); drop other APPn and comments.
        const drop = (marker >= 0xe1 && marker <= 0xef && marker !== 0xee) || marker === 0xfe;
        if (!drop) out.push(buf.subarray(i, end));
        i = end;
      }
      return buf;
    }
    if (ext === "webp") {
      const out: Buffer[] = [];
      let i = 12;
      while (i + 8 <= buf.length) {
        const type = buf.toString("ascii", i, i + 4);
        const len = buf.readUInt32LE(i + 4);
        const end = i + 8 + len + (len % 2);
        if (end > buf.length + 1) return buf;
        if (type !== "EXIF" && type !== "XMP " && type !== "ICCP") {
          const chunk = Buffer.from(buf.subarray(i, Math.min(end, buf.length)));
          // VP8X flags say which optional chunks exist: clear ICC, EXIF and XMP.
          if (type === "VP8X" && chunk.length > 8) chunk[8] = chunk[8]! & ~(0x20 | 0x08 | 0x04);
          out.push(chunk);
        }
        i = end;
      }
      const body = Buffer.concat(out);
      const head = Buffer.from(buf.subarray(0, 12));
      head.writeUInt32LE(body.length + 4, 4);
      return Buffer.concat([head, body]);
    }
  } catch {
    return buf;
  }
  return buf;
}

/** Texture names as used on brush faces: letters, digits, `_ - . /`, no `..`. */
export function validTextureName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 128 &&
    // Quake and Half-Life names start with * (liquids), + (animations), { (see-through).
    /^[A-Za-z0-9_\-./*+{}#~!$]+$/.test(name) &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.startsWith("/") &&
    !name.endsWith("/") &&
    !name.startsWith(".")
  );
}

export class BlobStore {
  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
  }

  private file(hash: string, ext: string): string {
    return join(this.dir, `${hash}.${ext}`);
  }

  /** Stores the bytes (a no-op if already present) and returns their hash. */
  put(buf: Buffer, ext: ImageExt): string {
    const hash = createHash("sha256").update(buf).digest("hex");
    const path = this.file(hash, ext);
    if (!existsSync(path)) {
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, buf);
      renameSync(tmp, path);
    }
    return hash;
  }

  /** The extension comes from the shared document, so it is never trusted as a path. */
  has(hash: string, ext: string): boolean {
    return isHash(hash) && isExt(ext) && existsSync(this.file(hash, ext));
  }

  /** The stored file's size in bytes, or null if there is no such file. */
  size(hash: string, ext: string): number | null {
    return this.has(hash, ext) ? statSync(this.file(hash, ext)).size : null;
  }

  read(hash: string, ext: string): Buffer | null {
    return this.has(hash, ext) ? readFileSync(this.file(hash, ext)) : null;
  }

  /** Deletes files whose hash is not in `referenced`, unless they are younger than `minAgeMs`. */
  collect(referenced: Set<string>, minAgeMs = 3_600_000, now = Date.now()): number {
    let removed = 0;
    for (const name of readdirSync(this.dir)) {
      const hash = name.split(".")[0] ?? "";
      const path = join(this.dir, name);
      if (name.endsWith(".tmp")) {
        if (now - statSync(path).mtimeMs > minAgeMs) rmSync(path, { force: true });
        continue;
      }
      if (!isHash(hash) || referenced.has(hash)) continue;
      if (now - statSync(path).mtimeMs < minAgeMs) continue;
      rmSync(path, { force: true });
      removed++;
    }
    return removed;
  }
}
