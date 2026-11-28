import type { Vec3 } from "./types";

/**
 * Display-only readers for the Quake 3 primitives gullymop keeps as raw text
 * (it preserves them byte for byte but does not edit them): bezier patches
 * (patchDef2/patchDef3) and brush primitives (brushDef). They give the
 * renderer something to draw instead of leaving holes in Quake 3 maps.
 */

type Tok = string;

function tokens(raw: string): Tok[] {
  const out: Tok[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|([(){}])|([^\s(){}"]+)/g;
  for (let m = re.exec(raw); m; m = re.exec(raw)) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

export interface PatchDef {
  texture: string;
  /** Control points: columns × rows, each x y z u v. */
  width: number;
  height: number;
  points: number[][][];
}

/** Reads a patchDef2/patchDef3 block. Null for anything else or a damaged block. */
export function parsePatch(raw: string): PatchDef | null {
  const t = tokens(raw);
  let i = t.findIndex((x) => x === "patchDef2" || x === "patchDef3");
  if (i < 0) return null;
  const v3 = t[i] === "patchDef3";
  i++;
  if (t[i++] !== "{") return null;
  const texture = t[i++];
  if (!texture || t[i++] !== "(") return null;
  const head: number[] = [];
  while (i < t.length && t[i] !== ")") head.push(Number(t[i++]));
  i++;
  const width = head[0]!;
  const height = head[1]!;
  if (!(width >= 3 && height >= 3 && width % 2 === 1 && height % 2 === 1 && width * height <= 65536) || head.length < (v3 ? 7 : 5)) return null;
  if (t[i++] !== "(") return null;
  const points: number[][][] = [];
  for (let c = 0; c < width; c++) {
    if (t[i++] !== "(") return null;
    const col: number[][] = [];
    for (let r = 0; r < height; r++) {
      if (t[i++] !== "(") return null;
      const p = [Number(t[i]), Number(t[i + 1]), Number(t[i + 2]), Number(t[i + 3]), Number(t[i + 4])];
      i += 5;
      if (t[i++] !== ")" || p.some((n) => !Number.isFinite(n))) return null;
      col.push(p);
    }
    if (t[i++] !== ")") return null;
    points.push(col);
  }
  return { texture: texture.replace(/^textures\//i, ""), width, height, points };
}

export interface PatchMesh {
  texture: string;
  /** Triangles: 9 floats each. */
  positions: number[];
  /** 6 floats per triangle; texture repeats, t growing down. */
  uvs: number[];
  /** Outline segments (the patch's border), 6 floats each. */
  edges: number[];
}

const quad = (a: number, b: number, c: number, t: number): number => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * b + t * t * c;

/** Turns a patch into triangles, `steps` per 3×3 sub-patch side. */
export function tessellatePatch(p: PatchDef, steps = 8): PatchMesh {
  const cols = ((p.width - 1) / 2) * steps + 1;
  const rows = ((p.height - 1) / 2) * steps + 1;
  const grid: number[][][] = [];
  for (let gc = 0; gc < cols; gc++) {
    const col: number[][] = [];
    const sc = Math.min(Math.floor(gc / steps), (p.width - 1) / 2 - 1);
    const u = (gc - sc * steps) / steps;
    for (let gr = 0; gr < rows; gr++) {
      const sr = Math.min(Math.floor(gr / steps), (p.height - 1) / 2 - 1);
      const v = (gr - sr * steps) / steps;
      const out: number[] = [];
      for (let k = 0; k < 5; k++) {
        const row = (r: number): number => quad(p.points[sc * 2]![sr * 2 + r]![k]!, p.points[sc * 2 + 1]![sr * 2 + r]![k]!, p.points[sc * 2 + 2]![sr * 2 + r]![k]!, u);
        out.push(quad(row(0), row(1), row(2), v));
      }
      col.push(out);
    }
    grid.push(col);
  }
  const positions: number[] = [];
  const uvs: number[] = [];
  const put = (q: number[]): void => {
    positions.push(q[0]!, q[1]!, q[2]!);
    uvs.push(q[3]!, -q[4]!);
  };
  for (let c = 0; c < cols - 1; c++) {
    for (let r = 0; r < rows - 1; r++) {
      const a = grid[c]![r]!;
      const b = grid[c + 1]![r]!;
      const d = grid[c]![r + 1]!;
      const e = grid[c + 1]![r + 1]!;
      // Both windings: patches are seen from either side in the editor.
      put(a), put(b), put(e);
      put(a), put(e), put(d);
      put(a), put(e), put(b);
      put(a), put(d), put(e);
    }
  }
  const edges: number[] = [];
  const seg = (q: number[], w: number[]): void => void edges.push(q[0]!, q[1]!, q[2]!, w[0]!, w[1]!, w[2]!);
  for (let c = 0; c < cols - 1; c++) {
    seg(grid[c]![0]!, grid[c + 1]![0]!);
    seg(grid[c]![rows - 1]!, grid[c + 1]![rows - 1]!);
  }
  for (let r = 0; r < rows - 1; r++) {
    seg(grid[0]![r]!, grid[0]![r + 1]!);
    seg(grid[cols - 1]![r]!, grid[cols - 1]![r + 1]!);
  }
  return { texture: p.texture, positions, uvs, edges };
}

export interface BrushDefFace {
  points: [Vec3, Vec3, Vec3];
  /** Texture matrix rows: s = a·x + b·y + c, t = d·x + e·y + f in the face's own frame. */
  matrix: [number, number, number, number, number, number];
  texture: string;
}

/** Reads a Quake 3 brush primitive (brushDef). Null for anything else or a damaged block. */
export function parseBrushDef(raw: string): BrushDefFace[] | null {
  const t = tokens(raw);
  let i = t.indexOf("brushDef");
  if (i < 0) return null;
  i++;
  if (t[i++] !== "{") return null;
  const faces: BrushDefFace[] = [];
  const num = (): number => Number(t[i++]);
  const point = (): Vec3 | null => {
    if (t[i++] !== "(") return null;
    const p: Vec3 = [num(), num(), num()];
    return t[i++] === ")" && p.every(Number.isFinite) ? p : null;
  };
  while (i < t.length && t[i] === "(") {
    const a = point();
    const b = point();
    const c = point();
    if (!a || !b || !c) return null;
    if (t[i++] !== "(" || t[i++] !== "(") return null;
    const m0 = [num(), num(), num()];
    if (t[i++] !== ")" || t[i++] !== "(") return null;
    const m1 = [num(), num(), num()];
    if (t[i++] !== ")" || t[i++] !== ")") return null;
    const texture = t[i++] ?? "";
    // Content flags, surface flags, value.
    while (i < t.length && t[i] !== "(" && t[i] !== "}") i++;
    const matrix = [...m0, ...m1] as BrushDefFace["matrix"];
    if (!matrix.every(Number.isFinite)) return null;
    faces.push({ points: [a, b, c], matrix, texture: texture.replace(/^textures\//i, "") });
  }
  return faces.length >= 4 ? faces : null;
}

/** Texture coordinates of a point on a brush primitive face (Quake 3 Radiant's axis base). */
export function brushDefTexCoords(face: BrushDefFace, normal: Vec3, p: Vec3): [number, number] {
  const n = normal.map((x) => (Math.abs(x) < 1e-6 ? 0 : x)) as Vec3;
  const rotY = -Math.atan2(n[2], Math.sqrt(n[1] * n[1] + n[0] * n[0]));
  const rotZ = Math.atan2(n[1], n[0]);
  const s: Vec3 = [-Math.sin(rotZ), Math.cos(rotZ), 0];
  const tt: Vec3 = [-Math.sin(rotY) * Math.cos(rotZ), -Math.sin(rotY) * Math.sin(rotZ), -Math.cos(rotY)];
  const x = p[0] * s[0] + p[1] * s[1] + p[2] * s[2];
  const y = p[0] * tt[0] + p[1] * tt[1] + p[2] * tt[2];
  const m = face.matrix;
  return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];
}

/** A brush primitive as an ordinary brush (for its shape; texture alignment comes from brushDefTexCoords). */
export function brushDefAsBrush(id: string, faces: BrushDefFace[]): import("./types").Brush {
  return {
    kind: "brush",
    id,
    faces: faces.map((f, i) => ({
      id: `${id}:${i}`,
      points: f.points,
      texture: f.texture,
      uv: { type: "standard" as const, offsetX: 0, offsetY: 0 },
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
    })),
  };
}

/**
 * Moves, turns or mirrors a Quake 3 patch or brush primitive by rewriting its
 * coordinates in place (everything else in the text stays as written).
 * `mirrored` says the transform flips handedness, so brush planes keep facing
 * out. Brush primitive texture matrices are kept, so textures on turned
 * brush primitives do not follow the turn. Returns null for anything it does
 * not know how to transform.
 */
export function transformOpaque(raw: string, map: (p: Vec3) => Vec3, mirrored = false, format: (n: number) => string = (n) => String(Math.round(n * 1e6) / 1e6)): string | null {
  const patch = /\bpatchDef[23]\b/.exec(raw);
  const brush = /\bbrushDef\b/.exec(raw);
  const kind = patch ? "patch" : brush ? "brush" : null;
  if (!kind) return null;
  // Patch control points are ( x y z u v ) three parentheses deep; brush plane points ( x y z ) one deep.
  const wantDepth = kind === "patch" ? 3 : 1;
  const wantCount = kind === "patch" ? 5 : 3;
  let out = "";
  let depth = 0;
  let i = 0;
  let moved = 0;
  // Brush plane points come in threes; mirrored, each three is written in reverse.
  let triple: string[] = [];
  let tripleStart = -1;
  while (i < raw.length) {
    const c = raw[i]!;
    if (c === '"') {
      const end = raw.indexOf('"', i + 1);
      const stop = end < 0 ? raw.length : end + 1;
      out += raw.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === "(") {
      depth++;
      if (depth === wantDepth) {
        const close = raw.indexOf(")", i);
        const inner = close < 0 ? "" : raw.slice(i + 1, close);
        const parts = inner.trim().split(/\s+/);
        if (close > 0 && !inner.includes("(") && parts.length === wantCount && parts.every((p) => Number.isFinite(Number(p)))) {
          const p = map([Number(parts[0]), Number(parts[1]), Number(parts[2])]);
          const text = `( ${[...p.map(format), ...parts.slice(3)].join(" ")} )`;
          i = close + 1;
          depth--;
          moved++;
          if (kind === "brush" && mirrored) {
            if (triple.length === 0) tripleStart = out.length;
            triple.push(text);
            out += text;
            if (triple.length === 3) {
              // Rewrite the three points in reverse order, keeping the spacing between them.
              const between = out.slice(tripleStart).split(/\( [^()]* \)/);
              out = out.slice(0, tripleStart) + [triple[2], between[1], triple[1], between[2], triple[0]].join("");
              triple = [];
            }
          } else out += text;
          continue;
        }
      }
    } else if (c === ")") depth--;
    out += c;
    i++;
  }
  return moved > 0 ? out : null;
}

/** Moves a Quake 3 patch or brush primitive (see transformOpaque). */
export function translateOpaque(raw: string, delta: Vec3, format?: (n: number) => string): string | null {
  return transformOpaque(raw, (p) => [p[0] + delta[0], p[1] + delta[1], p[2] + delta[2]], false, format);
}

/** Control point positions of a patch, in file order (column by column). */
export function patchPoints(raw: string): Vec3[] {
  const p = parsePatch(raw);
  return p ? p.points.flatMap((col) => col.map((q) => [q[0]!, q[1]!, q[2]!] as Vec3)) : [];
}

/** Moves some of a patch's control points (by file-order index), keeping the rest of the text. */
export function setPatchPoints(raw: string, moves: Map<number, Vec3>, format: (n: number) => string = (n) => String(Math.round(n * 1e6) / 1e6)): string | null {
  if (!/\bpatchDef[23]\b/.test(raw)) return null;
  let index = -1;
  let out = "";
  let depth = 0;
  for (let i = 0; i < raw.length; ) {
    const c = raw[i]!;
    if (c === '"') {
      const end = raw.indexOf('"', i + 1);
      const stop = end < 0 ? raw.length : end + 1;
      out += raw.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === "(") {
      depth++;
      if (depth === 3) {
        const close = raw.indexOf(")", i);
        const inner = close < 0 ? "" : raw.slice(i + 1, close);
        const parts = inner.trim().split(/\s+/);
        if (close > 0 && !inner.includes("(") && parts.length === 5) {
          index++;
          const to = moves.get(index);
          out += to ? `( ${[...to.map(format), parts[3], parts[4]].join(" ")} )` : raw.slice(i, close + 1);
          i = close + 1;
          depth--;
          continue;
        }
      }
    } else if (c === ")") depth--;
    out += c;
    i++;
  }
  return index >= 0 ? out : null;
}

/**
 * A brush primitive as an ordinary brush, for the tools that reshape brushes
 * (vertex, clip, CSG). Its texture names are kept; alignment starts fresh,
 * since brush primitive texture matrices have no exact Standard equivalent.
 */
export function brushDefToBrush(raw: string, id: string): import("./types").Brush | null {
  const faces = parseBrushDef(raw);
  if (!faces) return null;
  const b = brushDefAsBrush(id, faces);
  return { ...b, faces: b.faces.map((f, i) => ({ ...f, id: `${id}-${i}` })) };
}
