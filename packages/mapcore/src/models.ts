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

// ---- Quake 2 and Quake 3 models ---------------------------------------------------------------------

export interface ModelPart {
  /** Triangle soup: 9 floats per triangle. */
  positions: Float32Array;
  /** 6 floats per triangle, 0..1 with v going down the skin. */
  uvs: Float32Array;
  /** Path of the skin image (Quake 2) or shader name (Quake 3), as written in the model. */
  skin: string;
}

export interface MultiModel {
  parts: ModelPart[];
  bounds: { min: Vec3; max: Vec3 };
}

const cstr = (v: DataView, at: number, len: number): string => {
  let s = "";
  for (let i = 0; i < len; i++) {
    const c = v.getUint8(at + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
};

function boundsOfParts(parts: ModelPart[]): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    for (let i = 0; i < p.positions.length; i++) {
      const a = i % 3;
      const x = p.positions[i]!;
      if (x < min[a]!) min[a] = x;
      if (x > max[a]!) max[a] = x;
    }
  }
  return { min, max };
}

/** Reads a Quake 2 .md2 (IDP2 version 8): one frame, the chosen skin's path. */
export function parseMd2(buf: ArrayBuffer, skinIndex = 0, frameIndex = 0): MultiModel | null {
  if (buf.byteLength < 68) return null;
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== 0x32504449 /* IDP2 */ || v.getInt32(4, true) !== 8) return null;
  const h = (k: number): number => v.getInt32(8 + k * 4, true);
  const [sw, sh, frameSize, numSkins, numXyz, numSt, numTris, , numFrames, ofsSkins, ofsSt, ofsTris, ofsFrames] = [h(0), h(1), h(2), h(3), h(4), h(5), h(6), h(7), h(8), h(9), h(10), h(11), h(12)];
  if (sw <= 0 || sh <= 0 || numXyz <= 0 || numXyz > 65536 || numTris <= 0 || numTris > 131072 || numFrames <= 0) return null;
  const fits = (o: number, n: number): boolean => o >= 0 && o + n <= buf.byteLength;
  if (!fits(ofsSt, numSt * 4) || !fits(ofsTris, numTris * 12) || !fits(ofsFrames, numFrames * frameSize) || frameSize < 40 + numXyz * 4) return null;
  const skin = numSkins > 0 && fits(ofsSkins, numSkins * 64) ? cstr(v, ofsSkins + Math.min(skinIndex, numSkins - 1) * 64, 64) : "";
  const fo = ofsFrames + Math.min(frameIndex, numFrames - 1) * frameSize;
  const scale: Vec3 = [v.getFloat32(fo, true), v.getFloat32(fo + 4, true), v.getFloat32(fo + 8, true)];
  const translate: Vec3 = [v.getFloat32(fo + 12, true), v.getFloat32(fo + 16, true), v.getFloat32(fo + 20, true)];
  const verts = fo + 40;
  const positions = new Float32Array(numTris * 9);
  const uvs = new Float32Array(numTris * 6);
  for (let t = 0; t < numTris; t++) {
    const to = ofsTris + t * 12;
    for (let c = 0; c < 3; c++) {
      // Quake's triangles wind clockwise; flip to counter-clockwise.
      const k = c === 0 ? 0 : 3 - c;
      const vi = v.getUint16(to + k * 2, true);
      const si = v.getUint16(to + 6 + k * 2, true);
      if (vi >= numXyz || si >= numSt) return null;
      for (let a = 0; a < 3; a++) positions[t * 9 + c * 3 + a] = v.getUint8(verts + vi * 4 + a) * scale[a]! + translate[a]!;
      uvs[t * 6 + c * 2] = v.getInt16(ofsSt + si * 4, true) / sw;
      uvs[t * 6 + c * 2 + 1] = v.getInt16(ofsSt + si * 4 + 2, true) / sh;
    }
  }
  const parts = [{ positions, uvs, skin }];
  return { parts, bounds: boundsOfParts(parts) };
}

/** Reads a Quake 3 .md3 (IDP3 version 15): every surface, one frame, each with its first shader name. */
export function parseMd3(buf: ArrayBuffer, frameIndex = 0): MultiModel | null {
  if (buf.byteLength < 108) return null;
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== 0x33504449 /* IDP3 */ || v.getInt32(4, true) !== 15) return null;
  const numFrames = v.getInt32(76, true);
  const numSurfaces = v.getInt32(84, true);
  let so = v.getInt32(96, true);
  if (numFrames <= 0 || numSurfaces <= 0 || numSurfaces > 256) return null;
  const parts: ModelPart[] = [];
  for (let s = 0; s < numSurfaces; s++) {
    if (so < 0 || so + 108 > buf.byteLength || v.getUint32(so, true) !== 0x33504449) return null;
    const sFrames = v.getInt32(so + 72, true);
    const numShaders = v.getInt32(so + 76, true);
    const numVerts = v.getInt32(so + 80, true);
    const numTris = v.getInt32(so + 84, true);
    const ofsTris = so + v.getInt32(so + 88, true);
    const ofsShaders = so + v.getInt32(so + 92, true);
    const ofsSt = so + v.getInt32(so + 96, true);
    const ofsXyz = so + v.getInt32(so + 100, true);
    const ofsEnd = v.getInt32(so + 104, true);
    if (numVerts <= 0 || numVerts > 65536 || numTris <= 0 || numTris > 131072 || ofsEnd <= 0) return null;
    const frame = Math.min(frameIndex, Math.max(0, sFrames - 1));
    const xyz = ofsXyz + frame * numVerts * 8;
    if (ofsTris + numTris * 12 > buf.byteLength || ofsSt + numVerts * 8 > buf.byteLength || xyz + numVerts * 8 > buf.byteLength) return null;
    const positions = new Float32Array(numTris * 9);
    const uvs = new Float32Array(numTris * 6);
    for (let t = 0; t < numTris; t++) {
      for (let c = 0; c < 3; c++) {
        // Quake 3 winds clockwise too.
        const vi = v.getInt32(ofsTris + t * 12 + (c === 0 ? 0 : 3 - c) * 4, true);
        if (vi < 0 || vi >= numVerts) return null;
        for (let a = 0; a < 3; a++) positions[t * 9 + c * 3 + a] = v.getInt16(xyz + vi * 8 + a * 2, true) / 64;
        uvs[t * 6 + c * 2] = v.getFloat32(ofsSt + vi * 8, true);
        uvs[t * 6 + c * 2 + 1] = v.getFloat32(ofsSt + vi * 8 + 4, true);
      }
    }
    const skin = numShaders > 0 && ofsShaders + 68 <= buf.byteLength ? cstr(v, ofsShaders, 64) : "";
    parts.push({ positions, uvs, skin });
    so += ofsEnd;
  }
  return { parts, bounds: boundsOfParts(parts) };
}

// ---- Quake and Half-Life BSP models (item boxes and the like) ---------------------------------------

export interface BspModel extends MultiModel {
  /** 29 (Quake) or 30 (Half-Life). */
  version: 29 | 30;
  /** Textures stored in the file: name, and where each mip texture starts and how long it is. */
  textures: Array<{ name: string; offset: number; size: number }>;
}

/**
 * Reads the world model (model 0) of a Quake (BSP29) or Half-Life (BSP30)
 * map file, as used for some point entity models (Quake's ammo boxes, say).
 * Texture coordinates are in 0..1 of each texture, v going down.
 */
export function parseBsp(buf: ArrayBuffer): BspModel | null {
  if (buf.byteLength < 4 + 15 * 8) return null;
  const v = new DataView(buf);
  const version = v.getInt32(0, true);
  if (version !== 29 && version !== 30) return null;
  const lump = (i: number): { ofs: number; len: number } | null => {
    const ofs = v.getInt32(4 + i * 8, true);
    const len = v.getInt32(8 + i * 8, true);
    return ofs >= 0 && len >= 0 && ofs + len <= buf.byteLength ? { ofs, len } : null;
  };
  const [texL, vertL, texinfoL, faceL, edgeL, surfL, modelL] = [2, 3, 6, 7, 12, 13, 14].map(lump);
  if (!texL || !vertL || !texinfoL || !faceL || !edgeL || !surfL || !modelL || modelL.len < 64) return null;

  // Textures: names and sizes.
  const textures: BspModel["textures"] = [];
  const sizes: Array<{ w: number; h: number } | null> = [];
  if (texL.len >= 4) {
    const n = v.getInt32(texL.ofs, true);
    for (let i = 0; i < n && 4 + i * 4 + 4 <= texL.len; i++) {
      const rel = v.getInt32(texL.ofs + 4 + i * 4, true);
      const at = texL.ofs + rel;
      if (rel < 0 || at + 40 > texL.ofs + texL.len) {
        sizes.push(null);
        continue;
      }
      const name = cstr(v, at, 16);
      const w = v.getUint32(at + 16, true);
      const h = v.getUint32(at + 20, true);
      // The texture runs to the next one (or the end of the lump).
      let next = texL.ofs + texL.len;
      for (let k = i + 1; k < n; k++) {
        const r = v.getInt32(texL.ofs + 4 + k * 4, true);
        if (r >= 0) {
          next = texL.ofs + r;
          break;
        }
      }
      textures.push({ name, offset: at, size: Math.max(0, next - at) });
      sizes.push(w > 0 && h > 0 ? { w, h } : null);
    }
  }
  const texName = (i: number): string => (i >= 0 && i < textures.length ? textures[i]!.name : "");

  const vertex = (i: number): Vec3 => [v.getFloat32(vertL.ofs + i * 12, true), v.getFloat32(vertL.ofs + i * 12 + 4, true), v.getFloat32(vertL.ofs + i * 12 + 8, true)];
  const numVerts = Math.floor(vertL.len / 12);
  const numEdges = Math.floor(edgeL.len / 4);
  const numSurf = Math.floor(surfL.len / 4);
  const numTexinfo = Math.floor(texinfoL.len / 40);
  const numFaces = Math.floor(faceL.len / 20);
  const firstFace = v.getInt32(modelL.ofs + 56, true);
  const faceCount = v.getInt32(modelL.ofs + 60, true);
  if (firstFace < 0 || faceCount < 0 || firstFace + faceCount > numFaces) return null;

  const byTexture = new Map<string, { positions: number[]; uvs: number[] }>();
  for (let f = firstFace; f < firstFace + faceCount; f++) {
    const fo = faceL.ofs + f * 20;
    const firstEdge = v.getInt32(fo + 4, true);
    const numEdgesF = v.getInt16(fo + 8, true);
    const ti = v.getInt16(fo + 10, true);
    if (numEdgesF < 3 || firstEdge < 0 || firstEdge + numEdgesF > numSurf || ti < 0 || ti >= numTexinfo) continue;
    const to = texinfoL.ofs + ti * 40;
    const sv = [0, 1, 2, 3].map((k) => v.getFloat32(to + k * 4, true));
    const tv = [0, 1, 2, 3].map((k) => v.getFloat32(to + 16 + k * 4, true));
    const mi = v.getInt32(to + 32, true);
    const name = texName(mi);
    // Skip tool textures that are not drawn in game (clip, trigger, sky is kept).
    if (/^(clip|trigger)$/i.test(name)) continue;
    const size = sizes[mi] ?? { w: 64, h: 64 };
    const poly: Vec3[] = [];
    for (let k = 0; k < numEdgesF; k++) {
      const se = v.getInt32(surfL.ofs + (firstEdge + k) * 4, true);
      const e = Math.abs(se);
      if (e >= numEdges) break;
      const vi = v.getUint16(edgeL.ofs + e * 4 + (se < 0 ? 2 : 0), true);
      if (vi >= numVerts) break;
      poly.push(vertex(vi));
    }
    if (poly.length < 3) continue;
    let part = byTexture.get(name);
    if (!part) byTexture.set(name, (part = { positions: [], uvs: [] }));
    const put = (p: Vec3): void => {
      part!.positions.push(p[0], p[1], p[2]);
      part!.uvs.push((p[0] * sv[0]! + p[1] * sv[1]! + p[2] * sv[2]! + sv[3]!) / size.w, (p[0] * tv[0]! + p[1] * tv[1]! + p[2] * tv[2]! + tv[3]!) / size.h);
    };
    // Faces wind clockwise; fan them counter-clockwise.
    for (let k = 1; k < poly.length - 1; k++) {
      put(poly[0]!);
      put(poly[k + 1]!);
      put(poly[k]!);
    }
  }
  const parts: ModelPart[] = [...byTexture].map(([skin, p]) => ({ skin, positions: new Float32Array(p.positions), uvs: new Float32Array(p.uvs) }));
  if (parts.length === 0) return null;
  return { parts, bounds: boundsOfParts(parts), version: version as 29 | 30, textures };
}

// ---- Half-Life models (IDST version 10) ---------------------------------------------------------------

export interface HlModel extends MultiModel {
  /** Textures in the file: name, size, flags and where the 8-bit pixels start (the palette follows them). */
  textures: Array<{ name: string; width: number; height: number; flags: number; offset: number }>;
}

type M34 = number[]; // 3×4, row major

function quatFromAngles(a: Vec3): [number, number, number, number] {
  const sy = Math.sin(a[2] * 0.5), cy = Math.cos(a[2] * 0.5);
  const sp = Math.sin(a[1] * 0.5), cp = Math.cos(a[1] * 0.5);
  const sr = Math.sin(a[0] * 0.5), cr = Math.cos(a[0] * 0.5);
  return [sr * cp * cy - cr * sp * sy, cr * sp * cy + sr * cp * sy, cr * cp * sy - sr * sp * cy, cr * cp * cy + sr * sp * sy];
}

function matFrom(q: [number, number, number, number], p: Vec3): M34 {
  const [x, y, z, w] = q;
  return [
    1 - 2 * y * y - 2 * z * z, 2 * x * y - 2 * w * z, 2 * x * z + 2 * w * y, p[0],
    2 * x * y + 2 * w * z, 1 - 2 * x * x - 2 * z * z, 2 * y * z - 2 * w * x, p[1],
    2 * x * z - 2 * w * y, 2 * y * z + 2 * w * x, 1 - 2 * x * x - 2 * y * y, p[2],
  ];
}

function mul34(a: M34, b: M34): M34 {
  const o: M34 = new Array(12).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      o[r * 4 + c] = a[r * 4]! * b[c]! + a[r * 4 + 1]! * b[4 + c]! + a[r * 4 + 2]! * b[8 + c]! + (c === 3 ? a[r * 4 + 3]! : 0);
    }
  }
  return o;
}

/**
 * Reads a Half-Life model in its first pose (sequence 0, frame 0), body part
 * models 0, skin family `skinFamily`. Models whose textures live in a separate
 * "…T.mdl" file come back without textures.
 */
export function parseHlMdl(buf: ArrayBuffer, skinFamily = 0): HlModel | null {
  if (buf.byteLength < 244) return null;
  const v = new DataView(buf);
  if (v.getUint32(0, true) !== 0x54534449 /* IDST */ || v.getInt32(4, true) !== 10) return null;
  const i32 = (o: number): number => v.getInt32(o, true);
  const f32 = (o: number): number => v.getFloat32(o, true);
  const ok = (o: number, n: number): boolean => o >= 0 && o + n <= buf.byteLength;
  const numBones = i32(140), boneIndex = i32(144);
  const numSeq = i32(164), seqIndex = i32(168);
  const numTextures = i32(180), textureIndex = i32(184);
  const numSkinRef = i32(192), numFamilies = i32(196), skinIndex = i32(200);
  const numBodyParts = i32(204), bodyPartIndex = i32(208);
  if (numBones <= 0 || numBones > 256 || !ok(boneIndex, numBones * 112) || numBodyParts <= 0 || numBodyParts > 64 || !ok(bodyPartIndex, numBodyParts * 76)) return null;

  // Bone poses: the defaults, moved by sequence 0's first frame when its animation is in this file.
  const anim = numSeq > 0 && ok(seqIndex, 176) && i32(seqIndex + 156) === 0 ? i32(seqIndex + 124) : -1;
  const bones: M34[] = [];
  for (let b = 0; b < numBones; b++) {
    const bo = boneIndex + b * 112;
    const parent = i32(bo + 32);
    const value = [0, 1, 2, 3, 4, 5].map((k) => f32(bo + 64 + k * 4));
    const scale = [0, 1, 2, 3, 4, 5].map((k) => f32(bo + 88 + k * 4));
    if (anim >= 0 && ok(anim + b * 12, 12)) {
      const ao = anim + b * 12;
      for (let j = 0; j < 6; j++) {
        const off = v.getUint16(ao + j * 2, true);
        if (off === 0 || !ok(ao + off, 4)) continue;
        // First record: { valid, total } bytes, then the values; frame 0 is the first value.
        const valid = v.getUint8(ao + off);
        if (valid > 0) value[j] = value[j]! + v.getInt16(ao + off + 2, true) * scale[j]!;
      }
    }
    const local = matFrom(quatFromAngles([value[3]!, value[4]!, value[5]!]), [value[0]!, value[1]!, value[2]!]);
    bones.push(parent >= 0 && parent < b ? mul34(bones[parent]!, local) : local);
  }

  const textures: HlModel["textures"] = [];
  for (let t = 0; t < numTextures && ok(textureIndex + t * 80, 80); t++) {
    const to = textureIndex + t * 80;
    textures.push({ name: cstr(v, to, 64), flags: i32(to + 64), width: i32(to + 68), height: i32(to + 72), offset: i32(to + 76) });
  }
  const family = Math.max(0, Math.min(skinFamily, numFamilies - 1));
  const skinOf = (ref: number): number => (numSkinRef > 0 && ok(skinIndex + (family * numSkinRef + ref) * 2, 2) ? v.getInt16(skinIndex + (family * numSkinRef + ref) * 2, true) : ref);

  const parts = new Map<number, { positions: number[]; uvs: number[] }>();
  for (let bp = 0; bp < numBodyParts; bp++) {
    const po = bodyPartIndex + bp * 76;
    if (i32(po + 64) <= 0) continue;
    const mo = i32(po + 72);
    if (!ok(mo, 112)) continue;
    const numMesh = i32(mo + 72), meshIndex = i32(mo + 76), numVerts = i32(mo + 80), vertInfo = i32(mo + 84), vertIndex = i32(mo + 88);
    if (numVerts <= 0 || numVerts > 65536 || !ok(vertIndex, numVerts * 12) || !ok(vertInfo, numVerts) || !ok(meshIndex, numMesh * 20)) continue;
    const world: Vec3[] = [];
    for (let k = 0; k < numVerts; k++) {
      const m = bones[Math.min(v.getUint8(vertInfo + k), numBones - 1)]!;
      const x = f32(vertIndex + k * 12), y = f32(vertIndex + k * 12 + 4), z = f32(vertIndex + k * 12 + 8);
      world.push([m[0]! * x + m[1]! * y + m[2]! * z + m[3]!, m[4]! * x + m[5]! * y + m[6]! * z + m[7]!, m[8]! * x + m[9]! * y + m[10]! * z + m[11]!]);
    }
    for (let me = 0; me < numMesh; me++) {
      const mso = meshIndex + me * 20;
      const tex = skinOf(i32(mso + 8));
      const tw = textures[tex]?.width || 64, th = textures[tex]?.height || 64;
      let part = parts.get(tex);
      if (!part) parts.set(tex, (part = { positions: [], uvs: [] }));
      let o = i32(mso + 4);
      const put = (rec: number): void => {
        const vi = v.getInt16(rec, true);
        const p = world[vi] ?? world[0]!;
        part!.positions.push(p[0], p[1], p[2]);
        part!.uvs.push(v.getInt16(rec + 4, true) / tw, v.getInt16(rec + 6, true) / th);
      };
      for (let guard = 0; guard < 100000 && ok(o, 2); guard++) {
        let n = v.getInt16(o, true);
        o += 2;
        if (n === 0) break;
        const fan = n < 0;
        n = Math.abs(n);
        if (!ok(o, n * 8)) break;
        const rec = (k: number): number => o + k * 8;
        for (let k = 0; k + 2 < n; k++) {
          if (fan) put(rec(0)), put(rec(k + 1)), put(rec(k + 2));
          else if (k % 2 === 0) put(rec(k)), put(rec(k + 1)), put(rec(k + 2));
          else put(rec(k + 1)), put(rec(k)), put(rec(k + 2));
        }
        o += n * 8;
      }
    }
  }
  const out: ModelPart[] = [...parts]
    .filter(([, p]) => p.positions.length > 0)
    .map(([tex, p]) => ({ skin: textures[tex]?.name ?? "", positions: new Float32Array(p.positions), uvs: new Float32Array(p.uvs) }));
  if (out.length === 0) return null;
  return { parts: out, bounds: boundsOfParts(out), textures };
}
