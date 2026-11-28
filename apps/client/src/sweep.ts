// Sweep tool math, adapted from TrenchBroom's SweepToolUtils
// (Copyright (C) 2026 Jackson Palmer, Kristian Duske; GPLv3 or later).
//
// This program is free software: you can redistribute it and/or modify it
// under the terms of the GNU General Public License as published by the Free
// Software Foundation, either version 3 of the License, or (at your option)
// any later version. See LICENSE.
//
// Fills the gap between
// selected faces and a moved, turned and scaled copy of them (the destination
// cap) with a run of brushes, along a straight line, an arc or an S-bend.
type V3 = [number, number, number];
type Quat = [number, number, number, number]; // x y z w

export type SweepPath = "arc" | "straight" | "sbend";

export interface SweepSource {
  /** Each selected face's corners. */
  faces: V3[][];
  center: V3;
  /** Average outward normal of the faces (zero if they cancel out). */
  normal: V3;
}

export interface SweepTransform {
  translation: V3;
  /** Turn of the cap, as yaw (about Z), pitch (about Y) and roll (about X) in degrees. */
  angles: V3;
  /** Uniform scale of the cap. */
  scale: number;
}

export interface SweepParams {
  segments: number;
  iterations: number;
  path: SweepPath;
  snapToInteger: boolean;
}

export const identitySweep = (): SweepTransform => ({ translation: [0, 0, 0], angles: [0, 0, 0], scale: 1 });

// ---- small vector and quaternion helpers -------------------------------------------------

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
const EPS = 1e-9;

function quatAxisAngle(axis: V3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

function quatMul(a: Quat, b: Quat): Quat {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

function rotate(q: Quat, v: V3): V3 {
  const u: V3 = [q[0], q[1], q[2]];
  const t = mul(cross(u, v), 2);
  return add(add(v, mul(t, q[3])), cross(u, t));
}

/** The cap's rotation: yaw, then pitch, then roll, applied in the world frame. */
export function capRotation(angles: V3): Quat {
  const r = (d: number) => (d * Math.PI) / 180;
  const yaw = quatAxisAngle([0, 0, 1], r(angles[0]));
  const pitch = quatAxisAngle([0, 1, 0], r(angles[1]));
  const roll = quatAxisAngle([1, 0, 0], r(angles[2]));
  return quatMul(yaw, quatMul(pitch, roll));
}

/** Axis and angle (0..π, taking the shorter way round). */
function axisAngle(q: Quat): { axis: V3; angle: number } {
  let [x, y, z, w] = q;
  if (w < 0) [x, y, z, w] = [-x, -y, -z, -w];
  const angle = 2 * Math.acos(Math.min(1, w));
  const s = Math.sqrt(Math.max(0, 1 - w * w));
  if (angle < 1e-9 || s < 1e-9) return { axis: [0, 0, 1], angle: 0 };
  return { axis: [x / s, y / s, z / s], angle };
}

// ---- the sweep -----------------------------------------------------------------------------

export function sweepSource(faces: V3[][], normals: V3[]): SweepSource {
  const all = faces.flat();
  const lo: V3 = [Infinity, Infinity, Infinity];
  const hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const p of all) for (let i = 0; i < 3; i++) (lo[i] = Math.min(lo[i]!, p[i]!)), (hi[i] = Math.max(hi[i]!, p[i]!));
  const center = all.length ? (mul(add(lo, hi), 0.5) as V3) : ([0, 0, 0] as V3);
  let n: V3 = [0, 0, 0];
  for (const m of normals) n = add(n, m);
  const l = len(n);
  return { faces, center, normal: l > EPS ? mul(n, 1 / l) : [0, 0, 0] };
}

/** Center of the circle that turns the source center onto the cap's, in the plane across the axis. */
function arcPivot(src: SweepSource, tr: SweepTransform, axis: V3, theta: number): V3 | null {
  if (Math.abs(theta) < 1e-9) return null;
  const c0 = src.center;
  const c1 = add(c0, tr.translation);
  const rise = dot(sub(c1, c0), axis);
  const u1 = sub(c1, mul(axis, rise));
  const chord = sub(u1, c0);
  const chordLength = len(chord);
  if (chordLength < 1e-9) return null;
  let perp = cross(axis, chord);
  const pl = len(perp);
  if (pl < 1e-9) return null;
  perp = mul(perp, 1 / pl);
  const mid = mul(add(c0, u1), 0.5);
  const toCenter = chordLength / 2 / Math.tan(theta / 2);
  const turn = quatAxisAngle(axis, theta);
  let best = mid;
  let bestError = Infinity;
  for (const sign of [1, -1]) {
    const pivot = add(mid, mul(perp, toCenter * sign));
    const mapped = add(pivot, rotate(turn, sub(c0, pivot)));
    const e = len(sub(mapped, u1));
    if (e < bestError) {
      bestError = e;
      best = pivot;
    }
  }
  return best;
}

/** Maps a point of the source faces to station `t` (0 = the faces, 1 = the cap) of one run. */
export function stationMapper(src: SweepSource, tr: SweepTransform, params: SweepParams): (p: V3, t: number) => V3 {
  const { axis, angle } = axisAngle(capRotation(tr.angles));
  const pivot = params.path === "arc" ? arcPivot(src, tr, axis, angle) : null;
  const c0 = src.center;
  return (p, t) => {
    const f = 1 + (tr.scale - 1) * t;
    const scaled = add(c0, mul(sub(p, c0), f));
    const q = quatAxisAngle(axis, angle * t);
    if (pivot) {
      const rise = dot(tr.translation, axis);
      return add(add(pivot, rotate(q, sub(scaled, pivot))), mul(axis, rise * t));
    }
    const turned = add(c0, rotate(q, sub(scaled, c0)));
    if (params.path === "sbend" && len(src.normal) > EPS) {
      const chord = len(tr.translation);
      const start = mul(src.normal, chord);
      const end = mul(rotate(quatAxisAngle(axis, angle), src.normal), chord);
      const t2 = t * t;
      const t3 = t2 * t;
      return add(turned, add(add(mul(start, t3 - 2 * t2 + t), mul(tr.translation, -2 * t3 + 3 * t2)), mul(end, t3 - t2)));
    }
    return add(turned, mul(tr.translation, t));
  };
}

/** Whether the cap sits exactly on the faces (nothing to sweep). */
export const isNoOp = (tr: SweepTransform): boolean =>
  len(tr.translation) < 1e-9 && tr.angles.every((a) => Math.abs(a % 360) < 1e-9) && Math.abs(tr.scale - 1) < 1e-9;

/**
 * Corner points of each brush of the sweep: for every face, iteration and
 * segment, the face at the segment's start and end stations. Build each brush
 * as the convex hull of its points.
 */
export function sweepBrushPoints(src: SweepSource, tr: SweepTransform, params: SweepParams): V3[][] {
  const station = stationMapper(src, tr, params);
  const N = Math.max(1, Math.floor(params.segments));
  const R = Math.max(1, Math.floor(params.iterations));
  // Iteration r continues from the previous cap: apply the whole run r times first.
  const at = (v: V3, r: number, s: number): V3 => {
    let p = station(v, s / N);
    for (let k = 0; k < r; k++) p = station(p, 1);
    const exact = r === 0 && s === 0; // the source face itself stays exact
    return params.snapToInteger && !exact ? (p.map((x) => Math.round(x)) as V3) : p;
  };
  const out: V3[][] = [];
  for (const face of src.faces) {
    for (let r = 0; r < R; r++) {
      for (let s = 0; s < N; s++) out.push(face.flatMap((v) => [at(v, r, s), at(v, r, s + 1)]));
    }
  }
  return out;
}

/** The cap's outline for each face (where the last station lands). */
export function capOutlines(src: SweepSource, tr: SweepTransform, params: SweepParams): V3[][] {
  const station = stationMapper(src, tr, params);
  const R = Math.max(1, Math.floor(params.iterations));
  return src.faces.map((f) =>
    f.map((v) => {
      let p = v;
      for (let r = 0; r < R; r++) p = station(p, 1);
      return p;
    }),
  );
}
