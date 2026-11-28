import type { Brush, Face, Vec3 } from "./types";
import { cross, dot, length, lerp, normalize, scale, sub } from "./vec";

/**
 * Turns a brush's face planes into polygons.
 *
 * The face planes are the source of truth (that is what `.map` stores).
 * Each face's polygon is found by starting from a huge quad lying on its
 * plane and clipping it against every other plane. This is robust and gives
 * vertices already ordered counter-clockwise when seen from outside.
 */

/** Distance tolerance for "on the plane" decisions. */
const EPS = 1e-3;
/** Half-extent of the starting quad. */
const QUAD_HALF_SIZE = 1 << 20;
/** A vertex farther than this from the origin means the brush is not closed. */
const UNBOUNDED_LIMIT = 1 << 18;

/** A plane: points p with dot(normal, p) === dist. Normal points outward. */
export interface Plane {
  normal: Vec3;
  dist: number;
}

export interface Bounds {
  min: Vec3;
  max: Vec3;
}

export type BrushProblemCode =
  | "too-few-faces"
  | "degenerate-plane"
  | "duplicate-plane"
  | "empty-face"
  | "unbounded";

export interface BrushProblem {
  code: BrushProblemCode;
  faceId?: string;
  message: string;
}

export interface FaceGeometry {
  faceId: string;
  /** Null if the three points are collinear. */
  plane: Plane | null;
  /** Polygon corners, counter-clockwise seen from outside. Empty if none. */
  vertices: Vec3[];
}

export interface BrushGeometry {
  faces: FaceGeometry[];
  /** All distinct corner points of the brush. */
  vertices: Vec3[];
  bounds: Bounds | null;
  problems: BrushProblem[];
  /** True when the brush is a closed, convex solid with no problems. */
  valid: boolean;
}

/**
 * Plane through three points as TrenchBroom/Quake read them: the outward
 * normal is cross(p2 - p0, p1 - p0). Returns null for collinear points.
 */
export function planeFromPoints(p0: Vec3, p1: Vec3, p2: Vec3): Plane | null {
  const n = cross(sub(p2, p0), sub(p1, p0));
  if (length(n) < 1e-9) return null;
  const normal = normalize(n);
  return { normal, dist: dot(normal, p0) };
}

export function facePlane(face: Face): Plane | null {
  return planeFromPoints(face.points[0], face.points[1], face.points[2]);
}

function snap(x: number): number {
  const r = Math.round(x);
  return Math.abs(x - r) < 1e-7 ? r : x;
}

function snapVec(v: Vec3): Vec3 {
  return [snap(v[0]), snap(v[1]), snap(v[2])];
}

function bigQuad(plane: Plane): Vec3[] {
  const { normal: n } = plane;
  // Pick the world axis least aligned with the normal to build a basis.
  const ax = Math.abs(n[0]);
  const ay = Math.abs(n[1]);
  const az = Math.abs(n[2]);
  const helper: Vec3 = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  const u = normalize(cross(n, helper));
  const v = cross(n, u);
  const center = scale(n, plane.dist);
  const s = QUAD_HALF_SIZE;
  const corner = (su: number, sv: number): Vec3 => [
    center[0] + u[0] * su * s + v[0] * sv * s,
    center[1] + u[1] * su * s + v[1] * sv * s,
    center[2] + u[2] * su * s + v[2] * sv * s,
  ];
  // u x v === n, so this order is counter-clockwise seen from the normal side.
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}

function dedupe(poly: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (!last || length(sub(p, last)) > 1e-4) out.push(p);
  }
  while (out.length > 1 && length(sub(out[0]!, out[out.length - 1]!)) <= 1e-4) out.pop();
  return out;
}

/** Keeps the part of `poly` on the inside of the plane (dot(n,p) <= d). */
function clip(poly: Vec3[], plane: Plane): Vec3[] {
  const dists = poly.map((p) => dot(plane.normal, p) - plane.dist);
  const out: Vec3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    const a = poly[i]!;
    const b = poly[j]!;
    const da = dists[i]!;
    const db = dists[j]!;
    const aIn = da <= EPS;
    const bIn = db <= EPS;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const t = Math.min(1, Math.max(0, da / (da - db)));
      out.push(lerp(a, b, t));
    }
  }
  return dedupe(out);
}

export function computeBrushGeometry(brush: Brush): BrushGeometry {
  const problems: BrushProblem[] = [];
  const planes = brush.faces.map((f) => facePlane(f));

  brush.faces.forEach((f, i) => {
    if (!planes[i]) {
      problems.push({
        code: "degenerate-plane",
        faceId: f.id,
        message: "Face points are collinear, so they do not define a plane.",
      });
    }
  });

  const usable = planes.filter((p): p is Plane => p !== null).length;
  if (usable < 4) {
    problems.push({
      code: "too-few-faces",
      message: `A solid needs at least 4 faces, found ${usable} usable.`,
    });
  }

  // Duplicate planes (same orientation and position).
  for (let i = 0; i < planes.length; i++) {
    const pi = planes[i];
    if (!pi) continue;
    for (let j = 0; j < i; j++) {
      const pj = planes[j];
      if (pj && dot(pi.normal, pj.normal) > 1 - 1e-9 && Math.abs(pi.dist - pj.dist) < EPS) {
        problems.push({
          code: "duplicate-plane",
          faceId: brush.faces[i]!.id,
          message: "Two faces lie on the same plane.",
        });
        break;
      }
    }
  }

  const faces: FaceGeometry[] = brush.faces.map((face, i) => {
    const plane = planes[i] ?? null;
    if (!plane) return { faceId: face.id, plane: null, vertices: [] };

    let poly = bigQuad(plane);
    for (let j = 0; j < planes.length && poly.length >= 3; j++) {
      const other = planes[j];
      if (j === i || !other) continue;
      poly = clip(poly, other);
    }

    if (poly.length < 3) {
      problems.push({
        code: "empty-face",
        faceId: face.id,
        message: "Face does not touch the solid (it is redundant or the brush is empty).",
      });
      return { faceId: face.id, plane, vertices: [] };
    }
    return { faceId: face.id, plane, vertices: poly.map(snapVec) };
  });

  // Collect unique vertices and bounds.
  const seen = new Set<string>();
  const vertices: Vec3[] = [];
  let min: Vec3 | null = null;
  let max: Vec3 | null = null;
  let unbounded = false;
  for (const f of faces) {
    for (const v of f.vertices) {
      if (Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])) > UNBOUNDED_LIMIT) {
        unbounded = true;
      }
      const key = `${v[0].toFixed(4)},${v[1].toFixed(4)},${v[2].toFixed(4)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      vertices.push(v);
      min = min
        ? [Math.min(min[0], v[0]), Math.min(min[1], v[1]), Math.min(min[2], v[2])]
        : [v[0], v[1], v[2]];
      max = max
        ? [Math.max(max[0], v[0]), Math.max(max[1], v[1]), Math.max(max[2], v[2])]
        : [v[0], v[1], v[2]];
    }
  }
  if (unbounded) {
    problems.push({ code: "unbounded", message: "The brush is not closed (it extends to infinity)." });
  }

  return {
    faces,
    vertices,
    bounds: min && max && !unbounded ? { min, max } : null,
    problems,
    valid: problems.length === 0,
  };
}

// ---------------------------------------------------------------------------
// Texture coordinates
// ---------------------------------------------------------------------------

/** Quake's six base projections: [face normal, u axis, v axis]. */
export const BASE_AXES: ReadonlyArray<readonly [Vec3, Vec3, Vec3]> = [
  [[0, 0, 1], [1, 0, 0], [0, -1, 0]], // floor
  [[0, 0, -1], [1, 0, 0], [0, -1, 0]], // ceiling
  [[1, 0, 0], [0, 1, 0], [0, 0, -1]], // west wall
  [[-1, 0, 0], [0, 1, 0], [0, 0, -1]], // east wall
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]], // south wall
  [[0, -1, 0], [1, 0, 0], [0, 0, -1]], // north wall
];

/**
 * Texture axes for the Standard (paraxial) format, following the classic
 * qbsp algorithm. The returned axes already include rotation and scale, so
 * `s = dot(point, u) + offsetX`.
 *
 * NOTE: verify against real TrenchBroom output once the viewer exists.
 */
export function paraxialAxes(
  normal: Vec3,
  rotation: number,
  scaleX: number,
  scaleY: number,
): { u: Vec3; v: Vec3 } {
  let best = 0;
  let bestDot = -Infinity;
  BASE_AXES.forEach(([n], i) => {
    const d = dot(normal, n);
    if (d - bestDot > 1e-6) {
      best = i;
      bestDot = d;
    }
  });
  const [, baseU, baseV] = BASE_AXES[best]!;
  const vecs: [number[], number[]] = [[...baseU], [...baseV]];

  const rad = (rotation * Math.PI) / 180;
  const sin = rotation === 0 ? 0 : Math.sin(rad);
  const cos = rotation === 0 ? 1 : Math.cos(rad);
  const sIdx = vecs[0][0] !== 0 ? 0 : vecs[0][1] !== 0 ? 1 : 2;
  const tIdx = vecs[1][0] !== 0 ? 0 : vecs[1][1] !== 0 ? 1 : 2;
  for (const vec of vecs) {
    const s = vec[sIdx]!;
    const t = vec[tIdx]!;
    vec[sIdx] = cos * s - sin * t;
    vec[tIdx] = sin * s + cos * t;
  }

  const sx = scaleX === 0 ? 1 : scaleX;
  const sy = scaleY === 0 ? 1 : scaleY;
  const clean = (x: number): number => (Math.abs(x) < 1e-12 ? 0 : x);
  return {
    u: [clean(vecs[0][0]! / sx), clean(vecs[0][1]! / sx), clean(vecs[0][2]! / sx)],
    v: [clean(vecs[1][0]! / sy), clean(vecs[1][1]! / sy), clean(vecs[1][2]! / sy)],
  };
}

export interface TextureSize {
  width: number;
  height: number;
}

/**
 * Texture coordinates of a point on a face, in texture-space units where
 * 1 equals one full repeat of the image. `v` follows the map's convention
 * (it grows downward on walls); renderers may need to flip it.
 */
export function faceTexCoords(face: Face, normal: Vec3, point: Vec3, size: TextureSize): [number, number] {
  let s: number;
  let t: number;
  if (face.uv.type === "valve") {
    const { uAxis, vAxis } = face.uv;
    const sx = face.scaleX === 0 ? 1 : face.scaleX;
    const sy = face.scaleY === 0 ? 1 : face.scaleY;
    s = (point[0] * uAxis.x + point[1] * uAxis.y + point[2] * uAxis.z) / sx + uAxis.offset;
    t = (point[0] * vAxis.x + point[1] * vAxis.y + point[2] * vAxis.z) / sy + vAxis.offset;
  } else {
    const { u, v } = paraxialAxes(normal, face.rotation, face.scaleX, face.scaleY);
    s = dot(point, u) + face.uv.offsetX;
    t = dot(point, v) + face.uv.offsetY;
  }
  return [s / size.width, t / size.height];
}
