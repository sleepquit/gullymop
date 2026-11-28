import { LOCAL_ORIGIN, addBrush, deleteBrushes, replaceBrushes, roots, setPrimitiveRaw, setProperty, swapBrushes } from "@gullymop/doc";
import {
  about,
  applyAffine,
  brushFromPoints,
  brushesBounds,
  clipBrush,
  computeBrushGeometry,
  facePlane,
  facePolygons,
  det3,
  flipMatrix,
  flipPoints,
  formatNumber,
  getProperty,
  hollowBrush,
  intersectBrushes,
  moveFace,
  moveVertices,
  resolveTbLayers,
  rotationMatrix,
  scaleMatrix,
  shearMatrix,
  subtractBrush,
  transformBrush,
  type Affine,
  type Bounds,
  type Brush,
  type Entity,
  type Vec3,
  transformOpaque,
  brushDefToBrush,
} from "@gullymop/mapcore";
import { expandSelection, isContainerEntity } from "../selection";
import { VIEW_AXES, snap, type PaneKind } from "../views";
import { selectionBounds, setSelection, viewer } from "./controller";
import { newBrushTexture, step } from "./edit";
import { newObjectTarget } from "./organize";
import * as S from "./store";

/**
 * Shaping commands on the selection: transforms (with texture lock), flips,
 * 90° turns, extrusion, clipping, CSG and vertex edits. Each is one shared
 * document transaction, so one undo step and atomic for everyone else.
 */

export interface OwnedBrush {
  entityId: string;
  brush: Brush;
}

/** Selected brushes, including the brushes of selected brush entities. */
export function selectedBrushes(): OwnedBrush[] {
  const doc = S.currentDoc.value;
  if (!doc) return [];
  const sel = expandSelection(doc, S.selection.value);
  const out: OwnedBrush[] = [];
  for (const e of doc.entities) {
    const whole = sel.entities.has(e.id) && !isContainerEntity(doc, e.id);
    for (const p of e.primitives) {
      if (p.kind === "brush" && (whole || sel.brushes.has(p.id))) out.push({ entityId: e.id, brush: p });
    }
  }
  return out;
}

/** Selected point entities. */
export function selectedPoints(): Entity[] {
  const doc = S.currentDoc.value;
  if (!doc) return [];
  const sel = expandSelection(doc, S.selection.value);
  return doc.entities.filter((e) => sel.entities.has(e.id) && e.primitives.length === 0 && getProperty(e, "origin") !== undefined);
}

function editable(): boolean {
  if (S.canEdit.value) return true;
  S.notify("info", S.session.value ? "You are watching this room; spectators cannot edit." : "Start a room with this map to edit it (File › Start a Room with This Map).");
  return false;
}

/** Runs `fn` as its own undo step. */
function step1(fn: (doc: import("yjs").Doc) => void): void {
  const session = S.session.value;
  if (!session) return;
  session.undo.stopCapturing();
  session.doc.transact(() => fn(session.doc), LOCAL_ORIGIN);
  session.undo.stopCapturing();
}

const parseVec = (s: string | undefined): Vec3 | null => {
  const n = s?.trim().split(/\s+/).map(Number);
  return n && n.length >= 3 && n.slice(0, 3).every(Number.isFinite) ? [n[0]!, n[1]!, n[2]!] : null;
};

/** What a transform acts on: captured once, so live drags always start from the original shapes. */
export interface TransformSource {
  brushes: OwnedBrush[];
  points: Entity[];
  /** Quake 3 patches and brush primitives (kept as text). */
  opaque?: Array<{ id: string; raw: string }>;
}

/** Selected Quake 3 patches and brush primitives. */
export function selectedOpaque(): Array<{ id: string; raw: string }> {
  const doc = S.currentDoc.value;
  if (!doc) return [];
  const sel = expandSelection(doc, S.selection.value);
  const out: Array<{ id: string; raw: string }> = [];
  for (const e of doc.entities) {
    const whole = sel.entities.has(e.id) && !isContainerEntity(doc, e.id);
    for (const p of e.primitives) if (p.kind === "opaque" && (whole || sel.brushes.has(p.id))) out.push({ id: p.id, raw: p.raw });
  }
  return out;
}

export const currentSource = (): TransformSource => ({ brushes: selectedBrushes(), points: selectedPoints(), opaque: selectedOpaque() });

/**
 * Applies a transform to `source` (default: the selection). `yaw` (degrees
 * about Z) also turns point entities' "angle"; `mirrorAxis` reflects it.
 * With `group`, the change joins the current undo step (live drags).
 */
export function transformSelection(
  a: Affine,
  opts: { yaw?: number; mirrorAxis?: 0 | 1 | 2; source?: TransformSource; group?: boolean; quiet?: boolean } = {},
): boolean {
  if (!editable()) return false;
  const { brushes, points, opaque = [] } = opts.source ?? currentSource();
  if (brushes.length === 0 && points.length === 0 && opaque.length === 0) return false;
  const mirrored = det3(a.m) < 0;
  const turned = opaque
    .map((o) => ({ id: o.id, raw: transformOpaque(o.raw, (p) => applyAffine(a, p), mirrored, (n) => formatNumber(Math.round(n * 1000) / 1000)) }))
    .filter((o): o is { id: string; raw: string } => o.raw !== null);
  const moved = brushes.map(({ brush }) => transformBrush(brush, a, S.textureLock.value));
  if (moved.some((b) => !computeBrushGeometry(b).valid)) {
    if (!opts.quiet) S.notify("warn", "That would break a brush, so nothing was changed.");
    return false;
  }
  const write = (doc: import("yjs").Doc): void => {
    replaceBrushes(doc, moved);
    for (const o of turned) setPrimitiveRaw(doc, o.id, o.raw);
    for (const e of points) {
      const o = parseVec(getProperty(e, "origin"));
      if (o) setProperty(doc, e.id, "origin", applyAffine(a, o).map((x) => formatNumber(Math.round(x * 1000) / 1000)).join(" "));
      const angle = getProperty(e, "angle");
      if (opts.yaw !== undefined && opts.yaw % 360 !== 0) {
        const next = (((Number(angle ?? 0) + opts.yaw) % 360) + 360) % 360;
        setProperty(doc, e.id, "angle", formatNumber(Math.round(next * 1000) / 1000));
      } else if (opts.mirrorAxis !== undefined && angle !== undefined && opts.mirrorAxis !== 2) {
        const v = Number(angle);
        const next = opts.mirrorAxis === 0 ? 180 - v : -v;
        setProperty(doc, e.id, "angle", formatNumber(((next % 360) + 360) % 360));
      } else if (opts.yaw !== undefined && angle !== undefined) {
        setProperty(doc, e.id, "angle", angle);
      }
    }
  };
  if (opts.group) {
    const session = S.session.value;
    if (session) session.doc.transact(() => write(session.doc), LOCAL_ORIGIN);
  } else step1(write);
  return true;
}

/** Center of the selection, snapped to the grid like TrenchBroom does for flips and turns. */
export function selectionCenter(snapToGrid = true): Vec3 | null {
  const b = selectionBounds();
  if (!b) return null;
  const c: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  if (!snapToGrid) return c;
  // Half-grid snap keeps odd-sized selections in place.
  const g = Math.max(step() / 2, 0.5);
  return [snap(c[0], g), snap(c[1], g), snap(c[2], g)];
}

/** The world axis that is "right" for a pane (3D: the camera's, snapped to an axis). */
export function rightAxis(pane: PaneKind): 0 | 1 | 2 {
  if (pane !== "3d") return VIEW_AXES[pane].right;
  const [fx, fy] = viewer.horizontalForward();
  return Math.abs(fy) >= Math.abs(fx) ? 0 : 1;
}

/** The world axis pointing out of a pane (3D: the camera's view direction, snapped). */
export function viewAxis(pane: PaneKind): 0 | 1 | 2 {
  if (pane !== "3d") return VIEW_AXES[pane].normal;
  const d = viewer.lookDirection();
  const a = [Math.abs(d.x), Math.abs(d.y), Math.abs(d.z)];
  return a[0]! >= a[1]! && a[0]! >= a[2]! ? 0 : a[1]! >= a[2]! ? 1 : 2;
}

/** Ctrl+F / Ctrl+Alt+F: mirror the selection horizontally or vertically in the view. */
export function flipSelection(pane: PaneKind, vertical: boolean): void {
  const center = selectionCenter();
  if (!center) return;
  const axis: 0 | 1 | 2 = vertical ? (pane === "3d" ? 2 : VIEW_AXES[pane].up) : rightAxis(pane);
  transformSelection(about(center, flipMatrix(axis)), { mirrorAxis: axis });
}

/**
 * Alt + arrows: turn the selection 90°. Roll is about the view axis, yaw about
 * Z, pitch about the right axis (TrenchBroom's table).
 */
export function rotate90(pane: PaneKind, kind: "roll" | "yaw" | "pitch", clockwise: boolean): void {
  const center = selectionCenter();
  if (!center) return;
  const axis: 0 | 1 | 2 = kind === "yaw" ? 2 : kind === "roll" ? viewAxis(pane) : rightAxis(pane);
  const degrees = clockwise ? -90 : 90;
  transformSelection(about(center, rotationMatrix(axis, degrees)), axis === 2 ? { yaw: degrees } : {});
}

export function rotateSelection(axis: 0 | 1 | 2, degrees: number, center?: Vec3): void {
  const c = center ?? S.toolCenter.value ?? selectionCenter();
  if (!c) return;
  transformSelection(about(c, rotationMatrix(axis, degrees)), axis === 2 ? { yaw: degrees } : {});
}

/** The transform that maps bounds `b` onto `target`, or null if a side would collapse. */
export function boxToBox(b: Bounds, target: Bounds): Affine | null {
  const s = [0, 1, 2].map((i) => {
    const from = b.max[i]! - b.min[i]!;
    return from > 1e-6 ? (target.max[i]! - target.min[i]!) / from : 1;
  }) as Vec3;
  if (s.some((x) => Math.abs(x) < 1e-6)) return null;
  return { m: scaleMatrix(s), t: [target.min[0] - b.min[0] * s[0], target.min[1] - b.min[1] * s[1], target.min[2] - b.min[2] * s[2]] };
}

/** Maps the selection's bounds onto `target` (the scale tool). */
export function scaleSelectionTo(target: Bounds, opts: { source?: TransformSource; from?: Bounds; group?: boolean } = {}): void {
  const b = opts.from ?? selectionBounds();
  if (!b) return;
  const a = boxToBox(b, target);
  if (a) transformSelection(a, { ...(opts.source ? { source: opts.source } : {}), ...(opts.group ? { group: true, quiet: true } : {}) });
}

export function shearSelection(axis: 0 | 1 | 2, by: 0 | 1 | 2, factor: number, center: Vec3): void {
  transformSelection(about(center, shearMatrix(axis, by, factor)));
}

// ---- extrusion -------------------------------------------------------------------------------

/** Moves one face of a brush along its normal (Shift + drag). Returns false if refused. */
export function extrude(original: Brush, faceId: string, distance: number): boolean {
  const moved = distance === 0 ? original : moveFace(original, faceId, distance);
  if (!moved) return false;
  const session = S.session.value;
  if (!session) return false;
  session.doc.transact(() => replaceBrushes(session.doc, [moved]), LOCAL_ORIGIN);
  return true;
}

/**
 * Ctrl + Shift + drag (TrenchBroom's extrude split): dragging a face outward
 * makes a new brush that fills the space it sweeps; dragging it inward splits
 * the brush in two at that depth. The new brush is `slabId` (created, updated
 * or removed as the drag goes), in the original's entity.
 */
export function extrudeSplit(original: Brush, entityId: string, faceId: string, distance: number, slabId: string): boolean {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  const face = original.faces.find((f) => f.id === faceId);
  const plane = face && facePlane(face);
  if (!session || !doc || !face || !plane) return false;
  const texture = newBrushTexture();
  let keep: Brush = original;
  let slab: Brush | null = null;
  if (distance > 0) {
    const extended = moveFace(original, faceId, distance);
    if (!extended) return false;
    slab = clipBrush(extended, flipPoints(face.points), texture, doc.format);
  } else if (distance < 0) {
    const cut = face.points.map((p) => [p[0] + plane.normal[0] * distance, p[1] + plane.normal[1] * distance, p[2] + plane.normal[2] * distance]) as [Vec3, Vec3, Vec3];
    const inner = clipBrush(original, cut, texture, doc.format);
    const outer = clipBrush(original, flipPoints(cut), texture, doc.format);
    if (!inner || !outer || !computeBrushGeometry(inner).valid) return false;
    keep = inner;
    slab = outer;
  }
  if (slab) {
    if (!computeBrushGeometry(slab).valid) return false;
    slab = { ...slab, id: slabId };
  }
  session.doc.transact(() => {
    replaceBrushes(session.doc, [keep]);
    const exists = roots(session.doc).primitives.has(slabId);
    if (slab && exists) replaceBrushes(session.doc, [slab]);
    else if (slab) addBrush(session.doc, entityId, slab);
    else if (exists) deleteBrushes(session.doc, [slabId]);
  }, LOCAL_ORIGIN);
  return true;
}

/** Alt + Shift + drag: slides a face along its own plane by `delta`, dragging its corners with it. */
export function slideFace(original: Brush, faceId: string, delta: Vec3): boolean {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  const fp = facePolygons(original).find((f) => f.face.id === faceId);
  if (!session || !doc || !fp) return false;
  const moved = delta.every((v) => v === 0)
    ? original
    : moveVertices(original, fp.vertices.map((v) => ({ from: v, to: [v[0] + delta[0], v[1] + delta[1], v[2] + delta[2]] as Vec3 })), newBrushTexture(), doc.format);
  if (!moved) return false;
  session.doc.transact(() => replaceBrushes(session.doc, [moved]), LOCAL_ORIGIN);
  return true;
}

// ---- clipping ------------------------------------------------------------------------------------

/** The clip plane from the clip tool's points, as three .map points (normal facing the removed side). */
export function clipPlane(): [Vec3, Vec3, Vec3] | null {
  const pts = S.clipPoints.value;
  if (pts.length >= 3) return [pts[0]!, pts[1]!, pts[2]!];
  if (pts.length === 2) {
    // Two points in a 2D view: the plane stands perpendicular to that view.
    const pane = S.clipView.value;
    if (!pane || pane === "3d") return null;
    const n = VIEW_AXES[pane].normal;
    const third: Vec3 = [...pts[0]!];
    third[n] += 64;
    return [pts[0]!, pts[1]!, third];
  }
  return null;
}

/** What the clip would produce for each selected brush (for the preview and for applying). */
export function clipResults(): Array<{ owned: OwnedBrush; keep: Brush[] }> {
  const plane = clipPlane();
  const doc = S.currentDoc.value;
  if (!plane || !doc) return [];
  const side = S.clipSide.value;
  const texture = newBrushTexture();
  return selectedBrushes().map((owned) => {
    const keep: Brush[] = [];
    if (side !== "back") {
      const b = clipBrush(owned.brush, plane, texture, doc.format);
      if (b) keep.push(b);
    }
    if (side !== "front") {
      const b = clipBrush(owned.brush, flipPoints(plane), texture, doc.format);
      if (b) keep.push(side === "both" ? { ...b, id: globalThis.crypto.randomUUID() } : b);
    }
    return { owned, keep };
  });
}

/** Enter in the clip tool. */
export function applyClip(): void {
  if (!editable()) return;
  const results = clipResults();
  if (results.length === 0) {
    S.notify("info", "Place two clip points in a 2D view, or three on brush faces in 3D, then press Enter.");
    return;
  }
  step1((doc) => {
    for (const { owned, keep } of results) {
      if (keep.length === 1 && keep[0]!.id === owned.brush.id) replaceBrushes(doc, keep);
      else swapBrushes(doc, [owned.brush.id], keep.map((b) => ({ entityId: owned.entityId, primitive: { ...b, id: b.id === owned.brush.id ? globalThis.crypto.randomUUID() : b.id } })));
    }
  });
  S.clipPoints.value = [];
  setSelection({ entities: new Set(S.selection.value.entities), brushes: new Set() });
  S.notify("info", "Clipped.");
}

// ---- CSG ----------------------------------------------------------------------------------------

/** Ctrl+J: the convex hull of the selected brushes, replacing them. */
export function csgMerge(): void {
  const doc = S.currentDoc.value;
  const list = selectedBrushes();
  if (!doc || list.length < 2 || !editable()) {
    if (list.length < 2) S.notify("info", "Select two or more brushes to merge.");
    return;
  }
  const pts = list.flatMap(({ brush }) => computeBrushGeometry(brush).vertices);
  const merged = brushFromPoints(pts, list.flatMap((b) => b.brush.faces), newBrushTexture(), doc.format);
  if (!merged) return;
  step1((d) => swapBrushes(d, list.map((b) => b.brush.id), [{ entityId: list[0]!.entityId, primitive: merged }]));
  setSelection({ entities: new Set(), brushes: new Set([merged.id]) });
}

/** Ctrl+L: the part all selected brushes share. */
export function csgIntersect(): void {
  const list = selectedBrushes();
  if (list.length < 2 || !editable()) {
    if (list.length < 2) S.notify("info", "Select two or more brushes to intersect.");
    return;
  }
  const result = intersectBrushes(list.map((b) => b.brush));
  step1((d) => swapBrushes(d, list.map((b) => b.brush.id), result ? [{ entityId: list[0]!.entityId, primitive: result }] : []));
  setSelection({ entities: new Set(), brushes: new Set(result ? [result.id] : []) });
  if (!result) S.notify("info", "Those brushes do not overlap, so the intersection is empty and they were removed.");
}

/** Ctrl+K: subtract the selected brushes from every other visible brush they touch. */
export function csgSubtract(): void {
  const doc = S.currentDoc.value;
  const scene = S.built.value;
  const subtrahends = selectedBrushes();
  if (!doc || !scene || subtrahends.length === 0 || !editable()) return;
  const chosen = new Set(subtrahends.map((s) => s.brush.id));
  const hidden = S.hiddenLayers.value;
  const { entityLayer } = resolveTbLayers(doc);
  const changes: Array<{ remove: string; add: OwnedBrush[] }> = [];
  for (const [i, e] of doc.entities.entries()) {
    // Like TrenchBroom, only visible brushes are cut; hide a layer to protect it.
    if (hidden.has(entityLayer[i] ?? "")) continue;
    for (const p of e.primitives) {
      if (p.kind !== "brush" || chosen.has(p.id)) continue;
      let pieces: Brush[] = [p];
      for (const s of subtrahends) pieces = pieces.flatMap((piece) => subtractBrush(piece, s.brush));
      if (pieces.length === 1 && pieces[0] === p) continue;
      changes.push({ remove: p.id, add: pieces.map((b) => ({ entityId: e.id, brush: b })) });
    }
  }
  if (changes.length === 0) {
    S.notify("info", "The selected brushes do not touch any other brush.");
    return;
  }
  step1((d) => {
    for (const c of changes) swapBrushes(d, [c.remove], c.add.map((a) => ({ entityId: a.entityId, primitive: a.brush })));
    // TrenchBroom removes the subtrahends afterwards.
    swapBrushes(d, [...chosen], []);
  });
  setSelection({ entities: new Set(), brushes: new Set() });
  S.notify("info", `Subtracted from ${changes.length} brush${changes.length === 1 ? "" : "es"}.`);
}

/** Ctrl+Shift+K: hollow each selected brush into walls one grid step thick. */
export function csgHollow(): void {
  const list = selectedBrushes();
  if (list.length === 0 || !editable()) return;
  const t = Math.max(S.grid.value, 1);
  const results = list.map((o) => ({ o, walls: hollowBrush(o.brush, t) }));
  if (results.some((r) => !r.walls)) {
    S.notify("warn", `A brush is too thin to hollow with walls ${t} units thick. Try a smaller grid.`);
    return;
  }
  step1((d) => {
    for (const { o, walls } of results) swapBrushes(d, [o.brush.id], walls!.map((w) => ({ entityId: o.entityId, primitive: w })));
  });
  setSelection({ entities: new Set(), brushes: new Set(results.flatMap((r) => r.walls!.map((w) => w.id))) });
}

// ---- vertex tools -----------------------------------------------------------------------------------

/** Moves corners of the given brushes; one brush failing cancels the whole move. */
export function moveCorners(originals: OwnedBrush[], moves: Array<{ from: Vec3; to: Vec3 }>): Brush[] | null {
  const doc = S.currentDoc.value;
  if (!doc) return null;
  const texture = newBrushTexture();
  const out: Brush[] = [];
  for (const { brush } of originals) {
    const corners = computeBrushGeometry(brush).vertices;
    const mine = moves.filter((m) => corners.some((c) => Math.hypot(c[0] - m.from[0], c[1] - m.from[1], c[2] - m.from[2]) < 1e-3));
    if (mine.length === 0) {
      out.push(brush);
      continue;
    }
    const moved = moveVertices(brush, mine, texture, doc.format);
    if (!moved) return null;
    out.push(moved);
  }
  return out;
}

/** Writes brushes from a vertex drag (inside the drag's undo step). */
export function writeBrushes(brushes: Brush[], raws: Array<{ id: string; raw: string }> = []): void {
  const session = S.session.value;
  if (!session) return;
  session.doc.transact(() => {
    if (brushes.length) replaceBrushes(session.doc, brushes);
    for (const o of raws) setPrimitiveRaw(session.doc, o.id, o.raw);
  }, LOCAL_ORIGIN);
}

/**
 * Edit › Convert Brush Primitives to Brushes: the selected Quake 3 brush
 * primitives become ordinary brushes (same shape and textures, alignment
 * reset), so the vertex, clip and CSG tools can work on them.
 */
export function convertBrushPrimitives(): void {
  const doc = S.currentDoc.value;
  const session = S.session.value;
  if (!doc || !session || !editable()) return;
  const sel = expandSelection(doc, S.selection.value);
  const swaps: Array<{ old: string; entityId: string; brush: Brush }> = [];
  for (const e of doc.entities) {
    const whole = sel.entities.has(e.id) && !isContainerEntity(doc, e.id);
    for (const p of e.primitives) {
      if (p.kind !== "opaque" || !(whole || sel.brushes.has(p.id))) continue;
      const b = brushDefToBrush(p.raw, globalThis.crypto.randomUUID());
      if (b && computeBrushGeometry(b).valid) swaps.push({ old: p.id, entityId: e.id, brush: b });
    }
  }
  if (swaps.length === 0) {
    S.notify("info", "Select Quake 3 brush primitives (brushDef) to convert.");
    return;
  }
  step1((y) => swapBrushes(y, swaps.map((s) => s.old), swaps.map((s) => ({ entityId: s.entityId, primitive: s.brush }))));
  setSelection({ entities: new Set(), brushes: new Set(swaps.map((s) => s.brush.id)) });
  S.notify("info", `Converted ${swaps.length} brush primitive${swaps.length === 1 ? "" : "s"}; their texture alignment starts fresh.`);
}

// ---- brush tool ---------------------------------------------------------------------------------------

/** Enter in the brush tool: a new brush from the convex hull of the placed points. */
export function buildBrushFromPoints(): void {
  const doc = S.currentDoc.value;
  const target = newObjectTarget();
  if (!doc || !target || !editable()) return;
  const pts = S.brushPoints.value;
  const b = brushFromPoints(pts, [], newBrushTexture(), doc.format);
  if (!b) {
    S.notify("info", "Those points do not enclose a volume yet. Place at least four points that are not all on one plane.");
    return;
  }
  step1((d) => swapBrushes(d, [], [{ entityId: target.entityId, primitive: b }]));
  S.brushPoints.value = [];
  setSelection({ entities: new Set(), brushes: new Set([b.id]) });
}

/** Bounds of the selected brushes and point entities (for the scale tool box). */
export function selectionBox(): Bounds | null {
  return selectionBounds() ?? brushesBounds(selectedBrushes().map((b) => b.brush));
}

export { det3 };
