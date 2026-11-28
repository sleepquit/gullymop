import type { EntityDef } from "./fgd";
import type { Vec3 } from "./types";

/**
 * Entity models: which model file a point entity shows (from the FGD's
 * model(...) / studio(...) attributes, as TrenchBroom reads them) and a
 * reader for Quake 1 alias models (.mdl).
 */

export interface ModelRef {
  /** Path inside the game folder, without a leading ":". */
  path: string;
  skin: number;
  frame: number;
}

const MODEL_ATTRIBUTES = ["model", "studio", "studioprop"];

/** Raw arguments of the class's model attribute, if it has one. */
export function modelAttribute(def: EntityDef): string | undefined {
  for (const a of def.attributes) if (MODEL_ATTRIBUTES.includes(a.name)) return a.args ?? "";
  return undefined;
}

function unquote(s: string): string {
  return s.replace(/^"(.*)"$/s, "$1");
}

/**
 * Works out the model to show for an entity. Handles the forms TrenchBroom
 * accepts: `model("progs/armor.mdl")`, `model({ "path": ":progs/armor.mdl",
 * "skin": 1, "frame": 2 })`, a property name in place of a value
 * (`model({ "path": model })`), and conditional lists, where the first entry
 * whose condition holds wins (only `key == value` conditions are understood;
 * others count as false). An empty `studioprop()` uses the `model` property.
 */
export function resolveModel(args: string | undefined, prop: (key: string) => string | undefined): ModelRef | null {
  if (args === undefined) return null;
  let text = args.trim();
  if (text === "") {
    const m = prop("model");
    return m ? clean({ path: m, skin: 0, frame: 0 }) : null;
  }
  // Conditional list: {{ cond -> value, cond -> value, value }}
  const cond = /^\{\{([\s\S]*)\}\}$/.exec(text);
  if (cond) {
    const chosen = pickConditional(cond[1]!, prop);
    if (chosen === null) return null;
    text = chosen.trim();
  }
  const value = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined;
    const t = raw.trim();
    if (t.startsWith('"')) return unquote(t);
    if (/^-?\d+$/.test(t)) return t;
    return prop(t);
  };
  if (text.startsWith("{")) {
    const field = (name: string): string | undefined => {
      const m = new RegExp(`"${name}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*"|[A-Za-z_][\\w]*|-?\\d+)`).exec(text);
      return m ? value(m[1]) : undefined;
    };
    const path = field("path");
    if (!path) return null;
    return clean({ path, skin: Number(field("skin") ?? 0) || 0, frame: Number(field("frame") ?? 0) || 0 });
  }
  const path = value(text);
  return path ? clean({ path, skin: 0, frame: 0 }) : null;
}

function clean(r: ModelRef): ModelRef | null {
  const path = r.path.trim().replace(/^:/, "").replace(/\\/g, "/");
  return path ? { ...r, path } : null;
}

/** Splits on top-level commas (outside quotes and braces). */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && quote) i++;
    else if (c === '"') quote = !quote;
    else if (!quote && (c === "{" || c === "[" || c === "(")) depth++;
    else if (!quote && (c === "}" || c === "]" || c === ")")) depth--;
    else if (!quote && depth === 0 && c === ",") {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out.map((x) => x.trim()).filter(Boolean);
}

function pickConditional(body: string, prop: (key: string) => string | undefined): string | null {
  for (const part of splitTop(body)) {
    const arrow = part.indexOf("->");
    if (arrow < 0) return part;
    const condition = part.slice(0, arrow).trim();
    const m = /^([A-Za-z_]\w*)\s*(==|!=)\s*("(?:[^"\\]|\\.)*"|-?[\d.]+)$/.exec(condition);
    if (!m) continue;
    const actual = prop(m[1]!) ?? "";
    const wanted = unquote(m[3]!);
    const same = actual === wanted || (actual !== "" && Number(actual) === Number(wanted));
    if ((m[2] === "==") === same) return part.slice(arrow + 2);
  }
  return null;
}

/** Entity facing as [pitch, yaw, roll] degrees, from `angles`, `mangle` or `angle` (-1 up, -2 down). */
export function entityAngles(prop: (key: string) => string | undefined): Vec3 {
  for (const key of ["angles", "mangle"]) {
    const v = prop(key);
    if (v) {
      const n = v.trim().split(/\s+/).map(Number);
      if (n.length === 3 && n.every(Number.isFinite)) return [n[0]!, n[1]!, n[2]!];
    }
  }
  const a = Number(prop("angle"));
  if (!Number.isFinite(a)) return [0, 0, 0];
  if (a === -1) return [-90, 0, 0];
  if (a === -2) return [90, 0, 0];
  return [0, a, 0];
}

// ---- Quake alias models -------------------------------------------------------------------------

export interface AliasModel {
  /** Triangle soup: 9 floats per triangle. */
  positions: Float32Array;
  /** 6 floats per triangle, 0..1 with v going down the skin. */
  uvs: Float32Array;
  skinWidth: number;
  skinHeight: number;
  /** Palette indices of the chosen skin (width × height), or null when the model has none. */
  skin: Uint8Array | null;
  bounds: { min: Vec3; max: Vec3 };
}

/** Reads a Quake 1 .mdl (IDPO version 6). Returns null for anything else. */
export function parseMdl(buf: ArrayBuffer, skinIndex = 0, frameIndex = 0): AliasModel | null {
  if (buf.byteLength < 84) return null;
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== 0x4f504449 /* IDPO */ || v.getInt32(4, true) !== 6) return null;
  const f = (o: number): number => v.getFloat32(o, true);
  const i = (o: number): number => v.getInt32(o, true);
  const scale: Vec3 = [f(8), f(12), f(16)];
  const translate: Vec3 = [f(20), f(24), f(28)];
  const numSkins = i(48);
  const sw = i(52);
  const sh = i(56);
  const numVerts = i(60);
  const numTris = i(64);
  const numFrames = i(68);
  if (sw <= 0 || sh <= 0 || sw * sh > 4096 * 4096 || numVerts <= 0 || numVerts > 65536 || numTris <= 0 || numTris > 131072 || numFrames <= 0) return null;
  let o = 84;
  const need = (n: number): boolean => o + n <= buf.byteLength;
  const area = sw * sh;

  let skin: Uint8Array | null = null;
  for (let s = 0; s < numSkins; s++) {
    if (!need(4)) return null;
    const group = i(o);
    o += 4;
    if (group === 0) {
      if (!need(area)) return null;
      if (s === skinIndex || (skin === null && s === numSkins - 1)) skin = new Uint8Array(buf, o, area).slice();
      o += area;
    } else {
      const nb = i(o);
      o += 4;
      if (nb <= 0 || nb > 256 || !need(nb * 4 + nb * area)) return null;
      o += nb * 4;
      if (s === skinIndex || (skin === null && s === numSkins - 1)) skin = new Uint8Array(buf, o, area).slice();
      o += nb * area;
    }
  }

  if (!need(numVerts * 12 + numTris * 16)) return null;
  const st = new Int32Array(numVerts * 3);
  for (let k = 0; k < numVerts * 3; k++) st[k] = i(o + k * 4);
  o += numVerts * 12;
  const tris = new Int32Array(numTris * 4);
  for (let k = 0; k < numTris * 4; k++) tris[k] = i(o + k * 4);
  o += numTris * 16;

  const frameSize = 8 + 16 + numVerts * 4;
  let verts = -1;
  for (let fr = 0; fr < numFrames && verts < 0; fr++) {
    if (!need(4)) return null;
    const type = i(o);
    o += 4;
    if (type === 0) {
      if (!need(frameSize)) return null;
      if (fr === frameIndex || fr === numFrames - 1) verts = o + 24;
      o += frameSize;
    } else {
      const nb = i(o);
      if (nb <= 0 || nb > 1024) return null;
      o += 4 + 8 + nb * 4;
      if (!need(nb * frameSize)) return null;
      if (fr === frameIndex || fr === numFrames - 1) verts = o + 24;
      o += nb * frameSize;
    }
  }
  if (verts < 0) return null;

  const positions = new Float32Array(numTris * 9);
  const uvs = new Float32Array(numTris * 6);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < numTris; t++) {
    const front = tris[t * 4]!;
    for (let c = 0; c < 3; c++) {
      // Quake's triangles wind clockwise; flip to counter-clockwise for three.js.
      const vi = tris[t * 4 + 1 + (c === 0 ? 0 : 3 - c)]!;
      if (vi < 0 || vi >= numVerts) return null;
      for (let a = 0; a < 3; a++) {
        const p = v.getUint8(verts + vi * 4 + a) * scale[a]! + translate[a]!;
        positions[t * 9 + c * 3 + a] = p;
        if (p < min[a]!) min[a] = p;
        if (p > max[a]!) max[a] = p;
      }
      let s = st[vi * 3 + 1]!;
      if (!front && st[vi * 3]) s += sw / 2;
      uvs[t * 6 + c * 2] = (s + 0.5) / sw;
      uvs[t * 6 + c * 2 + 1] = (st[vi * 3 + 2]! + 0.5) / sh;
    }
  }
  return { positions, uvs, skinWidth: sw, skinHeight: sh, skin, bounds: { min, max } };
}
