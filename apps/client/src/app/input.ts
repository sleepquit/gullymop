import { facePolygons, getProperty, type Bounds, type Brush, type Vec3 } from "@gullymop/mapcore";
import { emptySelection, expandSelection, isContainerEntity, selectionTarget, type Selection } from "../selection";
import type { PickHit, PaneRect } from "../viewer";
import { VIEW_AXES, boxFromDrag, projectedArea, restrictToDominantAxis, snap, type PaneKind, type View2D } from "../views";
import { mapContextItems, ui } from "./actions";
import { selectionBounds, setSelection, viewer } from "./controller";
import * as E from "./edit";
import * as F from "./faces";
import * as O from "./organize";
import * as Sh from "./shape";
import * as S from "./store";
import * as T from "./tools";

/**
 * Mouse handling in the map views, following TrenchBroom:
 *
 * 3D: right drag looks around, Alt + right drag orbits the point under the
 * cursor, middle drag pans, the wheel moves forward and back (with the right
 * button held it changes fly speed).
 * 2D: right or middle drag pans, the wheel zooms at the cursor.
 * Both: left click selects (Ctrl adds or removes, clicking the void
 * deselects), left drag on a selected object moves it (Alt: vertically in
 * 3D; Shift: along one axis; Ctrl: duplicate first), left drag in empty space
 * with nothing selected draws a new brush, Ctrl + left drag paint-selects.
 * Shift + click selects faces; Shift + drag on a face of a selected brush
 * extrudes it; Alt + click copies the selected face's texture to another.
 * Ctrl + Alt + wheel changes the grid size. Active tools (tools.ts) get the
 * left button first.
 */

type Drag =
  | { kind: "look" }
  | { kind: "orbit"; pivot: Vec3 }
  | { kind: "pan3d"; distance: number; height: number }
  | { kind: "pan2d"; pane: View2D }
  | {
      kind: "move";
      pane: PaneKind;
      plane: { normal: Vec3; point: Vec3 };
      start: Vec3;
      applied: Vec3;
      vertical: boolean;
      duplicate: boolean;
      started: boolean;
    }
  | { kind: "draw"; pane: PaneKind; start: Vec3; plane: { normal: Vec3; point: Vec3 }; bounds: Bounds | null }
  | { kind: "paint" }
  | {
      kind: "extrude";
      /** extrude: move the face; split: Ctrl, make a new brush; slide: Alt, move the face along itself. */
      mode: "extrude" | "split" | "slide";
      pane: PaneKind;
      original: Brush;
      entityId: string;
      faceId: string;
      normal: Vec3;
      origin: Vec3;
      applied: number;
      appliedDelta: string;
      slabId: string;
      started: boolean;
    }
  | { kind: "tool"; drag: T.ToolDrag };

const DRAG_THRESHOLD = 4;

interface Press {
  x: number;
  y: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  pane: PaneRect;
  hit: PickHit | null;
}

let press: Press | null = null;
let drag: Drag | null = null;
let last = { x: 0, y: 0 };
let rightHeld = false;
/** Where the right button went down, to tell a click (context menu) from a look or pan drag. */
let rightPress: { x: number; y: number } | null = null;
let lastClick = { at: 0, x: 0, y: 0 };

const ctrlOf = (e: MouseEvent | WheelEvent): boolean => e.ctrlKey || e.metaKey;

/** The object a click should pick in this pane: frontmost in 3D, smallest in 2D (TrenchBroom). */
function pickFor(pane: PaneRect, x: number, y: number): PickHit | null {
  const locked = O.lockedLayers();
  const layerOf = S.built.value?.layerOf;
  const hits = viewer.pickAll(pane.kind, x, y).filter((h) => locked.size === 0 || !locked.has(layerOf?.get(h.entityId) ?? ""));
  if (hits.length === 0) return null;
  if (pane.kind === "3d") return hits[0]!;
  const scene = S.built.value;
  if (!scene) return hits[0]!;
  let best = hits[0]!;
  let bestArea = Infinity;
  for (const h of hits) {
    const b = scene.objectBounds.get(h.brushId ?? h.entityId);
    const area = b ? projectedArea(pane.kind as View2D, b) : Infinity;
    if (area < bestArea) {
      best = h;
      bestArea = area;
    }
  }
  return best;
}

function isSelected(hit: PickHit | null): boolean {
  const doc = S.currentDoc.value;
  if (!hit || !doc) return false;
  const t = selectionTarget(doc, hit);
  const sel = S.selection.value;
  return t.kind === "brush" ? sel.brushes.has(t.id) || sel.entities.has(hit.entityId) : sel.entities.has(t.id);
}

function toggleInSelection(base: Selection, hit: PickHit, forceAdd = false): Selection {
  const doc = S.currentDoc.value!;
  const next = { entities: new Set(base.entities), brushes: new Set(base.brushes) };
  const t = selectionTarget(doc, hit);
  const set = t.kind === "brush" ? next.brushes : next.entities;
  if (set.has(t.id) && !forceAdd) set.delete(t.id);
  else set.add(t.id);
  return next;
}

// ---- extrusion --------------------------------------------------------------------------

interface ExtrudeTarget {
  brush: Brush;
  entityId: string;
  faceId: string;
  normal: Vec3;
  origin: Vec3;
  polygon: Vec3[];
}

/** The face Shift + drag would extrude: the face under the cursor in 3D, the nearest edge-on face in 2D. */
function extrudeTarget(pane: PaneRect, x: number, y: number): ExtrudeTarget | null {
  const selected = Sh.selectedBrushes();
  if (selected.length === 0) return null;
  if (pane.kind === "3d") {
    const hit = viewer.pickAll("3d", x, y).find((h) => h.brushId && selected.some((s) => s.brush.id === h.brushId));
    if (!hit?.faceId) return null;
    const owned = selected.find((s) => s.brush.id === hit.brushId)!;
    const brush = owned.brush;
    const fp = facePolygons(brush).find((f) => f.face.id === hit.faceId);
    return fp ? { brush, entityId: owned.entityId, faceId: fp.face.id, normal: fp.plane.normal, origin: hit.point, polygon: fp.vertices } : null;
  }
  const a = VIEW_AXES[pane.kind];
  const cursor = viewer.worldAt2D(pane.kind, x, y);
  if (!cursor) return null;
  let best: ExtrudeTarget | null = null;
  let bestD = 10 / viewer.zoom2d;
  for (const { brush, entityId } of selected) {
    for (const fp of facePolygons(brush)) {
      if (Math.abs(fp.plane.normal[a.normal]) > 1e-3) continue; // only faces seen edge-on
      // Distance from the cursor to the face's edge as drawn in this view.
      const d = Math.abs(fp.plane.normal[a.right] * cursor[a.right] + fp.plane.normal[a.up] * cursor[a.up] - fp.plane.dist);
      const xs = fp.vertices.map((v) => v[a.right]);
      const ys = fp.vertices.map((v) => v[a.up]);
      const inside = cursor[a.right] >= Math.min(...xs) - bestD && cursor[a.right] <= Math.max(...xs) + bestD && cursor[a.up] >= Math.min(...ys) - bestD && cursor[a.up] <= Math.max(...ys) + bestD;
      if (inside && d < bestD) {
        bestD = d;
        best = { brush, entityId, faceId: fp.face.id, normal: fp.plane.normal, origin: cursor, polygon: fp.vertices };
      }
    }
  }
  return best;
}

let hoverKey = "";
function showExtrudeHover(t: ExtrudeTarget | null): void {
  const k = t ? `${t.brush.id}/${t.faceId}` : "";
  if (k === hoverKey) return;
  hoverKey = k;
  viewer.setFaceOverlay("extrude-hover", t ? [t.polygon] : [], 0xffd23f, 0.18);
}

/** Distance along the face normal the mouse has dragged it. */
function extrudeDistance(d: Extract<Drag, { kind: "extrude" }>, x: number, y: number): number | null {
  if (d.pane === "3d") {
    const ray = viewer.ray("3d", x, y);
    if (!ray) return null;
    const n = d.normal;
    const r = ray.dir;
    const w: Vec3 = [d.origin[0] - ray.origin[0], d.origin[1] - ray.origin[1], d.origin[2] - ray.origin[2]];
    const b = n[0] * r[0] + n[1] * r[1] + n[2] * r[2];
    const dn = n[0] * w[0] + n[1] * w[1] + n[2] * w[2];
    const er = r[0] * w[0] + r[1] * w[1] + r[2] * w[2];
    const denom = 1 - b * b;
    if (Math.abs(denom) < 1e-4) return null;
    return (b * er - dn) / denom;
  }
  const p = viewer.worldAt2D(d.pane as View2D, x, y);
  if (!p) return null;
  return (p[0] - d.origin[0]) * d.normal[0] + (p[1] - d.origin[1]) * d.normal[1] + (p[2] - d.origin[2]) * d.normal[2];
}

// ---- move guides ---------------------------------------------------------------------------

/** Where the moved selection's center started. */
let traceFrom: Vec3 | null = null;

/**
 * While moving: TrenchBroom's trace line from where the selection started
 * (brighter when held to one axis with Shift), and spikes along the three
 * axes through its center to line it up with other things.
 */
function showMoveGuides(applied: Vec3 | null, restricted: boolean): void {
  if (!applied || !traceFrom) {
    viewer.setLines("move-trace", [], 0);
    viewer.setLines("move-spikes", [], 0);
    traceFrom = null;
    return;
  }
  const to: Vec3 = [traceFrom[0] + applied[0], traceFrom[1] + applied[1], traceFrom[2] + applied[2]];
  viewer.setLines("move-trace", [traceFrom, to], restricted ? 0xffe066 : 0xd9c58a);
  const L = 16384;
  viewer.setLines(
    "move-spikes",
    [
      [to[0] - L, to[1], to[2]], [to[0] + L, to[1], to[2]],
      [to[0], to[1] - L, to[2]], [to[0], to[1] + L, to[2]],
      [to[0], to[1], to[2] - L], [to[0], to[1], to[2] + L],
    ],
    0x8fa8a4,
    true,
  );
}

// ---- soft claims ---------------------------------------------------------------------------

/** Everything the selection moves, by id. */
function selectedIds(): string[] {
  const doc = S.currentDoc.value;
  if (!doc) return [];
  const sel = expandSelection(doc, S.selection.value);
  const ids = [...sel.entities, ...sel.brushes];
  for (const e of doc.entities) if (sel.entities.has(e.id)) for (const p of e.primitives) ids.push(p.id);
  return ids;
}

/** If someone else is dragging any of these, says who (and tells you) and returns true. */
function claimedBy(ids: string[]): boolean {
  const wanted = new Set(ids);
  const peer = S.peers.value.find((p) => p.busy?.some((id) => wanted.has(id)));
  if (!peer) return false;
  S.notify("info", `${peer.name} is moving that right now.`);
  return true;
}

/** While a drag changes things, others see what you hold. */
function claim(ids: string[] | null): void {
  S.session.value?.setBusy(ids);
}

// ---- left drags -------------------------------------------------------------------------

/** Starts a left-button drag once the mouse has moved far enough. */
function beginLeftDrag(e: PointerEvent): Drag | null {
  if (!press) return null;
  const { pane, hit } = press;
  const doc = S.currentDoc.value;
  if (!doc) return null;

  if (press.shift && S.canEdit.value) {
    const target = extrudeTarget(pane, press.x, press.y);
    if (target && claimedBy([target.brush.id])) return null;
    if (target) {
      return {
        kind: "extrude",
        mode: press.ctrl ? "split" : press.alt ? "slide" : "extrude",
        pane: pane.kind,
        original: target.brush,
        entityId: target.entityId,
        faceId: target.faceId,
        normal: target.normal,
        origin: target.origin,
        applied: 0,
        appliedDelta: "0,0,0",
        slabId: globalThis.crypto.randomUUID(),
        started: false,
      };
    }
    return null;
  }

  if (press.ctrl && !isSelected(hit)) return { kind: "paint" };

  if (hit && isSelected(hit)) {
    if (!S.canEdit.value) return null;
    // Someone else is dragging this right now: leave it to them (a copy is fine).
    if (!press.ctrl && claimedBy(selectedIds())) return null;
    if (pane.kind === "3d") {
      const [fx, fy] = viewer.horizontalForward();
      return {
        kind: "move",
        pane: "3d",
        plane: { normal: e.altKey ? [-fx, -fy, 0] : [0, 0, 1], point: hit.point },
        start: hit.point,
        applied: [0, 0, 0],
        vertical: e.altKey,
        duplicate: press.ctrl,
        started: false,
      };
    }
    const a = VIEW_AXES[pane.kind as View2D];
    const start = viewer.worldAt2D(pane.kind as View2D, press.x, press.y);
    if (!start) return null;
    const normal: Vec3 = [0, 0, 0];
    normal[a.normal] = 1;
    return { kind: "move", pane: pane.kind, plane: { normal, point: start }, start, applied: [0, 0, 0], vertical: false, duplicate: press.ctrl, started: false };
  }

  // Empty space (or an unselected object) with nothing selected: draw a brush.
  const nothingSelected = S.selection.value.brushes.size + S.selection.value.entities.size === 0;
  if (!nothingSelected || !S.canEdit.value) return null;
  if (pane.kind === "3d") {
    const g = E.step();
    const z = hit ? snap(hit.point[2], g) : 0;
    const start = viewer.pointOnPlane("3d", press.x, press.y, [0, 0, 1], [0, 0, z]);
    if (!start) return null;
    return { kind: "draw", pane: "3d", start, plane: { normal: [0, 0, 1], point: [0, 0, z] }, bounds: null };
  }
  const start = viewer.worldAt2D(pane.kind as View2D, press.x, press.y);
  if (!start) return null;
  return { kind: "draw", pane: pane.kind, start, plane: { normal: [0, 0, 1], point: start }, bounds: null };
}

function startUndoGroup(): void {
  const session = S.session.value;
  if (!session) return;
  session.undo.stopCapturing();
  session.undo.captureTimeout = 3_600_000;
}

function updateMove(d: Extract<Drag, { kind: "move" }>, e: PointerEvent): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  if (!session || !doc) return;
  let p: Vec3 | null;
  if (d.pane === "3d") {
    // Alt switches between sliding on the floor plane and moving up and down, mid-drag too.
    if (e.altKey !== d.vertical) {
      const [fx, fy] = viewer.horizontalForward();
      const at: Vec3 = [d.start[0] + d.applied[0], d.start[1] + d.applied[1], d.start[2] + d.applied[2]];
      d.plane = { normal: e.altKey ? [-fx, -fy, 0] : [0, 0, 1], point: at };
      d.start = [at[0] - d.applied[0], at[1] - d.applied[1], at[2] - d.applied[2]];
      d.vertical = e.altKey;
    }
    p = viewer.pointOnPlane("3d", e.clientX, e.clientY, d.plane.normal, d.plane.point);
  } else {
    p = viewer.worldAt2D(d.pane as View2D, e.clientX, e.clientY);
  }
  if (!p) return;
  const g = E.step();
  let raw: Vec3 = [p[0] - d.start[0], p[1] - d.start[1], p[2] - d.start[2]];
  if (d.pane === "3d") raw = d.vertical ? [0, 0, raw[2]] : [raw[0], raw[1], 0];
  else raw[VIEW_AXES[d.pane as View2D].normal] = 0;
  if (e.shiftKey) raw = restrictToDominantAxis(raw);
  const target: Vec3 = [snap(raw[0], g), snap(raw[1], g), snap(raw[2], g)];
  const delta: Vec3 = [target[0] - d.applied[0], target[1] - d.applied[1], target[2] - d.applied[2]];
  if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) return;
  if (!d.started) {
    // The whole drag becomes one undo step.
    startUndoGroup();
    if (d.duplicate) E.duplicateForDrag();
    d.started = true;
    claim(selectedIds());
    const b = selectionBounds();
    traceFrom = b ? [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2] : null;
  }
  d.applied = target;
  E.moveSelection(delta);
  showMoveGuides(d.applied, e.shiftKey);
}

function updateDraw(d: Extract<Drag, { kind: "draw" }>, e: PointerEvent): void {
  const g = E.step();
  const p = d.pane === "3d" ? viewer.pointOnPlane("3d", e.clientX, e.clientY, d.plane.normal, d.plane.point) : viewer.worldAt2D(d.pane as View2D, e.clientX, e.clientY);
  if (!p) return;
  const a = [snap(d.start[0], g), snap(d.start[1], g), snap(d.start[2], g)] as Vec3;
  let b = [snap(p[0], g), snap(p[1], g), snap(p[2], g)] as Vec3;
  if (d.pane === "3d") {
    if (e.shiftKey) {
      const side = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      b = [a[0] + Math.sign(b[0] - a[0] || 1) * side, a[1] + Math.sign(b[1] - a[1] || 1) * side, b[2]];
    }
    d.bounds = boxFromDrag(a, b, g, { 2: [a[2], a[2] + Math.max(g, 1)] });
  } else {
    const ax = VIEW_AXES[d.pane as View2D];
    d.bounds = boxFromDrag(a, b, g, { [ax.normal]: E.drawDepth(ax.normal) });
  }
  viewer.setPreviewBox(d.bounds);
}

/** Where the mouse is on the dragged face's plane (for sliding a face). */
function slideDelta(d: Extract<Drag, { kind: "extrude" }>, x: number, y: number): Vec3 | null {
  const n = d.normal;
  let p: Vec3 | null;
  if (d.pane === "3d") {
    const ray = viewer.ray("3d", x, y);
    if (!ray) return null;
    const denom = n[0] * ray.dir[0] + n[1] * ray.dir[1] + n[2] * ray.dir[2];
    if (Math.abs(denom) < 1e-4) return null;
    const t = (n[0] * (d.origin[0] - ray.origin[0]) + n[1] * (d.origin[1] - ray.origin[1]) + n[2] * (d.origin[2] - ray.origin[2])) / denom;
    p = [ray.origin[0] + ray.dir[0] * t, ray.origin[1] + ray.dir[1] * t, ray.origin[2] + ray.dir[2] * t];
  } else {
    p = viewer.worldAt2D(d.pane as View2D, x, y);
    if (p) p[VIEW_AXES[d.pane as View2D].normal] = d.origin[VIEW_AXES[d.pane as View2D].normal];
  }
  if (!p) return null;
  const raw: Vec3 = [p[0] - d.origin[0], p[1] - d.origin[1], p[2] - d.origin[2]];
  // Keep it in the face's plane, then on the grid.
  const along = raw[0] * n[0] + raw[1] * n[1] + raw[2] * n[2];
  const step = E.step();
  return raw.map((v, i) => snap(v - along * n[i]!, step)) as Vec3;
}

function updateExtrude(d: Extract<Drag, { kind: "extrude" }>, e: PointerEvent): void {
  if (d.mode === "slide") {
    const delta = slideDelta(d, e.clientX, e.clientY);
    if (!delta || delta.join(",") === d.appliedDelta) return;
    if (!d.started) {
      startUndoGroup();
      d.started = true;
      claim([d.original.id]);
    }
    if (Sh.slideFace(d.original, d.faceId, delta)) d.appliedDelta = delta.join(",");
    return;
  }
  const raw = extrudeDistance(d, e.clientX, e.clientY);
  if (raw === null) return;
  const dist = snap(raw, E.step());
  if (dist === d.applied) return;
  if (!d.started) {
    startUndoGroup();
    d.started = true;
    claim([d.original.id, d.slabId]);
  }
  const ok = d.mode === "split" ? Sh.extrudeSplit(d.original, d.entityId, d.faceId, dist, d.slabId) : Sh.extrude(d.original, d.faceId, dist);
  if (ok) d.applied = dist;
}

function endDrag(commit: boolean): void {
  const d = drag;
  drag = null;
  viewer.setPreviewBox(null);
  if (!d) return;
  if (d.kind === "tool") {
    T.toolPointerUp(d.drag, !commit);
    return;
  }
  if ((d.kind === "move" || d.kind === "extrude") && d.started) {
    claim(null);
    showMoveGuides(null, false);
    const session = S.session.value;
    if (session) {
      if (!commit) session.undo.undo();
      session.undo.stopCapturing();
      session.undo.captureTimeout = 400;
    }
  }
  if (d.kind === "draw" && commit && d.bounds) E.createBrush(d.bounds);
  // After an extrude split the new brush is selected, as in TrenchBroom.
  if (d.kind === "extrude" && d.mode === "split" && commit && d.applied !== 0) {
    setSelection({ entities: new Set(), brushes: new Set([d.slabId]) });
  }
}

/** Esc during a drag cancels it, undoing any change (TrenchBroom). */
ui.cancelDrag = (): boolean => {
  if (!drag || drag.kind === "look" || drag.kind === "orbit" || drag.kind === "pan2d" || drag.kind === "pan3d") return false;
  endDrag(false);
  press = null;
  return true;
};

// ---- events ---------------------------------------------------------------------------------

function onPointerDown(e: PointerEvent): void {
  const pane = viewer.paneAt(e.clientX, e.clientY);
  if (!pane) return;
  S.focusedPane.value = pane.kind;
  viewer.focused = pane.kind;
  (document.activeElement as HTMLElement | null)?.blur?.();
  try {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  } catch {
    // The pointer is already gone (or was synthetic); the drag still works without capture.
  }
  last = { x: e.clientX, y: e.clientY };
  if (e.button === 2) {
    rightHeld = true;
    rightPress = { x: e.clientX, y: e.clientY };
  }

  if (pane.kind === "3d") {
    if (e.button === 2 && e.altKey) {
      const hit = viewer.pickAll("3d", e.clientX, e.clientY)[0];
      const p = viewer.camera3d.position;
      const d = viewer.lookDirection();
      drag = { kind: "orbit", pivot: hit?.point ?? [p.x + d.x * 256, p.y + d.y * 256, p.z + d.z * 256] };
      return;
    }
    if (e.button === 2) {
      drag = { kind: "look" };
      return;
    }
    if (e.button === 1) {
      const hit = viewer.pickAll("3d", e.clientX, e.clientY)[0];
      drag = { kind: "pan3d", distance: hit ? Math.max(32, hit.distance) : 256, height: pane.h };
      e.preventDefault();
      return;
    }
  } else if (e.button === 1 || e.button === 2) {
    drag = { kind: "pan2d", pane: pane.kind };
    e.preventDefault();
    return;
  }
  if (e.button !== 0) return;

  if (S.tool.value && S.currentDoc.value) {
    const r = T.toolPointerDown(pane, e);
    if (r === "handled") {
      press = null;
      return;
    }
    if (r) {
      drag = { kind: "tool", drag: r };
      press = null;
      return;
    }
  }

  press = {
    x: e.clientX,
    y: e.clientY,
    ctrl: ctrlOf(e),
    alt: e.altKey,
    shift: e.shiftKey,
    pane,
    hit: S.currentDoc.value ? pickFor(pane, e.clientX, e.clientY) : null,
  };
}

function onPointerMove(e: PointerEvent): void {
  const pane = viewer.paneAt(e.clientX, e.clientY);
  if (pane && !drag && !press && S.focusedPane.value !== pane.kind) {
    // Focus follows the mouse, as in TrenchBroom.
    S.focusedPane.value = pane.kind;
    viewer.focused = pane.kind;
  }
  const dx = e.clientX - last.x;
  const dy = e.clientY - last.y;
  last = { x: e.clientX, y: e.clientY };
  if (pane) {
    S.mouse.pane = pane.kind;
    S.mouse.x = e.clientX;
    S.mouse.y = e.clientY;
  }

  if (!drag && !press) {
    // Shift shows which face Shift + drag would extrude.
    showExtrudeHover(e.shiftKey && pane && !S.tool.value && S.canEdit.value ? extrudeTarget(pane, e.clientX, e.clientY) : null);
  }

  if (press && !drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_THRESHOLD) {
    drag = beginLeftDrag(e);
    if (!drag) press = null;
    else showExtrudeHover(null);
  }
  if (!drag) return;
  switch (drag.kind) {
    case "look":
      viewer.look(dx, dy);
      break;
    case "orbit":
      viewer.orbit(drag.pivot, dx, dy);
      break;
    case "pan3d":
      viewer.pan3D(dx, dy, drag.distance, drag.height);
      break;
    case "pan2d":
      viewer.pan2D(drag.pane, dx, dy);
      break;
    case "move":
      updateMove(drag, e);
      break;
    case "draw":
      updateDraw(drag, e);
      break;
    case "extrude":
      updateExtrude(drag, e);
      break;
    case "tool":
      T.toolPointerMove(drag.drag, e);
      break;
    case "paint": {
      if (!pane) break;
      const hit = pickFor(pane, e.clientX, e.clientY);
      if (hit && !isSelected(hit)) setSelection(toggleInSelection(S.selection.value, hit, true));
      break;
    }
  }
}

function clickFace(p: Press, double: boolean): void {
  const hit = p.hit;
  if (!hit?.brushId || !hit.faceId) {
    if (!p.ctrl) F.setFaceSelection(new Set());
    return;
  }
  const next = p.ctrl ? new Set(S.faceSelection.value) : new Set<string>();
  if (double) {
    // Shift + double click: every face of the brush.
    const doc = S.currentDoc.value!;
    const brush = doc.entities.flatMap((x) => x.primitives).find((x) => x.id === hit.brushId);
    if (brush?.kind === "brush") for (const f of brush.faces) next.add(F.faceKey(brush.id, f.id));
  } else {
    const k = F.faceKey(hit.brushId, hit.faceId);
    if (next.has(k)) next.delete(k);
    else next.add(k);
  }
  F.setFaceSelection(next);
}

function onPointerUp(e: PointerEvent): void {
  if (e.button === 2) {
    rightHeld = false;
    const rp = rightPress;
    rightPress = null;
    if (rp && Math.hypot(e.clientX - rp.x, e.clientY - rp.y) <= DRAG_THRESHOLD && S.currentDoc.value) {
      // A right click (not a look or pan drag) opens the map view's context menu.
      drag = null;
      S.contextMenu.value = { x: e.clientX, y: e.clientY, items: mapContextItems() };
      const el = e.currentTarget as HTMLElement;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      return;
    }
  }
  const el = e.currentTarget as HTMLElement;
  if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
  if (drag) {
    const wasLeft = drag.kind === "move" || drag.kind === "draw" || drag.kind === "paint" || drag.kind === "extrude" || drag.kind === "tool";
    endDrag(true);
    if (wasLeft) press = null;
    return;
  }
  const p = press;
  press = null;
  if (!p || e.button !== 0 || !S.currentDoc.value) return;
  const doc = S.currentDoc.value;
  const hit = p.hit;
  const now = performance.now();
  const double = now - lastClick.at < 350 && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 6;
  lastClick = { at: now, x: e.clientX, y: e.clientY };

  // Shift + click selects faces (3D, as in TrenchBroom).
  if (p.shift && p.pane.kind === "3d") {
    clickFace(p, double);
    return;
  }
  // Alt + click copies the selected face's texture onto the clicked face (Alt + Ctrl: texture only).
  if (p.alt && hit?.brushId && hit.faceId && S.faceSelection.value.size > 0) {
    F.transferTo(hit.brushId, hit.faceId, p.ctrl);
    return;
  }
  if (!hit) {
    // Double click in empty space closes an open group.
    if (double && O.hasOpenGroup()) O.closeGroups();
    if (!p.ctrl) E.deselectAll();
    return;
  }
  // Double click on a closed group opens it (TrenchBroom), so its insides can be picked.
  if (double) {
    const target = selectionTarget(doc, hit);
    const ent = target.kind === "entity" ? doc.entities.find((x) => x.id === target.id) : undefined;
    if (ent && getProperty(ent, "_tb_type") === "_tb_group") {
      O.openGroup(ent);
      setSelection(toggleInSelection(emptySelection(), hit));
      return;
    }
  }
  if (double && hit.brushId && !isContainerEntity(doc, hit.entityId)) {
    // Double click on a brush of an entity selects the whole entity.
    setSelection({ entities: new Set([hit.entityId]), brushes: new Set() });
    return;
  }
  if (double && hit.brushId) {
    E.selectSiblings();
    return;
  }
  if (p.ctrl) setSelection(toggleInSelection(S.selection.value, hit));
  else setSelection(toggleInSelection(emptySelection(), hit));
}

function onWheel(e: WheelEvent): void {
  const pane = viewer.paneAt(e.clientX, e.clientY);
  if (!pane) return;
  e.preventDefault();
  const steps = -Math.sign(e.deltaY) * Math.min(3, Math.max(1, Math.abs(e.deltaY) / 100));
  if (ctrlOf(e) && e.altKey) {
    E.changeGrid(steps > 0 ? 1 : -1);
    return;
  }
  if (pane.kind === "3d") {
    if (rightHeld) {
      viewer.changeFlySpeed(steps);
      return;
    }
    const hit = viewer.pickAll("3d", e.clientX, e.clientY)[0];
    const distance = hit ? hit.distance : 512;
    const toward = S.wheelTowardCursor.value ? viewer.rayDirection(e.clientX, e.clientY) : undefined;
    viewer.dolly(steps * Math.max(16, distance * 0.15), toward);
    return;
  }
  viewer.zoom2DAt(pane.kind, e.clientX, e.clientY, Math.pow(1.2, steps));
}

function onKeyUp(e: KeyboardEvent): void {
  if (e.key === "Shift") showExtrudeHover(null);
}

// ---- touch ----------------------------------------------------------------------------------

/**
 * One finger acts as the left mouse button (a pen is a mouse already). Two
 * fingers navigate: in 2D they pan and pinch to zoom; in 3D they look around
 * and pinch to move forward or back.
 */
const touches = new Map<number, { x: number; y: number }>();
let gesture: { pane: PaneKind; mid: { x: number; y: number }; dist: number } | null = null;

function touchState(): { mid: { x: number; y: number }; dist: number } {
  const [a, b] = [...touches.values()] as [{ x: number; y: number }, { x: number; y: number }];
  return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
}

function onTouchDown(e: PointerEvent): void {
  if (e.pointerType !== "touch") return onPointerDown(e);
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 1) return onPointerDown(e);
  if (touches.size === 2) {
    // A second finger: whatever the first one started is called off.
    if (drag) endDrag(false);
    press = null;
    const pane = viewer.paneAt(e.clientX, e.clientY);
    if (pane) gesture = { pane: pane.kind, ...touchState() };
  }
}

function onTouchMove(e: PointerEvent): void {
  if (e.pointerType !== "touch" || !touches.has(e.pointerId)) return onPointerMove(e);
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!gesture) return onPointerMove(e);
  if (touches.size < 2) return;
  const now = touchState();
  const dx = now.mid.x - gesture.mid.x;
  const dy = now.mid.y - gesture.mid.y;
  const zoom = now.dist / gesture.dist;
  if (gesture.pane === "3d") {
    // The scene follows the fingers.
    viewer.look(-dx, -dy);
    viewer.dolly((now.dist - gesture.dist) * 1.5);
  } else {
    viewer.pan2D(gesture.pane, dx, dy);
    viewer.zoom2DAt(gesture.pane, now.mid.x, now.mid.y, zoom);
  }
  gesture = { ...gesture, ...now };
}

function onTouchUp(e: PointerEvent): void {
  if (e.pointerType !== "touch") return onPointerUp(e);
  touches.delete(e.pointerId);
  if (gesture) {
    if (touches.size === 0) gesture = null;
    return;
  }
  onPointerUp(e);
}

/** Wires the mouse to the element that covers the map views. */
export function installMapInput(surface: HTMLElement): () => void {
  const prevent = (e: Event): void => e.preventDefault();
  const cancel = (e: PointerEvent): void => {
    touches.delete(e.pointerId);
    if (touches.size === 0) gesture = null;
    endDrag(false);
  };
  surface.addEventListener("pointerdown", onTouchDown);
  surface.addEventListener("pointermove", onTouchMove);
  surface.addEventListener("pointerup", onTouchUp);
  surface.addEventListener("pointercancel", cancel);
  surface.addEventListener("wheel", onWheel, { passive: false });
  surface.addEventListener("contextmenu", prevent);
  surface.addEventListener("auxclick", prevent);
  window.addEventListener("keyup", onKeyUp);
  return () => {
    surface.removeEventListener("pointerdown", onTouchDown);
    surface.removeEventListener("pointermove", onTouchMove);
    surface.removeEventListener("pointerup", onTouchUp);
    surface.removeEventListener("pointercancel", cancel);
    surface.removeEventListener("wheel", onWheel);
    surface.removeEventListener("contextmenu", prevent);
    surface.removeEventListener("auxclick", prevent);
    window.removeEventListener("keyup", onKeyUp);
  };
}
