import { brushFromPoints, computeBrushGeometry, convexHull, facePolygons, formatNumber, patchPoints, setPatchPoints, shearMatrix, about, type Bounds, type Brush, type Vec3 } from "@gullymop/mapcore";
import { claim, claimedBy, selectedIds } from "./claims";
import type { PaneRect } from "../viewer";
import { VIEW_AXES, snap, type PaneKind, type View2D } from "../views";
import { highlightHooks, selectionBounds, viewer } from "./controller";
import { step } from "./edit";
import * as Sh from "./shape";
import * as SW from "./sweeptool";
import { identitySweep, isNoOp } from "../sweep";
import * as S from "./store";

/**
 * TrenchBroom's modal tools: Brush (B), Clip (C), Vertex (V), Edge (E),
 * Face (F), Rotate (R), Scale (T) and Shear (G). Each draws its handles as
 * overlays and takes over left-button drags in the map views while active.
 */

const HANDLE_PX = 8;
const key = (p: Vec3): string => p.map((x) => x.toFixed(3)).join(",");
const NEEDS_BRUSHES: S.Tool[] = ["clip", "vertex", "edge", "face"];
const NEEDS_SELECTION: S.Tool[] = ["rotate", "scale", "shear"];
const TITLES: Record<S.Tool, string> = {
  brush: "Brush Tool",
  clip: "Clip Tool",
  vertex: "Vertex Tool",
  edge: "Edge Tool",
  face: "Face Tool",
  rotate: "Rotate Tool",
  scale: "Scale Tool",
  shear: "Shear Tool",
  sweep: "Sweep Tool",
};

/** Turns a tool on, or off if it is on (TrenchBroom's toolbar buttons toggle). */
export function toggleTool(t: S.Tool): void {
  if (S.tool.value === t) {
    setTool(null);
    return;
  }
  if (!S.canEdit.value) {
    S.notify("info", S.session.value ? "Spectators cannot use editing tools." : "Start a room with this map to use the editing tools.");
    return;
  }
  // The vertex tool also edits Quake 3 patch control points.
  if (NEEDS_BRUSHES.includes(t) && Sh.selectedBrushes().length === 0 && !(t === "vertex" && Sh.selectedOpaque().some((o) => /\bpatchDef[23]\b/.test(o.raw)))) {
    S.notify("info", `Select one or more brushes first, then use the ${TITLES[t]}.`);
    return;
  }
  if (t === "sweep" && S.faceSelection.value.size === 0) {
    S.notify("info", "Shift + click one or more faces first, then use the Sweep Tool.");
    return;
  }
  if (NEEDS_SELECTION.includes(t) && !selectionBounds()) {
    S.notify("info", `Select something first, then use the ${TITLES[t]}.`);
    return;
  }
  setTool(t);
}

export function setTool(t: S.Tool | null): void {
  S.tool.value = t;
  S.clipPoints.value = [];
  S.clipView.value = null;
  S.handleSelection.value = new Set();
  S.brushPoints.value = [];
  S.toolCenter.value = t === "rotate" ? Sh.selectionCenter() : null;
  S.sweepTransform.value = identitySweep();
  refreshToolOverlay();
}

export const toolTitle = (t: S.Tool): string => TITLES[t];

/** The face the clip plane was matched to (outlined while the points are its own). */
let matched: { points: Vec3[]; polygon: Vec3[] } | null = null;
/** Pointer events do not count clicks, so double clicks are timed here. */
let lastClipClick = { at: -1e9, x: 0, y: 0 };

function matchClipPlane(x: number, y: number): boolean {
  const doc = S.currentDoc.value;
  const hit = viewer.pickAll("3d", x, y).find((h) => h.brushId && h.faceId);
  if (!doc || !hit) return false;
  const brush = doc.entities.flatMap((e) => e.primitives).find((p): p is Brush => p.id === hit.brushId && p.kind === "brush");
  const fp = brush && facePolygons(brush).find((f) => f.face.id === hit.faceId);
  if (!fp) return false;
  const points = fp.face.points.map((p) => [...p] as Vec3);
  matched = { points, polygon: fp.vertices };
  S.clipPoints.value = points;
  S.clipView.value = "3d";
  refreshToolOverlay();
  return true;
}

// ---- handles for the vertex, edge and face tools ------------------------------------

interface Handle {
  /** Where the handle is drawn. */
  at: Vec3;
  /** The brush corners that move with it. */
  corners: Vec3[];
  /** Quake 3 patch control points that move with it (patch id, file-order index). */
  patch?: Array<{ id: string; index: number }>;
}

function handles(): Handle[] {
  const t = S.tool.value;
  const out = new Map<string, Handle>();
  for (const { brush } of Sh.selectedBrushes()) {
    const g = computeBrushGeometry(brush);
    if (t === "vertex") {
      for (const v of g.vertices) out.set(key(v), { at: v, corners: [v] });
    } else if (t === "edge") {
      for (const f of g.faces) {
        const n = f.vertices.length;
        for (let i = 0; i < n; i++) {
          const a = f.vertices[i]!;
          const b = f.vertices[(i + 1) % n]!;
          const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
          if (!out.has(key(mid))) out.set(key(mid), { at: mid, corners: [a, b] });
        }
      }
    } else if (t === "face") {
      for (const f of g.faces) {
        if (f.vertices.length < 3) continue;
        const c = f.vertices.reduce<Vec3>((s, v) => [s[0] + v[0], s[1] + v[1], s[2] + v[2]], [0, 0, 0]).map((x) => x / f.vertices.length) as Vec3;
        out.set(key(c), { at: c, corners: f.vertices });
      }
    }
  }
  // Quake 3 patches: their control points are vertex handles too.
  if (t === "vertex") {
    for (const o of Sh.selectedOpaque()) {
      patchPoints(o.raw).forEach((p, index) => {
        const k = key(p);
        const h = out.get(k) ?? { at: p, corners: [] };
        (h.patch ??= []).push({ id: o.id, index });
        out.set(k, h);
      });
    }
  }
  return [...out.values()];
}

function nearestScreen(pane: PaneKind, x: number, y: number, points: Vec3[]): number {
  let best = -1;
  let bestD = HANDLE_PX;
  points.forEach((p, i) => {
    const s = viewer.projectToScreen(pane, p);
    if (!s) return;
    const d = Math.hypot(s[0] - x, s[1] - y);
    if (d <= bestD) {
      best = i;
      bestD = d;
    }
  });
  return best;
}

// ---- overlays -------------------------------------------------------------------------------

function boxEdges(b: Bounds): Vec3[] {
  const c = (i: number): Vec3 => [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]];
  const pairs = [[0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
  return pairs.flatMap(([a, z]) => [c(a!), c(z!)]);
}

function brushEdges(b: Brush): Vec3[] {
  const out: Vec3[] = [];
  for (const f of computeBrushGeometry(b).faces) {
    const n = f.vertices.length;
    for (let i = 0; i < n; i++) out.push(f.vertices[i]!, f.vertices[(i + 1) % n]!);
  }
  return out;
}

/** Scale and shear handles: corners and edge middles of the selection box as seen in each 2D view. */
/** Where along a world axis line (through `through`) the pointer ray passes closest. */
function rayAxisParam(x: number, y: number, through: Vec3, axis: 0 | 1 | 2): number | null {
  const ray = viewer.ray("3d", x, y);
  if (!ray) return null;
  const v = ray.dir;
  const w: Vec3 = [through[0] - ray.origin[0], through[1] - ray.origin[1], through[2] - ray.origin[2]];
  const b = v[axis];
  const c = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
  const e = v[0] * w[0] + v[1] * w[1] + v[2] * w[2];
  const denom = c - b * b;
  if (Math.abs(denom) < 1e-6) return null;
  return (b * e - c * w[axis]) / denom;
}

/** The world point a 3D scale handle is dragged to. */
function pointOn3dHandle(h: { handle: Vec3; axis?: 0 | 1 | 2; startS?: number; normal?: 0 | 1 | 2 }, x: number, y: number): Vec3 | null {
  if (h.axis !== undefined) {
    const s = rayAxisParam(x, y, h.handle, h.axis);
    if (s === null) return null;
    const p: Vec3 = [...h.handle];
    p[h.axis] = h.handle[h.axis] + (s - (h.startS ?? 0));
    return p;
  }
  const ray = viewer.ray("3d", x, y);
  const n = h.normal ?? 2;
  if (!ray || Math.abs(ray.dir[n]) < 1e-6) return null;
  const t = (h.handle[n] - ray.origin[n]) / ray.dir[n];
  if (t <= 0) return null;
  return [ray.origin[0] + ray.dir[0] * t, ray.origin[1] + ray.dir[1] * t, ray.origin[2] + ray.dir[2] * t];
}

function boxHandles(b: Bounds): Vec3[] {
  const pts: Vec3[] = [];
  for (const i of [0, 1, 2] as const) for (const j of [0, 1, 2] as const) for (const k of [0, 1, 2] as const) {
    if (i === 1 && j === 1 && k === 1) continue;
    const v = (t: 0 | 1 | 2, a: 0 | 1 | 2): number => (t === 0 ? b.min[a] : t === 2 ? b.max[a] : (b.min[a] + b.max[a]) / 2);
    pts.push([v(i, 0), v(j, 1), v(k, 2)]);
  }
  return pts;
}

export function refreshToolOverlay(): void {
  const t = S.tool.value;
  const clear = (k: string): void => viewer.setLines(k, [], 0);
  viewer.setHandles("tool-handles", [], 0);
  clear("tool-lines");
  clear("tool-lines-2");
  for (const k of SW.GIZMO_KEYS) clear(k);
  if (t !== "clip") viewer.setFaceOverlay("clip-match", [], 0, 0);
  if (!t) return;
  if (t === "sweep") {
    SW.refreshSweepOverlay();
    return;
  }
  if (t === "vertex" || t === "edge" || t === "face") {
    const hs = handles();
    const sel = S.handleSelection.value;
    viewer.setHandles("tool-handles", hs.filter((h) => !sel.has(key(h.at))).map((h) => h.at), 0xefe2a2, hs.filter((h) => sel.has(key(h.at))).map((h) => h.at));
  } else if (t === "clip") {
    if (matched && matched.points !== S.clipPoints.value) matched = null;
    viewer.setFaceOverlay("clip-match", matched ? [matched.polygon] : [], 0xff922b, 0.25);
    viewer.setHandles("tool-handles", [], 0, S.clipPoints.value);
    const results = Sh.clipResults();
    viewer.setLines("tool-lines", results.flatMap((r) => r.keep.flatMap(brushEdges)), 0x7ee0c3);
    if (S.clipPoints.value.length >= 2) viewer.setLines("tool-lines-2", S.clipPoints.value.flatMap((p, i, a) => (i ? [a[i - 1]!, p] : [])), 0xff3b30);
  } else if (t === "brush") {
    const pts = S.brushPoints.value;
    viewer.setHandles("tool-handles", pts, 0xefe2a2);
    const doc = S.currentDoc.value;
    const hull = doc && pts.length >= 4 ? brushFromPoints(pts, [], "x", doc.format) : null;
    if (hull) viewer.setLines("tool-lines", brushEdges(hull), 0x7ee0c3);
    else if (pts.length >= 2) viewer.setLines("tool-lines", convexHull(pts).flatMap((f) => f.polygon.flatMap((p, i, a) => [p, a[(i + 1) % a.length]!])).concat(pts.flatMap((p, i, a) => (i ? [a[i - 1]!, p] : []))), 0x7ee0c3);
  } else if (t === "rotate") {
    const c = S.toolCenter.value ?? Sh.selectionCenter();
    if (c) {
      const r = Math.max(16, step() * 2);
      viewer.setHandles("tool-handles", [c], 0xefe2a2);
      viewer.setLines("tool-lines", [[c[0] - r, c[1], c[2]], [c[0] + r, c[1], c[2]], [c[0], c[1] - r, c[2]], [c[0], c[1] + r, c[2]], [c[0], c[1], c[2] - r], [c[0], c[1], c[2] + r]], 0xefe2a2);
    }
  } else if (t === "scale" || t === "shear") {
    const b = selectionBounds();
    if (b) {
      viewer.setLines("tool-lines", boxEdges(b), t === "scale" ? 0x7ee0c3 : 0xcdbfe6);
      viewer.setHandles("tool-handles", boxHandles(b), t === "scale" ? 0x7ee0c3 : 0xcdbfe6);
    }
  }
}
highlightHooks.push(refreshToolOverlay);

// ---- mouse ----------------------------------------------------------------------------------

export type ToolDrag =
  | SW.CapDrag
  | { kind: "handles"; pane: PaneKind; originals: Sh.OwnedBrush[]; patches: Array<{ id: string; raw: string }>; grabbed: Handle; moving: Handle[]; plane: { normal: Vec3; point: Vec3 }; applied: Vec3; started: boolean }
  | { kind: "clip-point"; index: number; pane: PaneKind }
  | { kind: "center"; pane: PaneKind }
  | { kind: "rotate"; pane: PaneKind; source: Sh.TransformSource; center: Vec3; axis: 0 | 1 | 2; startAngle: number; startX: number; applied: number; started: boolean }
  | {
      kind: "box";
      pane: View2D | "3d";
      source: Sh.TransformSource;
      from: Bounds;
      sides: Array<{ axis: 0 | 1 | 2; max: boolean }>;
      shear: { axis: 0 | 1 | 2; by: 0 | 1 | 2; anchor: number; edgeAt: number } | null;
      started: boolean;
      /** 3D: the grabbed handle moves along one axis (a side handle) or in a plane (edges and corners). */
      in3d?: { handle: Vec3; axis?: 0 | 1 | 2; startS?: number; normal?: 0 | 1 | 2 };
    };

function viewPlaneNormal(pane: PaneKind): Vec3 {
  const n: Vec3 = [0, 0, 0];
  if (pane === "3d") return [0, 0, 1];
  n[VIEW_AXES[pane].normal] = 1;
  return n;
}

/** Where a click lands for placing a point: on a surface in 3D, on the view plane in 2D. Snapped to the grid. */
function placePoint(pane: PaneRect, x: number, y: number): Vec3 | null {
  const g = step();
  let p: Vec3 | null;
  if (pane.kind === "3d") p = viewer.pickAll("3d", x, y)[0]?.point ?? viewer.pointOnPlane("3d", x, y, [0, 0, 1], [0, 0, 0]);
  else {
    p = viewer.worldAt2D(pane.kind, x, y);
    const b = selectionBounds();
    if (p && b) {
      const n = VIEW_AXES[pane.kind].normal;
      p[n] = (b.min[n] + b.max[n]) / 2;
    }
  }
  return p ? [snap(p[0], g), snap(p[1], g), snap(p[2], g)] : null;
}

/** Left button down while a tool is active. Returns a drag, "handled", or null to fall back to selection. */
export function toolPointerDown(pane: PaneRect, e: PointerEvent): ToolDrag | "handled" | null {
  const r = toolPress(pane, e);
  // Dragging vertices, turning, scaling or shearing holds the selection like a move does.
  if (r && r !== "handled" && (r.kind === "handles" || r.kind === "rotate" || r.kind === "box")) {
    const ids = selectedIds();
    if (claimedBy(ids, "editing")) return "handled";
    claim(ids);
  }
  return r;
}

function toolPress(pane: PaneRect, e: PointerEvent): ToolDrag | "handled" | null {
  const t = S.tool.value;
  const x = e.clientX;
  const y = e.clientY;
  if (!t) return null;

  if (t === "sweep") return SW.capPointerDown(pane.kind, x, y, e.altKey) ?? "handled";

  if (t === "vertex" || t === "edge" || t === "face") {
    const hs = handles();
    const i = nearestScreen(pane.kind, x, y, hs.map((h) => h.at));
    if (i < 0) return null;
    const h = hs[i]!;
    const sel = new Set(S.handleSelection.value);
    const ctrl = e.ctrlKey || e.metaKey || e.shiftKey;
    if (ctrl) {
      if (sel.has(key(h.at))) sel.delete(key(h.at));
      else sel.add(key(h.at));
    } else if (!sel.has(key(h.at))) {
      sel.clear();
      sel.add(key(h.at));
    }
    S.handleSelection.value = sel;
    refreshToolOverlay();
    const moving = hs.filter((x2) => sel.has(key(x2.at)));
    const [fx, fy] = viewer.horizontalForward();
    const normal: Vec3 = pane.kind === "3d" ? (e.altKey ? [-fx, -fy, 0] : [0, 0, 1]) : viewPlaneNormal(pane.kind);
    return { kind: "handles", pane: pane.kind, originals: Sh.selectedBrushes(), patches: Sh.selectedOpaque(), grabbed: h, moving, plane: { normal, point: h.at }, applied: [0, 0, 0], started: false };
  }

  if (t === "clip") {
    // Double click a face in 3D: the clip plane matches that face exactly (no microleaks).
    const now = performance.now();
    const double = now - lastClipClick.at < 450 && Math.hypot(x - lastClipClick.x, y - lastClipClick.y) < 6;
    lastClipClick = { at: now, x, y };
    if (pane.kind === "3d" && double && matchClipPlane(x, y)) return "handled";
    const pts = S.clipPoints.value;
    const i = nearestScreen(pane.kind, x, y, pts);
    if (i >= 0) return { kind: "clip-point", index: i, pane: pane.kind };
    if (pane.kind !== "3d" && S.clipView.value && S.clipView.value !== pane.kind) S.clipPoints.value = [];
    const p = placePoint(pane, x, y);
    if (!p) return "handled";
    const next = [...(S.clipPoints.value.length >= 3 ? [] : S.clipPoints.value), p];
    S.clipPoints.value = next;
    S.clipView.value = pane.kind === "3d" ? (next.length < 3 ? null : "3d") : pane.kind;
    refreshToolOverlay();
    return "handled";
  }

  if (t === "brush") {
    const p = placePoint(pane, x, y);
    if (p) S.brushPoints.value = [...S.brushPoints.value, p];
    refreshToolOverlay();
    return "handled";
  }

  if (t === "rotate") {
    const c = S.toolCenter.value ?? Sh.selectionCenter();
    if (!c) return null;
    if (nearestScreen(pane.kind, x, y, [c]) === 0) return { kind: "center", pane: pane.kind };
    const axis: 0 | 1 | 2 = pane.kind === "3d" ? 2 : VIEW_AXES[pane.kind].normal;
    const start = angleAt(pane.kind, c, x, y);
    return { kind: "rotate", pane: pane.kind, source: Sh.currentSource(), center: c, axis, startAngle: start, startX: x, applied: 0, started: false };
  }

  if (t === "scale" && pane.kind === "3d") {
    // In 3D a side handle moves along its axis; an edge or corner handle moves in the
    // plane facing the camera most (that axis stays as it is).
    const b = selectionBounds();
    if (!b) return null;
    const hs = boxHandles(b);
    const i = nearestScreen("3d", x, y, hs);
    if (i < 0) return null;
    const h = hs[i]!;
    let sides: Array<{ axis: 0 | 1 | 2; max: boolean }> = [];
    for (const ax of [0, 1, 2] as const) {
      if (Math.abs(h[ax] - b.max[ax]) < 1e-6) sides.push({ axis: ax, max: true });
      else if (Math.abs(h[ax] - b.min[ax]) < 1e-6) sides.push({ axis: ax, max: false });
    }
    if (sides.length === 0) return null;
    if (sides.length === 1) {
      const axis = sides[0]!.axis;
      const s = rayAxisParam(x, y, h, axis);
      if (s === null) return "handled";
      return { kind: "box", pane: "3d", source: Sh.currentSource(), from: b, sides, shear: null, started: false, in3d: { handle: h, axis, startS: s } };
    }
    const ray = viewer.ray("3d", x, y);
    if (!ray) return "handled";
    const normal = sides.reduce((best, sd) => (Math.abs(ray.dir[sd.axis]) > Math.abs(ray.dir[best]) ? sd.axis : best), sides[0]!.axis);
    sides = sides.filter((sd) => sd.axis !== normal);
    return { kind: "box", pane: "3d", source: Sh.currentSource(), from: b, sides, shear: null, started: false, in3d: { handle: h, normal } };
  }
  if ((t === "scale" || t === "shear") && pane.kind !== "3d") {
    const b = selectionBounds();
    if (!b) return null;
    const hs = boxHandles(b);
    const i = nearestScreen(pane.kind, x, y, hs);
    if (i < 0) return null;
    const h = hs[i]!;
    const a = VIEW_AXES[pane.kind];
    const sides: Array<{ axis: 0 | 1 | 2; max: boolean }> = [];
    for (const ax of [a.right, a.up]) {
      if (Math.abs(h[ax] - b.max[ax]) < 1e-6) sides.push({ axis: ax, max: true });
      else if (Math.abs(h[ax] - b.min[ax]) < 1e-6) sides.push({ axis: ax, max: false });
    }
    if (sides.length === 0) return null;
    let shear: Extract<ToolDrag, { kind: "box" }>["shear"] = null;
    if (t === "shear") {
      // Dragging the middle of an edge slides that edge along itself; the opposite edge stays.
      if (sides.length !== 1) {
        S.notify("info", "Drag the middle of a box edge to shear.");
        return "handled";
      }
      const side = sides[0]!;
      const along = side.axis === a.right ? a.up : a.right;
      shear = { axis: along, by: side.axis, anchor: side.max ? b.min[side.axis] : b.max[side.axis], edgeAt: side.max ? b.max[side.axis] : b.min[side.axis] };
    }
    return { kind: "box", pane: pane.kind, source: Sh.currentSource(), from: b, sides, shear, started: false };
  }
  return null;
}

function angleAt(pane: PaneKind, c: Vec3, x: number, y: number): number {
  const s = viewer.projectToScreen(pane, c);
  if (!s) return 0;
  return (Math.atan2(-(y - s[1]), x - s[0]) * 180) / Math.PI;
}

function startGroup(): void {
  const session = S.session.value;
  if (!session) return;
  session.undo.stopCapturing();
  session.undo.captureTimeout = 3_600_000;
}

function endGroup(cancel: boolean): void {
  const session = S.session.value;
  if (!session) return;
  if (cancel) session.undo.undo();
  session.undo.stopCapturing();
  session.undo.captureTimeout = 400;
}

export function toolPointerMove(d: ToolDrag, e: PointerEvent): void {
  const x = e.clientX;
  const y = e.clientY;
  const g = step();
  switch (d.kind) {
    case "sweep-cap":
      SW.capPointerMove(d, x, y);
      return;
    case "handles": {
      const p = d.pane === "3d" ? viewer.pointOnPlane("3d", x, y, d.plane.normal, d.plane.point) : viewer.worldAt2D(d.pane, x, y);
      if (!p) return;
      const target: Vec3 = [...d.grabbed.at];
      for (const i of [0, 1, 2] as const) {
        if (d.pane === "3d") {
          if (d.plane.normal[2] === 1 && i === 2) continue;
          if (d.plane.normal[2] !== 1 && i !== 2) continue;
        } else if (i === VIEW_AXES[d.pane].normal) continue;
        // Vertices snap to the grid itself, as in TrenchBroom.
        target[i] = snap(p[i]!, g);
      }
      const delta: Vec3 = [target[0] - d.grabbed.at[0], target[1] - d.grabbed.at[1], target[2] - d.grabbed.at[2]];
      if (delta.every((v, i) => v === d.applied[i])) return;
      const moves = d.moving.flatMap((h) => h.corners.map((c) => ({ from: c, to: [c[0] + delta[0], c[1] + delta[1], c[2] + delta[2]] as Vec3 })));
      const result = moves.length ? Sh.moveCorners(d.originals, moves) : [];
      if (!result) return; // keep the last valid shape
      // Patch control points move freely (a patch cannot become invalid).
      const perPatch = new Map<string, Map<number, Vec3>>();
      for (const h of d.moving) {
        for (const ref of h.patch ?? []) {
          const m = perPatch.get(ref.id) ?? new Map<number, Vec3>();
          m.set(ref.index, [h.at[0] + delta[0], h.at[1] + delta[1], h.at[2] + delta[2]]);
          perPatch.set(ref.id, m);
        }
      }
      const patchRaws = d.patches
        .filter((o) => perPatch.has(o.id))
        .map((o) => ({ id: o.id, raw: setPatchPoints(o.raw, perPatch.get(o.id)!, (n) => formatNumber(Math.round(n * 1000) / 1000)) }));
      if (!d.started) {
        startGroup();
        d.started = true;
      }
      d.applied = delta;
      Sh.writeBrushes(result, patchRaws.filter((o): o is { id: string; raw: string } => o.raw !== null));
      S.handleSelection.value = new Set(d.moving.map((h) => key([h.at[0] + delta[0], h.at[1] + delta[1], h.at[2] + delta[2]])));
      break;
    }
    case "clip-point": {
      const pane = viewer.paneRect(d.pane);
      if (!pane) return;
      const p = placePoint(pane, x, y);
      if (!p) return;
      const pts = [...S.clipPoints.value];
      pts[d.index] = p;
      S.clipPoints.value = pts;
      refreshToolOverlay();
      break;
    }
    case "center": {
      const pane = viewer.paneRect(d.pane);
      if (!pane) return;
      const p = d.pane === "3d" ? placePoint(pane, x, y) : viewer.worldAt2D(d.pane, x, y);
      if (!p) return;
      const c = S.toolCenter.value ?? Sh.selectionCenter() ?? [0, 0, 0];
      const next: Vec3 = [...c];
      for (const i of [0, 1, 2] as const) if (d.pane === "3d" || i !== VIEW_AXES[d.pane].normal) next[i] = snap(p[i]!, g);
      S.toolCenter.value = next;
      refreshToolOverlay();
      break;
    }
    case "rotate": {
      let angle: number;
      if (d.pane === "3d") angle = -(x - d.startX) * 0.5;
      else {
        angle = angleAt(d.pane, d.center, x, y) - d.startAngle;
        // Views where the axis points into the screen turn the other way.
        if (VIEW_AXES[d.pane].normalSign < 0) angle = -angle;
      }
      const stepDeg = e.shiftKey ? 1 : 15;
      angle = Math.round(angle / stepDeg) * stepDeg;
      if (angle === d.applied) return;
      if (!d.started) {
        startGroup();
        d.started = true;
      }
      d.applied = angle;
      Sh.transformSelection(about(d.center, rotationFor(d.axis, angle)), { source: d.source, group: true, quiet: true, ...(d.axis === 2 ? { yaw: angle } : {}) });
      break;
    }
    case "box": {
      const p = d.in3d ? pointOn3dHandle(d.in3d, x, y) : d.pane !== "3d" ? viewer.worldAt2D(d.pane, x, y) : null;
      if (!p) return;
      if (d.shear) {
        const { axis, by, anchor, edgeAt } = d.shear;
        const h = edgeAt - anchor;
        const start = (d.from.min[axis] + d.from.max[axis]) / 2;
        const moved = snap(p[axis] - start, g);
        if (Math.abs(h) < 1e-6) return;
        if (!d.started) {
          startGroup();
          d.started = true;
        }
        const center: Vec3 = [0, 0, 0];
        center[by] = anchor;
        Sh.transformSelection(about(center, shearMatrix(axis, by, moved / h)), { source: d.source, group: true, quiet: true });
        return;
      }
      const target: Bounds = { min: [...d.from.min], max: [...d.from.max] };
      for (const s of d.sides) {
        const v = snap(p[s.axis], g);
        if (s.max) target.max[s.axis] = Math.max(v, target.min[s.axis] + g);
        else target.min[s.axis] = Math.min(v, target.max[s.axis] - g);
      }
      if (!d.started) {
        startGroup();
        d.started = true;
      }
      Sh.scaleSelectionTo(target, { source: d.source, from: d.from, group: true });
      break;
    }
  }
}

function rotationFor(axis: 0 | 1 | 2, degrees: number): ReturnType<typeof shearMatrix> {
  const r = (degrees * Math.PI) / 180;
  const exact = (v: number): number => (Math.abs(v - Math.round(v)) < 1e-12 ? Math.round(v) : v);
  const c = exact(Math.cos(r));
  const s = exact(Math.sin(r));
  if (axis === 0) return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === 1) return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

export function toolPointerUp(d: ToolDrag, cancel: boolean): void {
  if (d.kind === "sweep-cap") {
    if (cancel) SW.capPointerCancel(d);
    return;
  }
  if (d.kind === "handles" || d.kind === "rotate" || d.kind === "box") claim(null);
  if ((d.kind === "handles" || d.kind === "rotate" || d.kind === "box") && d.started) endGroup(cancel);
  refreshToolOverlay();
}

/** Enter, Ctrl+Enter and Esc while a tool is active. Returns true if the tool used the key. */
export function toolKey(k: "enter" | "toggle" | "cancel"): boolean {
  const t = S.tool.value;
  if (!t) return false;
  if (k === "enter") {
    if (t === "clip") Sh.applyClip();
    else if (t === "brush") Sh.buildBrushFromPoints();
    else if (t === "sweep") return SW.applySweep();
    else return false;
    refreshToolOverlay();
    return true;
  }
  if (k === "toggle") {
    if (t !== "clip") return false;
    const order: Array<"front" | "back" | "both"> = ["front", "back", "both"];
    S.clipSide.value = order[(order.indexOf(S.clipSide.value) + 1) % 3]!;
    refreshToolOverlay();
    return true;
  }
  // Esc: undo the last placed point, else drop the handle selection, else leave the tool.
  if (t === "clip" && S.clipPoints.value.length > 0) S.clipPoints.value = S.clipPoints.value.slice(0, -1);
  else if (t === "brush" && S.brushPoints.value.length > 0) S.brushPoints.value = S.brushPoints.value.slice(0, -1);
  else if ((t === "vertex" || t === "edge" || t === "face") && S.handleSelection.value.size > 0) S.handleSelection.value = new Set();
  else if (t === "sweep" && !isNoOp(S.sweepTransform.value)) SW.resetCap();
  else setTool(null);
  refreshToolOverlay();
  return true;
}
