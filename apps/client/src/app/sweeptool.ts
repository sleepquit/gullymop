// Sweep tool (Y): fills the gap between the selected faces and a destination
// cap you move, turn and scale, with a run of brushes. See ../sweep.ts.
import { LOCAL_ORIGIN, addBrush } from "@gullymop/doc";
import { brushFromPoints, facePolygons, type Brush, type Vec3 } from "@gullymop/mapcore";
import { capOutlines, identitySweep, isNoOp, sweepBrushPoints, sweepSource, type SweepParams, type SweepSource } from "../sweep";
import { VIEW_AXES, snap, type PaneKind, type View2D } from "../views";
import { setSelection, viewer } from "./controller";
import { editable, newBrushTexture, step } from "./edit";
import { targetFaces } from "./faces";
import * as S from "./store";

const PREVIEW_COLOR = 0x7ee0c3;
const CAP_COLOR = 0xffd43b;

interface Source {
  sweep: SweepSource;
  /** The entity each face's brush belongs to, in face order. */
  parents: string[];
}

export function currentSource(): Source | null {
  const doc = S.currentDoc.value;
  if (!doc || S.faceSelection.value.size === 0) return null;
  const faces = targetFaces();
  if (faces.length === 0) return null;
  const parentOf = new Map<string, string>();
  for (const e of doc.entities) for (const p of e.primitives) parentOf.set(p.id, e.id);
  return {
    sweep: sweepSource(
      faces.map((f) => f.polygon),
      faces.map((f) => f.plane.normal),
    ),
    parents: faces.map((f) => parentOf.get(f.brushId) ?? doc.entities[0]!.id),
  };
}

/** The brushes the sweep would make, with the entity each goes into. */
export function sweepResult(): Array<{ entityId: string; brush: Brush }> {
  const doc = S.currentDoc.value;
  const src = currentSource();
  const tr = S.sweepTransform.value;
  if (!doc || !src || isNoOp(tr)) return [];
  const params = S.sweepParams.value;
  const perFace = Math.max(1, Math.floor(params.segments)) * Math.max(1, Math.floor(params.iterations));
  const texture = newBrushTexture();
  const out: Array<{ entityId: string; brush: Brush }> = [];
  sweepBrushPoints(src.sweep, tr, params).forEach((pts, i) => {
    const brush = brushFromPoints(pts, [], texture, doc.format);
    if (brush) out.push({ entityId: src.parents[Math.floor(i / perFace)]!, brush });
  });
  return out;
}

function brushEdges(b: Brush): Vec3[] {
  const segs: Vec3[] = [];
  for (const { vertices: f } of facePolygons(b)) for (let i = 0; i < f.length; i++) segs.push(f[i]!, f[(i + 1) % f.length]!);
  return segs;
}

export function refreshSweepOverlay(): void {
  const src = currentSource();
  if (!src) {
    viewer.setLines("tool-lines", [], 0);
    viewer.setLines("tool-lines-2", [], 0);
    viewer.setHandles("tool-handles", [], 0);
    return;
  }
  const tr = S.sweepTransform.value;
  viewer.setLines("tool-lines", sweepResult().flatMap((r) => brushEdges(r.brush)), PREVIEW_COLOR);
  const caps = capOutlines(src.sweep, tr, S.sweepParams.value);
  viewer.setLines("tool-lines-2", caps.flatMap((c) => c.flatMap((p, i) => [p, c[(i + 1) % c.length]!])), CAP_COLOR);
  const c = src.sweep.center;
  viewer.setHandles("tool-handles", [[c[0] + tr.translation[0], c[1] + tr.translation[1], c[2] + tr.translation[2]]], CAP_COLOR);
  drawGizmo();
}

// ---- the 3D handle: three axis arrows and a ring for turning ---------------------------------------

const AXIS_COLORS = [0xff6b6b, 0x69db7c, 0x4dabf7] as const;
const RING_STEPS = 48;
export const GIZMO_KEYS = ["sweep-gizmo-0", "sweep-gizmo-1", "sweep-gizmo-2", "sweep-gizmo-ring"] as const;

/** World length of the arrows: about a seventh of the distance to the camera, so it keeps its screen size. */
function gizmoSize(c: Vec3): number {
  const cam = viewer.cameraPosition();
  return Math.max(4, Math.hypot(c[0] - cam[0], c[1] - cam[1], c[2] - cam[2]) * 0.14);
}

function ringPoints(c: Vec3, r: number): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i < RING_STEPS; i++) {
    const a = (i / RING_STEPS) * Math.PI * 2;
    pts.push([c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r, c[2]]);
  }
  return pts;
}

function drawGizmo(): void {
  const c = capCenter();
  if (!c) {
    for (const k of GIZMO_KEYS) viewer.setLines(k, [], 0);
    return;
  }
  const len = gizmoSize(c);
  for (const i of [0, 1, 2] as const) {
    const tip: Vec3 = [...c];
    tip[i] += len;
    // A shaft with a small two-line head.
    const back: Vec3 = [...tip];
    back[i] -= len * 0.18;
    const side = i === 2 ? 0 : 2;
    const h1: Vec3 = [...back];
    const h2: Vec3 = [...back];
    h1[side] += len * 0.08;
    h2[side] -= len * 0.08;
    viewer.setLines(GIZMO_KEYS[i], [c, tip, tip, h1, tip, h2], AXIS_COLORS[i], false, true);
  }
  const ring = ringPoints(c, len * 0.75);
  viewer.setLines(GIZMO_KEYS[3], ring.flatMap((p, i) => [p, ring[(i + 1) % ring.length]!]), CAP_COLOR, false, true);
}

/** Refreshes the handle's size after the 3D camera moves. */
export function refreshSweepGizmo(): void {
  if (S.tool.value === "sweep") drawGizmo();
}

function distToSegment(px: number, py: number, a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
  return Math.hypot(px - (a[0] + dx * t), py - (a[1] + dy * t));
}

/** Which part of the 3D handle is under the pointer: an axis (0–2), the ring (3), or nothing. */
function gizmoPart(x: number, y: number): number | null {
  const c = capCenter();
  if (!c) return null;
  const sc = viewer.projectToScreen("3d", c);
  if (!sc) return null;
  const len = gizmoSize(c);
  let best: number | null = null;
  let bestD = 8;
  for (const i of [0, 1, 2] as const) {
    const tip: Vec3 = [...c];
    tip[i] += len;
    const st = viewer.projectToScreen("3d", tip);
    if (!st) continue;
    const d = distToSegment(x, y, sc, st);
    if (d < bestD) (bestD = d), (best = i);
  }
  const ring = ringPoints(c, len * 0.75).map((p) => viewer.projectToScreen("3d", p));
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (!a || !b) continue;
    const d = distToSegment(x, y, a, b);
    if (d < bestD) (bestD = d), (best = 3);
  }
  return best;
}

/** Point on a world line closest to the pointer ray. */
function closestOnAxis(x: number, y: number, through: Vec3, axis: 0 | 1 | 2): number | null {
  const ray = viewer.ray("3d", x, y);
  if (!ray) return null;
  const u: Vec3 = [0, 0, 0];
  u[axis] = 1;
  const v = ray.dir;
  const w: Vec3 = [through[0] - ray.origin[0], through[1] - ray.origin[1], through[2] - ray.origin[2]];
  const b = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const c = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const d = u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
  const e = v[0] * w[0] + v[1] * w[1] + v[2] * w[2];
  const denom = c - b * b; // |u| = 1
  if (Math.abs(denom) < 1e-6) return null;
  // Parameter along the axis line (through + s·u).
  return (b * e - c * d) / denom;
}

function angleOnRing(x: number, y: number, c: Vec3): number | null {
  const ray = viewer.ray("3d", x, y);
  if (!ray || Math.abs(ray.dir[2]) < 1e-4) return null;
  const t = (c[2] - ray.origin[2]) / ray.dir[2];
  if (t <= 0) return null;
  return (Math.atan2(ray.origin[1] + ray.dir[1] * t - c[1], ray.origin[0] + ray.dir[0] * t - c[0]) * 180) / Math.PI;
}

function setTransform(next: typeof S.sweepTransform.value): void {
  S.sweepTransform.value = next;
  refreshSweepOverlay();
}

export function setSweepParams(p: Partial<SweepParams>): void {
  S.sweepParams.value = { ...S.sweepParams.value, ...p };
  S.persist("sweepParams", S.sweepParams.value);
  refreshSweepOverlay();
}

export function resetCap(): void {
  setTransform(identitySweep());
}

/** Arrow and page keys: move the cap by one grid step. */
export function nudgeCap(dir: Vec3): void {
  const d = step();
  const t = S.sweepTransform.value;
  setTransform({ ...t, translation: [t.translation[0] + dir[0] * d, t.translation[1] + dir[1] * d, t.translation[2] + dir[2] * d] });
}

/** The 90° turn keys: turn the cap by 15° about that axis. */
export function turnCap(axis: 0 | 1 | 2, clockwise: boolean): void {
  const t = S.sweepTransform.value;
  const angles = [...t.angles] as Vec3;
  const i = axis === 2 ? 0 : axis === 1 ? 1 : 2; // yaw (Z), pitch (Y), roll (X)
  angles[i] = (angles[i] + (clockwise ? -15 : 15)) % 360;
  setTransform({ ...t, angles });
}

export function setCapAngles(angles: Vec3): void {
  setTransform({ ...S.sweepTransform.value, angles });
}

export function setCapScale(scale: number): void {
  if (Number.isFinite(scale) && scale > 0.01) setTransform({ ...S.sweepTransform.value, scale });
}

/** Enter: build the brushes, select them, and leave the tool. */
export function applySweep(): boolean {
  const session = S.session.value;
  if (!session || !editable()) return false;
  const result = sweepResult();
  if (result.length === 0) {
    S.notify("info", "Move the yellow cap away from the faces first (drag in a view, or use the arrow keys).");
    return true;
  }
  session.undo.stopCapturing();
  session.doc.transact(() => {
    for (const r of result) addBrush(session.doc, r.entityId, r.brush);
  }, LOCAL_ORIGIN);
  session.undo.stopCapturing();
  S.faceSelection.value = new Set();
  S.tool.value = null;
  S.sweepTransform.value = identitySweep();
  setSelection({ entities: new Set(), brushes: new Set(result.map((r) => r.brush.id)) });
  S.logMessage("info", `Swept ${result.length} brush${result.length === 1 ? "" : "es"}.`);
  return true;
}

// ---- dragging the cap ---------------------------------------------------------------------------

export interface CapDrag {
  kind: "sweep-cap";
  pane: PaneKind;
  start: Vec3;
  from: Vec3;
  vertical: boolean;
  /** Dragging one arrow of the 3D handle (0–2) or its ring (3). */
  part?: number;
  startS?: number;
  startAngle?: number;
  fromAngles?: Vec3;
}

function capCenter(): Vec3 | null {
  const src = currentSource();
  if (!src) return null;
  const c = src.sweep.center;
  const t = S.sweepTransform.value.translation;
  return [c[0] + t[0], c[1] + t[1], c[2] + t[2]];
}

function pointOnDragPlane(pane: PaneKind, x: number, y: number, through: Vec3, vertical: boolean): Vec3 | null {
  if (pane !== "3d") {
    const p = viewer.worldAt2D(pane as View2D, x, y);
    if (p) p[VIEW_AXES[pane as View2D].normal] = through[VIEW_AXES[pane as View2D].normal];
    return p;
  }
  const ray = viewer.ray("3d", x, y);
  if (!ray) return null;
  // Horizontal plane through the cap, or (Alt) an upright one facing the camera.
  let n: Vec3 = [0, 0, 1];
  if (vertical) {
    const l = Math.hypot(ray.dir[0], ray.dir[1]) || 1;
    n = [ray.dir[0] / l, ray.dir[1] / l, 0];
  }
  const denom = n[0] * ray.dir[0] + n[1] * ray.dir[1] + n[2] * ray.dir[2];
  if (Math.abs(denom) < 1e-4) return null;
  const t = (n[0] * (through[0] - ray.origin[0]) + n[1] * (through[1] - ray.origin[1]) + n[2] * (through[2] - ray.origin[2])) / denom;
  return [ray.origin[0] + ray.dir[0] * t, ray.origin[1] + ray.dir[1] * t, ray.origin[2] + ray.dir[2] * t];
}

export function capPointerDown(pane: PaneKind, x: number, y: number, alt: boolean): CapDrag | null {
  const c = capCenter();
  if (!c) return null;
  const from: Vec3 = [...S.sweepTransform.value.translation];
  if (pane === "3d") {
    const part = gizmoPart(x, y);
    if (part !== null && part < 3) {
      const s = closestOnAxis(x, y, c, part as 0 | 1 | 2);
      if (s !== null) return { kind: "sweep-cap", pane, start: c, from, vertical: false, part, startS: s };
    } else if (part === 3) {
      const a = angleOnRing(x, y, c);
      if (a !== null) return { kind: "sweep-cap", pane, start: c, from, vertical: false, part, startAngle: a, fromAngles: [...S.sweepTransform.value.angles] };
    }
  }
  const start = pointOnDragPlane(pane, x, y, c, alt);
  return start ? { kind: "sweep-cap", pane, start, from, vertical: alt } : null;
}

export function capPointerMove(d: CapDrag, x: number, y: number): void {
  const c = capCenter();
  if (!c) return;
  if (d.part !== undefined && d.part < 3 && d.startS !== undefined) {
    const s = closestOnAxis(x, y, d.start, d.part as 0 | 1 | 2);
    if (s === null) return;
    const translation: Vec3 = [...d.from];
    translation[d.part] = d.from[d.part]! + snap(s - d.startS, step());
    setTransform({ ...S.sweepTransform.value, translation });
    return;
  }
  if (d.part === 3 && d.startAngle !== undefined && d.fromAngles) {
    const a = angleOnRing(x, y, d.start);
    if (a === null) return;
    const angles: Vec3 = [...d.fromAngles];
    angles[0] = (((d.fromAngles[0] + Math.round((a - d.startAngle) / 15) * 15) % 360) + 360) % 360;
    setTransform({ ...S.sweepTransform.value, angles });
    return;
  }
  const p = pointOnDragPlane(d.pane, x, y, d.start, d.vertical);
  if (!p) return;
  const g = step();
  const delta = [p[0] - d.start[0], p[1] - d.start[1], p[2] - d.start[2]].map((v) => snap(v, g)) as Vec3;
  if (d.pane === "3d") {
    if (d.vertical) (delta[0] = 0), (delta[1] = 0);
    else delta[2] = 0;
  }
  setTransform({ ...S.sweepTransform.value, translation: [d.from[0] + delta[0], d.from[1] + delta[1], d.from[2] + delta[2]] });
}

export function capPointerCancel(d: CapDrag): void {
  setTransform({ ...S.sweepTransform.value, translation: d.from, ...(d.fromAngles ? { angles: d.fromAngles } : {}) });
}

viewer.onCameraMoved = refreshSweepGizmo;
