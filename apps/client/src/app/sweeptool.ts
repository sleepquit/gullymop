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
  const start = pointOnDragPlane(pane, x, y, c, alt);
  return start ? { kind: "sweep-cap", pane, start, from: [...S.sweepTransform.value.translation], vertical: alt } : null;
}

export function capPointerMove(d: CapDrag, x: number, y: number): void {
  const c = capCenter();
  if (!c) return;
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
  setTransform({ ...S.sweepTransform.value, translation: d.from });
}
