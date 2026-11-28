import { facePlane, paraxialAxes } from "./geometry";
import type { Brush, Face, ValveUV, Vec3 } from "./types";
import { cross, dot, length, normalize, sub } from "./vec";

/**
 * Affine transforms of brushes (rotate, flip, scale, shear, move), with
 * TrenchBroom-style texture lock: the texture stays glued to the surface.
 *
 * A transform maps p to m·p + t, with `m` a 3x3 matrix in row-major order.
 */

export type Mat3 = [number, number, number, number, number, number, number, number, number];

export interface Affine {
  m: Mat3;
  t: Vec3;
}

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function mulMat3Vec(m: Mat3, p: Vec3): Vec3 {
  return [m[0] * p[0] + m[1] * p[1] + m[2] * p[2], m[3] * p[0] + m[4] * p[1] + m[5] * p[2], m[6] * p[0] + m[7] * p[1] + m[8] * p[2]];
}

export function applyAffine(a: Affine, p: Vec3): Vec3 {
  const q = mulMat3Vec(a.m, p);
  return [q[0] + a.t[0], q[1] + a.t[1], q[2] + a.t[2]];
}

export function det3(m: Mat3): number {
  return m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
}

/** Inverse-transpose, used to carry texture axes through a transform. */
export function inverseTranspose3(m: Mat3): Mat3 | null {
  const d = det3(m);
  if (Math.abs(d) < 1e-12) return null;
  const i = 1 / d;
  // Cofactor matrix divided by the determinant is the inverse-transpose.
  return [
    (m[4] * m[8] - m[5] * m[7]) * i,
    -(m[3] * m[8] - m[5] * m[6]) * i,
    (m[3] * m[7] - m[4] * m[6]) * i,
    -(m[1] * m[8] - m[2] * m[7]) * i,
    (m[0] * m[8] - m[2] * m[6]) * i,
    -(m[0] * m[7] - m[1] * m[6]) * i,
    (m[1] * m[5] - m[2] * m[4]) * i,
    -(m[0] * m[5] - m[2] * m[3]) * i,
    (m[0] * m[4] - m[1] * m[3]) * i,
  ];
}

/** Rounds values that are within float noise of a "nice" number. */
export function clean(x: number): number {
  const r = Math.round(x * 1e6) / 1e6;
  return Math.abs(r) < 1e-9 ? 0 : r;
}

const cleanVec = (v: Vec3): Vec3 => [clean(v[0]), clean(v[1]), clean(v[2])];

/** Rotation about a world axis (0 = X, 1 = Y, 2 = Z) by `degrees`, counter-clockwise looking down the axis. */
export function rotationMatrix(axis: 0 | 1 | 2, degrees: number): Mat3 {
  const r = (degrees * Math.PI) / 180;
  // Exact values for right angles so integer brushes stay integer.
  const exact = (x: number): number => (Math.abs(x - Math.round(x)) < 1e-12 ? Math.round(x) : x);
  const c = exact(Math.cos(r));
  const s = exact(Math.sin(r));
  if (axis === 0) return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 1) return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

/** Rotation about an arbitrary unit axis (Rodrigues). */
export function rotationAboutAxis(axis: Vec3, degrees: number): Mat3 {
  const [x, y, z] = normalize(axis);
  const r = (degrees * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const k = 1 - c;
  return [
    c + x * x * k, x * y * k - z * s, x * z * k + y * s,
    y * x * k + z * s, c + y * y * k, y * z * k - x * s,
    z * x * k - y * s, z * y * k + x * s, c + z * z * k,
  ];
}

export const scaleMatrix = (s: Vec3): Mat3 => [s[0], 0, 0, 0, s[1], 0, 0, 0, s[2]];

/** Mirror along one world axis. */
export function flipMatrix(axis: 0 | 1 | 2): Mat3 {
  const s: Vec3 = [1, 1, 1];
  s[axis] = -1;
  return scaleMatrix(s);
}

/** Shear: moving along `axis` in proportion to the coordinate along `by`. */
export function shearMatrix(axis: 0 | 1 | 2, by: 0 | 1 | 2, factor: number): Mat3 {
  const m: Mat3 = [...IDENTITY];
  m[axis * 3 + by] = factor;
  return m;
}

/** The same linear map, applied about `center` instead of the origin. */
export function about(center: Vec3, m: Mat3): Affine {
  const mc = mulMat3Vec(m, center);
  return { m, t: [center[0] - mc[0], center[1] - mc[1], center[2] - mc[2]] };
}

export const translation = (t: Vec3): Affine => ({ m: [...IDENTITY], t });

function transformValveUV(uv: ValveUV, face: Face, a: Affine): { uv: ValveUV; scaleX: number; scaleY: number } | null {
  const it = inverseTranspose3(a.m);
  if (!it) return null;
  const sx = face.scaleX === 0 ? 1 : face.scaleX;
  const sy = face.scaleY === 0 ? 1 : face.scaleY;
  const axis = (ax: ValveUV["uAxis"], s: number) => {
    // s(p) = dot(p, u)/s + o must hold at p' = m p + t: use w = M^-T u.
    const w = mulMat3Vec(it, [ax.x, ax.y, ax.z]);
    const len = length(w);
    const dir = len === 0 ? [ax.x, ax.y, ax.z] : [w[0] / len, w[1] / len, w[2] / len];
    const newScale = len === 0 ? s : s / len;
    const offset = ax.offset - dot(a.t, w) / s;
    return { ax: { x: clean(dir[0]!), y: clean(dir[1]!), z: clean(dir[2]!), offset: clean(offset) }, scale: clean(newScale) };
  };
  const u = axis(uv.uAxis, sx);
  const v = axis(uv.vAxis, sy);
  return { uv: { type: "valve", uAxis: u.ax, vAxis: v.ax }, scaleX: u.scale, scaleY: v.scale };
}

/**
 * Transforms a face. A mirroring transform reverses the point order so the
 * face still points outward. With `textureLock`, Valve faces keep their
 * texture fixed to the surface exactly; Standard faces only for pure moves
 * (their paraxial mapping cannot follow rotations in general).
 */
export function transformFace(face: Face, a: Affine, textureLock: boolean): Face {
  let points = face.points.map((p) => cleanVec(applyAffine(a, p))) as Face["points"];
  if (det3(a.m) < 0) points = [points[0], points[2], points[1]];
  const out: Face = { ...face, points };
  if (!textureLock) return out;
  if (face.uv.type === "valve") {
    const t = transformValveUV(face.uv, face, a);
    if (t) {
      out.uv = t.uv;
      out.scaleX = t.scaleX;
      out.scaleY = t.scaleY;
    }
  } else if (a.m.every((x, i) => x === IDENTITY[i])) {
    const plane = facePlane(face);
    if (plane) {
      const { u, v } = paraxialAxes(plane.normal, face.rotation, face.scaleX, face.scaleY);
      out.uv = { type: "standard", offsetX: clean(face.uv.offsetX - dot(a.t, u)), offsetY: clean(face.uv.offsetY - dot(a.t, v)) };
    }
  }
  return out;
}

/** Transforms a brush (ids are kept). */
export function transformBrush(brush: Brush, a: Affine, textureLock = true): Brush {
  return { ...brush, faces: brush.faces.map((f) => transformFace(f, a, textureLock)) };
}

/** Normal of the plane through three points, as `.map` files define it (outward). */
export function pointsNormal(p: [Vec3, Vec3, Vec3]): Vec3 {
  return normalize(cross(sub(p[2], p[0]), sub(p[1], p[0])));
}
