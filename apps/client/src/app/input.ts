import { emptySelection, isContainerEntity, selectionTarget, type Selection } from "../selection";
import type { PickHit, PaneRect } from "../viewer";
import { VIEW_AXES, boxFromDrag, projectedArea, restrictToDominantAxis, snap, type View2D } from "../views";
import type { Bounds, Vec3 } from "@gullymop/mapcore";
import { ui } from "./actions";
import { setSelection, viewer } from "./controller";
import * as E from "./edit";
import * as S from "./store";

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
 * Ctrl + Alt + wheel changes the grid size.
 */

type Drag =
  | { kind: "look"; pane: "3d" }
  | { kind: "orbit"; pivot: Vec3 }
  | { kind: "pan3d"; distance: number; height: number }
  | { kind: "pan2d"; pane: View2D }
  | {
      kind: "move";
      pane: PaneRect["kind"];
      plane: { normal: Vec3; point: Vec3 };
      start: Vec3;
      applied: Vec3;
      vertical: boolean;
      duplicate: boolean;
      started: boolean;
    }
  | { kind: "draw"; pane: PaneRect["kind"]; start: Vec3; plane: { normal: Vec3; point: Vec3 }; bounds: Bounds | null }
  | { kind: "paint" };

const DRAG_THRESHOLD = 4;

let press: { x: number; y: number; button: number; ctrl: boolean; alt: boolean; shift: boolean; pane: PaneRect; hit: PickHit | null } | null = null;
let drag: Drag | null = null;
let last = { x: 0, y: 0 };
let rightHeld = false;
let lastClick = { at: 0, x: 0, y: 0 };

const ctrlOf = (e: MouseEvent | WheelEvent): boolean => e.ctrlKey || e.metaKey;

/** The object a click should pick in this pane: frontmost in 3D, smallest in 2D (TrenchBroom). */
function pickFor(pane: PaneRect, x: number, y: number): PickHit | null {
  const hits = viewer.pickAll(pane.kind, x, y);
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

/** Starts a left-button drag once the mouse has moved far enough. */
function beginLeftDrag(e: PointerEvent): Drag | null {
  if (!press) return null;
  const { pane, hit } = press;
  const doc = S.currentDoc.value;
  if (!doc) return null;

  if (press.ctrl && !isSelected(hit)) return { kind: "paint" };

  if (hit && isSelected(hit)) {
    if (!S.canEdit.value) return null;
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
  else {
    const a = VIEW_AXES[d.pane as View2D];
    raw[a.normal] = 0;
  }
  if (e.shiftKey) raw = restrictToDominantAxis(raw);
  const target: Vec3 = [snap(raw[0], g), snap(raw[1], g), snap(raw[2], g)];
  const delta: Vec3 = [target[0] - d.applied[0], target[1] - d.applied[1], target[2] - d.applied[2]];
  if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) return;
  if (!d.started) {
    // The whole drag becomes one undo step.
    session.undo.stopCapturing();
    session.undo.captureTimeout = 3_600_000;
    if (d.duplicate) E.duplicateForDrag();
    d.started = true;
  }
  d.applied = target;
  E.moveSelection(delta);
}

function updateDraw(d: Extract<Drag, { kind: "draw" }>, e: PointerEvent): void {
  const g = E.step();
  let p: Vec3 | null;
  if (d.pane === "3d") p = viewer.pointOnPlane("3d", e.clientX, e.clientY, d.plane.normal, d.plane.point);
  else p = viewer.worldAt2D(d.pane as View2D, e.clientX, e.clientY);
  if (!p) return;
  const a = [snap(d.start[0], g), snap(d.start[1], g), snap(d.start[2], g)] as Vec3;
  let b = [snap(p[0], g), snap(p[1], g), snap(p[2], g)] as Vec3;
  if (d.pane === "3d") {
    if (e.shiftKey) {
      // Square footprint.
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

function endDrag(commit: boolean): void {
  const d = drag;
  drag = null;
  viewer.setPreviewBox(null);
  if (!d) return;
  if (d.kind === "move" && d.started) {
    const session = S.session.value;
    if (session) {
      if (!commit) session.undo.undo();
      session.undo.stopCapturing();
      session.undo.captureTimeout = 400;
    }
  }
  if (d.kind === "draw" && commit && d.bounds) E.createBrush(d.bounds);
}

/** Esc during a drag cancels it, undoing any move (TrenchBroom). */
ui.cancelDrag = (): boolean => {
  if (!drag || drag.kind === "look" || drag.kind === "orbit" || drag.kind === "pan2d" || drag.kind === "pan3d") return false;
  endDrag(false);
  press = null;
  return true;
};

function onPointerDown(e: PointerEvent): void {
  const pane = viewer.paneAt(e.clientX, e.clientY);
  if (!pane) return;
  S.focusedPane.value = pane.kind;
  viewer.focused = pane.kind;
  (document.activeElement as HTMLElement | null)?.blur?.();
  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  last = { x: e.clientX, y: e.clientY };
  if (e.button === 2) rightHeld = true;

  if (pane.kind === "3d") {
    if (e.button === 2 && e.altKey) {
      const hit = viewer.pickAll("3d", e.clientX, e.clientY)[0];
      const p = viewer.camera3d.position;
      const d = viewer.lookDirection();
      drag = { kind: "orbit", pivot: hit?.point ?? [p.x + d.x * 256, p.y + d.y * 256, p.z + d.z * 256] };
      return;
    }
    if (e.button === 2) {
      drag = { kind: "look", pane: "3d" };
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
  press = {
    x: e.clientX,
    y: e.clientY,
    button: 0,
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

  if (press && !drag && Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_THRESHOLD) {
    drag = beginLeftDrag(e);
    if (!drag) press = null;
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
    case "paint": {
      if (!pane) break;
      const hit = pickFor(pane, e.clientX, e.clientY);
      if (hit && !isSelected(hit)) setSelection(toggleInSelection(S.selection.value, hit, true));
      break;
    }
  }
}

function onPointerUp(e: PointerEvent): void {
  if (e.button === 2) rightHeld = false;
  const el = e.currentTarget as HTMLElement;
  if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
  if (drag) {
    const wasLeft = drag.kind === "move" || drag.kind === "draw" || drag.kind === "paint";
    endDrag(true);
    if (wasLeft) press = null;
    return;
  }
  const p = press;
  press = null;
  if (!p || e.button !== 0 || !S.currentDoc.value) return;
  // A click: select, as in TrenchBroom.
  const doc = S.currentDoc.value;
  const hit = p.hit;
  const now = performance.now();
  const double = now - lastClick.at < 350 && Math.hypot(e.clientX - lastClick.x, e.clientY - lastClick.y) < 6;
  lastClick = { at: now, x: e.clientX, y: e.clientY };
  if (!hit) {
    if (!p.ctrl) setSelection(emptySelection());
    return;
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

/** Wires the mouse to the element that covers the map views. */
export function installMapInput(surface: HTMLElement): () => void {
  const prevent = (e: Event): void => e.preventDefault();
  surface.addEventListener("pointerdown", onPointerDown);
  surface.addEventListener("pointermove", onPointerMove);
  surface.addEventListener("pointerup", onPointerUp);
  surface.addEventListener("pointercancel", () => endDrag(false));
  surface.addEventListener("wheel", onWheel, { passive: false });
  surface.addEventListener("contextmenu", prevent);
  surface.addEventListener("auxclick", prevent);
  return () => {
    surface.removeEventListener("pointerdown", onPointerDown);
    surface.removeEventListener("pointermove", onPointerMove);
    surface.removeEventListener("pointerup", onPointerUp);
    surface.removeEventListener("wheel", onWheel);
    surface.removeEventListener("contextmenu", prevent);
    surface.removeEventListener("auxclick", prevent);
  };
}
