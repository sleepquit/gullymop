import { computeBrushGeometry, facePlane, type Bounds, type Plane } from "./geometry";
import { clean } from "./transform";
import type { Brush, Face, MapFormat, Vec3 } from "./types";
import { add, cross, dot, length, normalize, scale, sub } from "./vec";

/**
 * Brush shaping on top of the plane representation: clipping, convex hulls
 * (for vertex editing and convex merge), CSG intersect, subtract and hollow,
 * and moving single faces (extrusion). Every result goes through
 * computeBrushGeometry, and faces that no longer touch the solid are dropped,
 * so what comes out is always a valid convex brush (or nothing).
 *
 * Texturing follows TrenchBroom: a new face that lies on the plane of an
 * existing face takes that face's texture and alignment; otherwise it takes
 * the fallback texture (the current material) with a fresh alignment.
 */

const EPS = 1e-3;
const defaultId = (): string => globalThis.crypto.randomUUID();
type IdFactory = () => string;

const cleanVec = (v: Vec3): Vec3 => [clean(v[0]), clean(v[1]), clean(v[2])];

/** Quake's base axes; the one closest to the normal gives a fresh "paraxial" alignment. */
const BASE: ReadonlyArray<readonly [Vec3, Vec3, Vec3]> = [
  [[0, 0, 1], [1, 0, 0], [0, -1, 0]],
  [[0, 0, -1], [1, 0, 0], [0, -1, 0]],
  [[1, 0, 0], [0, 1, 0], [0, 0, -1]],
  [[-1, 0, 0], [0, 1, 0], [0, 0, -1]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, -1]],
];

export function paraxialBase(normal: Vec3): { u: Vec3; v: Vec3 } {
  let best = 0;
  let bestDot = -Infinity;
  BASE.forEach(([n], i) => {
    const d = dot(normal, n);
    if (d - bestDot > 1e-6) {
      best = i;
      bestDot = d;
    }
  });
  return { u: [...BASE[best]![1]], v: [...BASE[best]![2]] };
}

/** A face with fresh (reset) texture alignment for the given orientation. */
export function freshFace(points: [Vec3, Vec3, Vec3], texture: string, format: MapFormat, newId: IdFactory = defaultId): Face {
  const n = normalize(cross(sub(points[2], points[0]), sub(points[1], points[0])));
  const { u, v } = paraxialBase(n);
  return {
    id: newId(),
    points,
    texture,
    uv:
      format === "valve"
        ? { type: "valve", uAxis: { x: u[0], y: u[1], z: u[2], offset: 0 }, vAxis: { x: v[0], y: v[1], z: v[2], offset: 0 } }
        : { type: "standard", offsetX: 0, offsetY: 0 },
    rotation: 0,
    scaleX: 1,
    scaleY: 1,
  };
}

const samePlane = (a: Plane, b: Plane): boolean => dot(a.normal, b.normal) > 1 - 1e-6 && Math.abs(a.dist - b.dist) < EPS;

/** Texture and alignment for a face on `plane`: copied from a template on the same plane, else fresh. */
function dressFace(points: [Vec3, Vec3, Vec3], templates: Face[], fallback: string, format: MapFormat, newId: IdFactory): Face {
  const plane = planeOf(points);
  if (plane) {
    for (const t of templates) {
      const tp = facePlane(t);
      if (tp && samePlane(tp, plane)) return { ...structuredClone(t), id: newId(), points };
    }
  }
  return freshFace(points, fallback, format, newId);
}

function planeOf(points: [Vec3, Vec3, Vec3]): Plane | null {
  const n = cross(sub(points[2], points[0]), sub(points[1], points[0]));
  if (length(n) < 1e-9) return null;
  const normal = normalize(n);
  return { normal, dist: dot(normal, points[0]) };
}

/** Drops faces that do not touch the solid. Returns null if the brush is not a valid solid. */
export function tidyBrush(brush: Brush): Brush | null {
  const g = computeBrushGeometry(brush);
  const faces = brush.faces.filter((_, i) => g.faces[i]!.vertices.length >= 3);
  if (faces.length < 4) return null;
  const tidy = { ...brush, faces };
  const g2 = computeBrushGeometry(tidy);
  if (!g2.valid || !g2.bounds) return null;
  const b = g2.bounds;
  if (b.max[0] - b.min[0] < EPS || b.max[1] - b.min[1] < EPS || b.max[2] - b.min[2] < EPS) return null;
  return tidy;
}

/** Three points on a plane, oriented so the plane faces `normal`, taken from a convex polygon (CCW from outside). */
function orientedTriple(poly: Vec3[]): [Vec3, Vec3, Vec3] | null {
  let best: [Vec3, Vec3, Vec3] | null = null;
  let bestArea = 1e-6;
  const n = poly.length;
  for (let j = 1; j < n - 1; j++) {
    for (let k = j + 1; k < n; k++) {
      const a = length(cross(sub(poly[j]!, poly[0]!), sub(poly[k]!, poly[0]!)));
      if (a > bestArea) {
        bestArea = a;
        // CCW a, b, c from outside: .map order is a, c, b.
        best = [poly[0]!, poly[k]!, poly[j]!];
      }
    }
  }
  return best;
}

/** The brush's faces as polygons with their planes (for callers that need both). */
export function facePolygons(brush: Brush): Array<{ face: Face; plane: Plane; vertices: Vec3[] }> {
  const g = computeBrushGeometry(brush);
  const out: Array<{ face: Face; plane: Plane; vertices: Vec3[] }> = [];
  g.faces.forEach((fg, i) => {
    if (fg.plane && fg.vertices.length >= 3) out.push({ face: brush.faces[i]!, plane: fg.plane, vertices: fg.vertices });
  });
  return out;
}

// ---- convex hull ---------------------------------------------------------------

/** Removes near-duplicate points. */
function uniquePoints(points: Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of points) if (!out.some((q) => length(sub(p, q)) < EPS)) out.push(p);
  return out;
}

/**
 * Faces (as polygons, CCW from outside) of the convex hull of `points`.
 * Brute force over triples; brushes have few vertices, so this stays fast
 * and is easy to trust.
 */
export function convexHull(input: Vec3[]): Array<{ plane: Plane; polygon: Vec3[] }> {
  const points = uniquePoints(input);
  const n = points.length;
  const planes: Plane[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        const nrm = cross(sub(points[j]!, points[i]!), sub(points[k]!, points[i]!));
        const len = length(nrm);
        if (len < 1e-6) continue;
        let normal = scale(nrm, 1 / len);
        let dist = dot(normal, points[i]!);
        let above = 0;
        let below = 0;
        for (const p of points) {
          const d = dot(normal, p) - dist;
          if (d > EPS) above++;
          else if (d < -EPS) below++;
          if (above && below) break;
        }
        if (above && below) continue;
        if (above) {
          normal = scale(normal, -1);
          dist = -dist;
        }
        if (!planes.some((p) => samePlane(p, { normal, dist }))) planes.push({ normal, dist });
      }
    }
  }
  return planes.map((plane) => {
    const on = points.filter((p) => Math.abs(dot(plane.normal, p) - plane.dist) <= EPS);
    const c = scale(on.reduce((s, p) => add(s, p), [0, 0, 0] as Vec3), 1 / on.length);
    const helper: Vec3 = Math.abs(plane.normal[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = normalize(cross(plane.normal, helper));
    const v = cross(plane.normal, u);
    // atan2(v, u) with u x v = n sorts counter-clockwise seen from outside.
    const polygon = on
      .map((p) => ({ p, a: Math.atan2(dot(sub(p, c), v), dot(sub(p, c), u)) }))
      .sort((x, y) => x.a - y.a)
      .map((x) => x.p);
    return { plane, polygon };
  });
}

/** A brush that is the convex hull of `points`, textured from `templates` where planes match. */
export function brushFromPoints(
  points: Vec3[],
  templates: Face[],
  fallback: string,
  format: MapFormat,
  options: { id?: string; newId?: IdFactory; nearestTexture?: boolean } = {},
): Brush | null {
  const newId = options.newId ?? defaultId;
  const hull = convexHull(points.map(cleanVec));
  const faces: Face[] = [];
  for (const { plane, polygon } of hull) {
    const triple = orientedTriple(polygon);
    if (!triple) continue;
    let face = dressFace(triple, templates, fallback, format, newId);
    if (options.nearestTexture && face.texture === fallback && templates.length > 0) {
      // Vertex editing: keep the texture of the face that pointed the most the same way.
      let best = templates[0]!;
      let bestDot = -Infinity;
      for (const t of templates) {
        const tp = facePlane(t);
        if (tp && dot(tp.normal, plane.normal) > bestDot) {
          bestDot = dot(tp.normal, plane.normal);
          best = t;
        }
      }
      face = bestDot > 0.98 ? { ...structuredClone(best), id: face.id, points: triple } : { ...face, texture: best.texture };
    }
    faces.push(face);
  }
  return tidyBrush({ kind: "brush", id: options.id ?? newId(), faces });
}

/** Distinct corners of a brush. */
export function brushVertices(brush: Brush): Vec3[] {
  return computeBrushGeometry(brush).vertices;
}

// ---- clipping and CSG ----------------------------------------------------------------

/**
 * Keeps the part of `brush` behind the plane through `points` (the side its
 * normal points away from), adding the plane as a new face. Returns null if
 * nothing is left; the brush unchanged if the plane misses it.
 */
export function clipBrush(brush: Brush, points: [Vec3, Vec3, Vec3], fallback: string, format: MapFormat, newId: IdFactory = defaultId): Brush | null {
  if (!planeOf(points)) return brush;
  const face = dressFace(points, brush.faces, fallback, format, newId);
  return tidyBrush({ ...brush, faces: [...brush.faces, face] });
}

/** The three points in reverse order: the same plane facing the other way. */
export const flipPoints = (p: [Vec3, Vec3, Vec3]): [Vec3, Vec3, Vec3] => [p[0], p[2], p[1]];

/** The volume all brushes share, or null if they do not overlap. */
export function intersectBrushes(brushes: Brush[], options: { id?: string; newId?: IdFactory } = {}): Brush | null {
  const newId = options.newId ?? defaultId;
  const faces = brushes.flatMap((b) => b.faces.map((f) => ({ ...structuredClone(f), id: newId() })));
  // Drop exact duplicates of a plane (shared faces).
  const unique: Face[] = [];
  for (const f of faces) {
    const p = facePlane(f);
    if (p && unique.some((u) => {
      const q = facePlane(u);
      return q !== null && samePlane(p, q);
    })) continue;
    unique.push(f);
  }
  return tidyBrush({ kind: "brush", id: options.id ?? newId(), faces: unique });
}

/**
 * `minuend` minus `subtrahend`, as convex pieces (TrenchBroom's CSG
 * subtract). Pieces touching a face of the subtrahend take its texture.
 * Returns [minuend] untouched if they do not overlap.
 */
export function subtractBrush(minuend: Brush, subtrahend: Brush, newId: IdFactory = defaultId): Brush[] {
  if (!intersectBrushes([minuend, subtrahend], { newId })) return [minuend];
  const pieces: Brush[] = [];
  let rest: Brush | null = minuend;
  for (const { face } of facePolygons(subtrahend)) {
    if (!rest) break;
    const outside: Face = { ...structuredClone(face), id: newId(), points: flipPoints(face.points) };
    const piece = tidyBrush({ kind: "brush", id: newId(), faces: [...rest.faces.map((f) => ({ ...f, id: newId() })), outside] });
    if (piece) pieces.push(piece);
    rest = tidyBrush({ ...rest, faces: [...rest.faces, { ...structuredClone(face), id: newId() }] });
  }
  return pieces;
}

/** Moves every face plane inward by `thickness`, or null if the brush would vanish. */
export function shrinkBrush(brush: Brush, thickness: number, newId: IdFactory = defaultId): Brush | null {
  const faces = brush.faces.map((f) => {
    const p = facePlane(f);
    if (!p) return f;
    const d = scale(p.normal, -thickness);
    return { ...f, id: newId(), points: f.points.map((q) => add(q, d)) as Face["points"] };
  });
  return tidyBrush({ kind: "brush", id: newId(), faces });
}

/** TrenchBroom's CSG hollow: walls of the given thickness around the brush's inside. */
export function hollowBrush(brush: Brush, thickness: number, newId: IdFactory = defaultId): Brush[] | null {
  const inner = shrinkBrush(brush, thickness, newId);
  if (!inner) return null;
  return subtractBrush(brush, inner, newId);
}

// ---- moving faces and vertices -----------------------------------------------------

/**
 * Moves one face along its normal by `distance` (TrenchBroom's extrude).
 * Refuses (null) if that would make any face disappear.
 */
export function moveFace(brush: Brush, faceId: string, distance: number): Brush | null {
  const face = brush.faces.find((f) => f.id === faceId);
  const plane = face ? facePlane(face) : null;
  if (!face || !plane) return null;
  const d = scale(plane.normal, distance);
  const moved: Brush = {
    ...brush,
    faces: brush.faces.map((f) => (f.id === faceId ? { ...f, points: f.points.map((p) => cleanVec(add(p, d))) as Face["points"] } : f)),
  };
  const g = computeBrushGeometry(moved);
  if (!g.valid || g.faces.some((f) => f.vertices.length < 3)) return null;
  return moved;
}

/**
 * Moves corners of a brush (TrenchBroom's vertex tool) and rebuilds it as
 * the hull of the new corners. Refuses (null) if a moved corner would end up
 * inside the brush, or the result is not a solid.
 */
export function moveVertices(brush: Brush, moves: Array<{ from: Vec3; to: Vec3 }>, fallback: string, format: MapFormat): Brush | null {
  const corners = brushVertices(brush);
  const next = corners.map((c) => {
    const m = moves.find((mv) => length(sub(mv.from, c)) < EPS);
    return m ? m.to : c;
  });
  const result = brushFromPoints(next, brush.faces, fallback, format, { id: brush.id, nearestTexture: true });
  if (!result) return null;
  const after = brushVertices(result);
  for (const m of moves) if (!after.some((v) => length(sub(v, m.to)) < EPS)) return null;
  return result;
}

/** Bounds of a set of brushes. */
export function brushesBounds(brushes: Brush[]): Bounds | null {
  let out: Bounds | null = null;
  for (const b of brushes) {
    const g = computeBrushGeometry(b).bounds;
    if (!g) continue;
    out = out
      ? { min: [Math.min(out.min[0], g.min[0]), Math.min(out.min[1], g.min[1]), Math.min(out.min[2], g.min[2])], max: [Math.max(out.max[0], g.max[0]), Math.max(out.max[1], g.max[1]), Math.max(out.max[2], g.max[2])] }
      : { min: [...g.min], max: [...g.max] };
  }
  return out;
}
