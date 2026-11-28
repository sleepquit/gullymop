import { parsePak } from "./packages";
import { readZipDirectory, readZipEntry, type ZipDirEntry } from "./zip";
/**
 * A tiny in-memory file system built from whatever the user picks or drops:
 * individual files or whole folders. Paths are POSIX-style; lookups are
 * case-insensitive because map tools are not consistent about case.
 */

export interface VFile {
  path: string;
  /** The file, or for an entry of a .pk3/.zip archive, the archive itself (see `zip`). */
  file: File;
  /** Set for archive entries: read them with readVFile. */
  zip?: ZipDirEntry;
}

const opened = new WeakMap<ZipDirEntry, Promise<File>>();

/** The file's contents as a File (inflating archive entries the first time). */
export function readVFile(v: VFile): Promise<File> {
  if (!v.zip) return Promise.resolve(v.file);
  const entry = v.zip;
  let p = opened.get(entry);
  if (!p) {
    p = readZipEntry(v.file, entry).then((blob) => new File([blob], basename(v.path)));
    opened.set(entry, p);
    // A failed read may work next time (or fail the same way, without caching the error).
    p.catch(() => opened.delete(entry));
  }
  return p;
}

export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\/+/, "");
}

export function dirname(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

export function basename(p: string): string {
  return p.slice(p.lastIndexOf("/") + 1);
}

/** Joins `rel` onto `dir`, resolving `.` and `..`. */
export function joinPath(dir: string, rel: string): string {
  const parts = dir === "" ? [] : dir.split("/");
  for (const seg of normalizePath(rel).split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

export class VirtualFs {
  private files = new Map<string, VFile>();

  get size(): number {
    return this.files.size;
  }

  add(entries: VFile[]): void {
    for (const e of entries) {
      const path = normalizePath(e.path);
      this.files.set(path.toLowerCase(), { path, file: e.file, ...(e.zip ? { zip: e.zip } : {}) });
    }
  }

  clear(): void {
    this.files.clear();
  }

  entries(): VFile[] {
    return [...this.files.values()];
  }

  has(path: string): boolean {
    return this.files.has(normalizePath(path).toLowerCase());
  }

  /** Real (original-case) paths matching a pattern, shortest first. */
  find(pattern: RegExp): string[] {
    return [...this.files.values()]
      .map((f) => f.path)
      .filter((p) => pattern.test(p))
      .sort((a, b) => a.length - b.length || a.localeCompare(b));
  }

  async readBuffer(path: string): Promise<ArrayBuffer> {
    const entry = this.files.get(normalizePath(path).toLowerCase());
    if (!entry) throw new Error(`File not found: ${path}`);
    return (await readVFile(entry)).arrayBuffer();
  }

  async readText(path: string): Promise<string> {
    const entry = this.files.get(normalizePath(path).toLowerCase());
    if (!entry) throw new Error(`File not found: ${path}`);
    return (await readVFile(entry)).text();
  }
}

const IGNORED_DIRS = new Set([".git", "node_modules", ".godot", ".import"]);

export function entriesFromFileList(list: FileList | File[]): VFile[] {
  return [...list].map((file) => ({
    path: file.webkitRelativePath || file.name,
    file,
  }));
}

/** Walks dropped files and folders (Chromium, Firefox and Safari support this). */
export async function entriesFromDataTransfer(dt: DataTransfer): Promise<VFile[]> {
  const out: VFile[] = [];

  const readAll = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> =>
    new Promise((resolve, reject) => {
      const all: FileSystemEntry[] = [];
      const next = (): void => {
        reader.readEntries((batch) => {
          if (batch.length === 0) resolve(all);
          else {
            all.push(...batch);
            next();
          }
        }, reject);
      };
      next();
    });

  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      out.push({ path: prefix + entry.name, file });
    } else if (entry.isDirectory && !IGNORED_DIRS.has(entry.name)) {
      const children = await readAll((entry as FileSystemDirectoryEntry).createReader());
      for (const child of children) await walk(child, `${prefix}${entry.name}/`);
    }
  };

  const roots: FileSystemEntry[] = [];
  for (const item of [...dt.items]) {
    const entry = item.kind === "file" ? item.webkitGetAsEntry() : null;
    if (entry) roots.push(entry);
  }
  if (roots.length === 0) return entriesFromFileList(dt.files);
  for (const r of roots) await walk(r, "");
  return out;
}

/**
 * Quake PAK and Quake 3 style PK3 (zip) archives become the files inside them
 * (path "pak0.pak/gfx/palette.lmp"), so their palettes, WADs, models and
 * textures are found like loose files. PK3 entries are read when first used.
 */
export async function expandPaks(entries: VFile[]): Promise<VFile[]> {
  const out: VFile[] = [];
  for (const e of entries) {
    out.push(e);
    if (/\.(pk3|pk4|zip)$/i.test(e.path) && !e.zip) {
      try {
        for (const z of (await readZipDirectory(e.file)) ?? []) out.push({ path: `${e.path}/${z.name}`, file: e.file, zip: z });
      } catch {
        // Not readable: keep just the archive itself.
      }
      continue;
    }
    if (!/\.pak$/i.test(e.path)) continue;
    try {
      const dir = parsePak(await e.file.arrayBuffer());
      for (const p of dir ?? []) {
        const base = p.name.split("/").pop() ?? p.name;
        out.push({ path: `${e.path}/${p.name}`, file: new File([e.file.slice(p.offset, p.offset + p.length)], base) });
      }
    } catch {
      // Not readable: keep just the archive itself.
    }
  }
  return out;
}
