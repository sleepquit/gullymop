import type { MapFormat, Vec3 } from "./types";

/**
 * Reader for TrenchBroom `GameConfig.cfg` files.
 *
 * The file is JSON with comments (`//` and `/* *\/`) and, in practice,
 * sometimes trailing commas. We strip those, parse, and normalize the parts
 * the editor needs. Everything is also kept in `raw` so nothing is lost.
 * Compilation and game-launch settings are ignored on purpose.
 */

export class GameConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GameConfigError";
  }
}

export interface FileFormatEntry {
  /** As written in the config, e.g. "Standard", "Valve", "Quake2 (Valve)". */
  format: string;
  initialMap?: string;
}

export interface FlagDef {
  name: string;
  description?: string;
}

export interface GameConfig {
  version: number;
  name: string;
  icon?: string;
  fileFormats: FileFormatEntry[];
  fileSystem: {
    searchPath: string;
    packageFormat?: { extensions: string[]; format: string };
  };
  materials: {
    /** Directory (or package folder) that holds textures, e.g. "textures". */
    root: string;
    /** File extensions, as written (e.g. ".D", ".png"). */
    extensions: string[];
    palette?: string;
    /** Worldspawn key listing texture packages, e.g. "wad". */
    attribute?: string;
    shaderSearchPath?: string;
    excludes: string[];
  };
  entities: {
    /** FGD / DEF / ENT files, relative to the config's folder. */
    definitions: string[];
    defaultColor?: string;
    modelFormats: string[];
  };
  faceAttributes: {
    surfaceFlags: FlagDef[];
    contentFlags: FlagDef[];
  };
  softMapBounds?: { min: Vec3; max: Vec3 };
  /** Smart tags (brush, brushface), kept unprocessed. */
  tags: unknown;
  /** The parsed file exactly as written. */
  raw: Record<string, unknown>;
}

/** Removes comments and trailing commas without touching string contents. */
export function stripJsonExtras(text: string): string {
  // Pass 1: comments.
  let out = "";
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      out += " ";
    } else {
      out += c;
      i++;
    }
  }

  // Pass 2: trailing commas.
  let result = "";
  for (let i = 0; i < out.length; ) {
    const c = out[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === "\\" ? 2 : 1;
      result += out.slice(i, j + 1);
      i = j + 1;
    } else if (c === ",") {
      let k = i + 1;
      while (k < out.length && /\s/.test(out[k]!)) k++;
      if (out[k] === "}" || out[k] === "]") i++;
      else {
        result += c;
        i++;
      }
    } else {
      result += c;
      i++;
    }
  }
  return result;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const asString = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

const asStringArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

function flags(v: unknown): FlagDef[] {
  if (!Array.isArray(v)) return [];
  const out: FlagDef[] = [];
  for (const item of v) {
    if (!isRecord(item) || typeof item["name"] !== "string") continue;
    const flag: FlagDef = { name: item["name"] };
    const description = asString(item["description"]);
    if (description !== undefined) flag.description = description;
    out.push(flag);
  }
  return out;
}

function softBounds(v: unknown): { min: Vec3; max: Vec3 } | undefined {
  if (typeof v !== "string") return undefined;
  const n = v.trim().split(/\s+/).map(Number);
  if (n.length !== 6 || n.some((x) => !Number.isFinite(x))) return undefined;
  return { min: [n[0]!, n[1]!, n[2]!], max: [n[3]!, n[4]!, n[5]!] };
}

export function parseGameConfig(text: string): GameConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(stripJsonExtras(text));
  } catch (e) {
    throw new GameConfigError(
      `GameConfig is not valid JSON (comments and trailing commas are allowed): ${(e as Error).message}`,
    );
  }
  if (!isRecord(raw)) throw new GameConfigError("GameConfig must be an object at the top level");

  const fileFormats: FileFormatEntry[] = [];
  if (Array.isArray(raw["fileformats"])) {
    for (const f of raw["fileformats"]) {
      if (!isRecord(f) || typeof f["format"] !== "string") continue;
      const entry: FileFormatEntry = { format: f["format"] };
      const initial = asString(f["initialmap"]);
      if (initial !== undefined) entry.initialMap = initial;
      fileFormats.push(entry);
    }
  }

  const fs = isRecord(raw["filesystem"]) ? raw["filesystem"] : {};
  const fileSystem: GameConfig["fileSystem"] = { searchPath: asString(fs["searchpath"]) ?? "" };
  if (isRecord(fs["packageformat"])) {
    const pf = fs["packageformat"];
    const ext = pf["extension"] ?? pf["extensions"];
    const format = asString(pf["format"]);
    if (format !== undefined) {
      fileSystem.packageFormat = {
        extensions: typeof ext === "string" ? [ext] : asStringArray(ext),
        format,
      };
    }
  }

  // Version 8+ calls this "materials"; older configs call it "textures".
  const mat = isRecord(raw["materials"]) ? raw["materials"] : undefined;
  const tex = isRecord(raw["textures"]) ? raw["textures"] : undefined;
  const materials: GameConfig["materials"] = { root: "", extensions: [], excludes: [] };
  if (mat) {
    materials.root = asString(mat["root"]) ?? "";
    materials.extensions = asStringArray(mat["extensions"]);
    materials.excludes = asStringArray(mat["excludes"]);
    const palette = asString(mat["palette"]);
    if (palette !== undefined) materials.palette = palette;
    const attribute = asString(mat["attribute"]);
    if (attribute !== undefined) materials.attribute = attribute;
    const shader = asString(mat["shaderSearchPath"]);
    if (shader !== undefined) materials.shaderSearchPath = shader;
  } else if (tex) {
    const pkg = isRecord(tex["package"]) ? tex["package"] : {};
    const fmt = isRecord(tex["format"]) ? tex["format"] : {};
    materials.root = asString(pkg["root"]) ?? "";
    const ext = fmt["extension"];
    materials.extensions = typeof ext === "string" ? [ext] : asStringArray(fmt["extensions"]);
    materials.excludes = asStringArray(tex["excludes"]);
    const palette = asString(tex["palette"]);
    if (palette !== undefined) materials.palette = palette;
    const attribute = asString(tex["attribute"]);
    if (attribute !== undefined) materials.attribute = attribute;
  }

  const ent = isRecord(raw["entities"]) ? raw["entities"] : {};
  const entities: GameConfig["entities"] = {
    definitions: asStringArray(ent["definitions"]),
    modelFormats: asStringArray(ent["modelformats"]),
  };
  const defaultColor = asString(ent["defaultcolor"]);
  if (defaultColor !== undefined) entities.defaultColor = defaultColor;

  const fa = isRecord(raw["faceattribs"]) ? raw["faceattribs"] : {};

  const config: GameConfig = {
    version: typeof raw["version"] === "number" ? raw["version"] : 0,
    name: asString(raw["name"]) ?? "Unnamed game",
    fileFormats,
    fileSystem,
    materials,
    entities,
    faceAttributes: { surfaceFlags: flags(fa["surfaceflags"]), contentFlags: flags(fa["contentflags"]) },
    tags: raw["tags"],
    raw,
  };
  const icon = asString(raw["icon"]);
  if (icon !== undefined) config.icon = icon;
  const bounds = softBounds(raw["softMapBounds"]);
  if (bounds) config.softMapBounds = bounds;
  return config;
}

/** Map formats from the config that this editor can currently handle. */
export function supportedMapFormats(config: GameConfig): MapFormat[] {
  const out: MapFormat[] = [];
  for (const f of config.fileFormats) {
    const name = f.format.trim().toLowerCase();
    if (name === "valve") out.push("valve");
    else if (name === "standard") out.push("standard");
  }
  return out;
}
