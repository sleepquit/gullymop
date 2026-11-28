import {
  LOCAL_ORIGIN,
  addEntity,
  deleteBrushes,
  deleteEntities,
  insertObjects,
  moveBrushes,
  moveEntities,
  removeProperty,
  setProperty,
  setTexture,
} from "@gullymop/doc";
import { createBoxBrush, flattenEntityDef, formatNumber, getProperty, isPointEntity, type Bounds, type Vec3 } from "@gullymop/mapcore";
import { collectTextureNames } from "../meshbuild";
import {
  duplicateObjects,
  hasObjects,
  isEmptyObjects,
  offsetObjects,
  parseClipboard,
  selectionOf,
  selectionToMapText,
  type NewObjects,
} from "../objects";
import { emptySelection, getOpenGroups, isContainerEntity, isEmpty, movableIds, type Selection } from "../selection";
import { VIEW_AXES, axisVector, nextGrid, snap, type PaneKind } from "../views";
import { parseLineNumbers, selectionAtLines } from "../linenumbers";
import { selectionBounds, setSelection, settleUndoSelection, updateHighlights, viewer } from "./controller";
import { applyTextureToFaces } from "./faces";
import { newObjectTarget } from "./organize";
import * as S from "./store";

/**
 * Editing commands. Each one is a single shared-document transaction, so it
 * is one undo step for this user and atomic for everyone else.
 */

export const editable = (): boolean => {
  if (S.canEdit.value) return true;
  if (S.session.value?.role === "spectator") S.notify("info", "You are watching this room; spectators cannot edit.");
  else if (!S.session.value && S.currentDoc.value) S.notify("info", "This map is only being viewed. Start a room with it to edit (File › Start a room with this map).");
  return false;
};

/** The grid step for keyboard and mouse moves (1 when snapping is off). */
export const step = (): number => (S.snapToGrid.value ? S.grid.value : 1);

export function setGrid(size: number): void {
  S.grid.value = size;
  S.persist("grid", size);
  viewer.setGrid(size, S.showGrid.value);
}

export function changeGrid(direction: 1 | -1): void {
  setGrid(nextGrid(S.grid.value, direction));
}

export function toggleShowGrid(): void {
  S.showGrid.value = !S.showGrid.value;
  S.persist("showGrid", S.showGrid.value);
  viewer.setGrid(S.grid.value, S.showGrid.value);
}

export function toggleSnap(): void {
  S.snapToGrid.value = !S.snapToGrid.value;
  S.persist("snap", S.snapToGrid.value);
}

/** Moves the selection by `delta` (one undoable step unless a drag is grouping steps). */
export function moveSelection(delta: Vec3): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  if (!session || !doc) return;
  const { entityIds, brushIds } = movableIds(doc, S.selection.value);
  const realEntities = entityIds.filter((id) => !isContainerEntity(doc, id));
  const options = { textureLock: S.textureLock.value };
  if (realEntities.length) moveEntities(session.doc, realEntities, delta, options);
  if (brushIds.length) moveBrushes(session.doc, brushIds, delta, options);
}

/** Inserts new objects and selects them. */
export function insertAndSelect(objects: NewObjects): void {
  const session = S.session.value;
  if (!session || isEmptyObjects(objects)) return;
  session.undo.stopCapturing();
  insertObjects(session.doc, objects);
  session.undo.stopCapturing();
  setSelection(selectionOf(objects));
}

/** Direction of an arrow or page key in a pane, per TrenchBroom's table. */
export function keyDirection(pane: PaneKind, key: "up" | "down" | "left" | "right" | "pgup" | "pgdown"): Vec3 {
  if (pane === "3d") {
    const [fx, fy] = viewer.horizontalForward();
    const axis = (x: number, y: number): Vec3 => (Math.abs(x) >= Math.abs(y) ? [Math.sign(x), 0, 0] : [0, Math.sign(y), 0]);
    switch (key) {
      case "up":
        return axis(fx, fy);
      case "down":
        return axis(-fx, -fy);
      case "right":
        return axis(fy, -fx);
      case "left":
        return axis(-fy, fx);
      case "pgup":
        return [0, 0, 1];
      case "pgdown":
        return [0, 0, -1];
    }
  }
  const a = VIEW_AXES[pane];
  switch (key) {
    case "up":
      return axisVector(a.up, 1);
    case "down":
      return axisVector(a.up, -1);
    case "right":
      return axisVector(a.right, 1);
    case "left":
      return axisVector(a.right, -1);
    case "pgup":
      return axisVector(a.normal, -a.normalSign);
    case "pgdown":
      return axisVector(a.normal, a.normalSign);
  }
}

export function nudge(dir: Vec3, duplicate: boolean): void {
  const doc = S.currentDoc.value;
  if (!doc || isEmpty(S.selection.value) || !editable()) return;
  const d = step();
  const delta: Vec3 = [dir[0] * d, dir[1] * d, dir[2] * d];
  if (duplicate) {
    insertAndSelect(duplicateObjects(doc, S.selection.value, delta, S.textureLock.value));
    return;
  }
  S.session.value?.undo.stopCapturing();
  moveSelection(delta);
}

/** Ctrl + drag: copies the selection in place (inside the drag's undo step) and selects the copies. */
export function duplicateForDrag(): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  if (!session || !doc) return;
  const objects = duplicateObjects(doc, S.selection.value);
  if (isEmptyObjects(objects)) return;
  insertObjects(session.doc, objects);
  setSelection(selectionOf(objects));
}

export function duplicateSelection(): void {
  const doc = S.currentDoc.value;
  if (!doc || !hasObjects(doc, S.selection.value) || !editable()) return;
  insertAndSelect(duplicateObjects(doc, S.selection.value));
  S.notify("info", "Duplicated in place. Move the copy with the arrow keys or by dragging.");
}

export function deleteSelection(): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  if (!session || !doc || isEmpty(S.selection.value) || !editable()) return;
  const { entityIds, brushIds } = movableIds(doc, S.selection.value);
  session.undo.stopCapturing();
  session.doc.transact(() => {
    if (brushIds.length) deleteBrushes(session.doc, brushIds);
    if (entityIds.length) deleteEntities(session.doc, entityIds);
  }, LOCAL_ORIGIN);
  session.undo.stopCapturing();
  setSelection(emptySelection());
}

// ---- selection commands ----------------------------------------------------------

/** Everything visible and selectable: loose brushes and real entities. */
function allObjects(): Selection {
  const doc = S.currentDoc.value;
  const scene = S.built.value;
  const sel = emptySelection();
  if (!doc || !scene) return sel;
  const hidden = S.hiddenLayers.value;
  const layerOf = new Map<string, string>();
  for (const p of scene.points) layerOf.set(p.entityId, p.layerId);
  const open = getOpenGroups();
  for (const e of doc.entities) {
    // Things inside a closed group are selected through the group.
    const parent = getProperty(e, "_tb_group");
    if (parent !== undefined && !open.has(parent)) continue;
    if (isContainerEntity(doc, e.id)) {
      for (const p of e.primitives) if (scene.objectBounds.has(p.id)) sel.brushes.add(p.id);
    } else if (e.primitives.length > 0 || scene.objectBounds.has(e.id)) {
      if (hidden.has(layerOf.get(e.id) ?? "")) continue;
      sel.entities.add(e.id);
    }
  }
  return sel;
}

export function selectAll(): void {
  setSelection(allObjects());
}

export function deselectAll(): void {
  setSelection(emptySelection());
  if (S.faceSelection.value.size > 0) {
    S.faceSelection.value = new Set();
    updateHighlights();
  }
}

export function invertSelection(): void {
  const all = allObjects();
  const cur = S.selection.value;
  setSelection({
    brushes: new Set([...all.brushes].filter((id) => !cur.brushes.has(id))),
    entities: new Set([...all.entities].filter((id) => !cur.entities.has(id))),
  });
}

/** Select every brush of the entities the selected brushes belong to (Ctrl+B, or double click). */
export function selectSiblings(): void {
  const doc = S.currentDoc.value;
  if (!doc) return;
  const next = emptySelection();
  for (const e of doc.entities) {
    const hit = e.primitives.some((p) => S.selection.value.brushes.has(p.id)) || S.selection.value.entities.has(e.id);
    if (!hit) continue;
    if (isContainerEntity(doc, e.id)) for (const p of e.primitives) next.brushes.add(p.id);
    else next.entities.add(e.id);
  }
  setSelection(next);
}

export function focusSelection(): void {
  const b = selectionBounds();
  if (b) viewer.focusOn(b);
  else S.notify("info", "Select something first.");
}

export function frameAll(): void {
  viewer.frameBounds(S.built.value?.bounds ?? null);
}

// ---- clipboard ------------------------------------------------------------------------

export async function copySelection(cut = false): Promise<void> {
  const doc = S.currentDoc.value;
  if (!doc || !hasObjects(doc, S.selection.value)) return;
  const text = selectionToMapText(doc, S.selection.value);
  clipboardFallback = text;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    /* the in-page copy above still works for pasting here */
  }
  if (cut) deleteSelection();
}

/** Used when the browser will not let us read the system clipboard. */
let clipboardFallback = "";

/** Pastes map text. At the original position, or centered where the camera looks. */
export async function paste(atOriginal: boolean): Promise<void> {
  const doc = S.currentDoc.value;
  if (!doc || !editable()) return;
  let text = "";
  try {
    text = await navigator.clipboard.readText();
  } catch {
    text = clipboardFallback;
  }
  if (!text.trim()) text = clipboardFallback;
  const world = doc.entities[0];
  if (!world) return;
  const parsed = parseClipboard(text, world.id);
  if (!parsed) {
    S.notify("warn", "The clipboard does not hold map objects.");
    return;
  }
  if (parsed.format !== doc.format) {
    S.notify("warn", `Pasted ${parsed.format === "valve" ? "Valve 220" : "Standard"} brushes into a ${doc.format === "valve" ? "Valve 220" : "Standard"} map; texture alignment may need fixing.`);
  }
  let objects = parsed.objects;
  if (!atOriginal) {
    // As in TrenchBroom: on the surface under the mouse in 3D, under the cursor in 2D; else where the 3D view looks.
    const before = boundsOfObjects(objects);
    const target = mouseTarget() ?? viewTarget();
    if (before && target) {
      const g = step();
      const delta: Vec3 = [
        snap(target[0] - (before.min[0] + before.max[0]) / 2, g),
        snap(target[1] - (before.min[1] + before.max[1]) / 2, g),
        snap(target[2] - before.min[2], g),
      ];
      objects = offsetObjects(objects, delta, S.textureLock.value);
    }
  }
  insertAndSelect(objects);
}

function boundsOfObjects(o: NewObjects): Bounds | null {
  const pts: Vec3[] = [];
  for (const { primitive } of o.primitives) if (primitive.kind === "brush") for (const f of primitive.faces) pts.push(...f.points);
  for (const e of o.entities) {
    for (const p of e.primitives) if (p.kind === "brush") for (const f of p.faces) pts.push(...f.points);
    const origin = e.properties.find(([k]) => k === "origin")?.[1]?.split(/\s+/).map(Number);
    if (origin && origin.length >= 3 && origin.every(Number.isFinite)) pts.push([origin[0]!, origin[1]!, origin[2]!]);
  }
  if (pts.length === 0) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of pts) for (let i = 0; i < 3; i++) {
    min[i] = Math.min(min[i]!, p[i]!);
    max[i] = Math.max(max[i]!, p[i]!);
  }
  return { min, max };
}

/** The point under the mouse in the last map view it was over. */
export function mouseTarget(): Vec3 | null {
  const m = S.mouse;
  if (!m.pane || !viewer.paneAt(m.x, m.y)) return null;
  if (m.pane === "3d") return viewer.pickAll("3d", m.x, m.y)[0]?.point ?? null;
  const p = viewer.worldAt2D(m.pane, m.x, m.y);
  const b = S.lastSelectionBounds.value;
  if (p && b) p[VIEW_AXES[m.pane].normal] = b.min[VIEW_AXES[m.pane].normal];
  return p;
}

/** Where new things go when there is no mouse position: what the 3D camera looks at. */
export function viewTarget(): Vec3 | null {
  const r = viewer.paneRect("3d");
  if (r) {
    const hit = viewer.pickAll("3d", r.x + r.w / 2, r.y + r.h / 2)[0];
    if (hit) return hit.point;
  }
  const p = viewer.camera3d.position;
  const d = viewer.lookDirection();
  return [p.x + d.x * 256, p.y + d.y * 256, p.z + d.z * 256];
}

// ---- creating things ---------------------------------------------------------------------

/** The texture new brushes get: the current material, or something sensible. */
export function newBrushTexture(): string {
  const doc = S.currentDoc.value;
  const current = S.currentTexture.value;
  if (current) return current;
  const fromMap = doc ? collectTextureNames(doc).find((n) => !n.startsWith("__") && !/^(clip|skip|trigger|hint)$/i.test(n)) : undefined;
  return fromMap ?? "__TB_empty";
}

export function createBrush(bounds: Bounds): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  const target = newObjectTarget();
  if (!session || !doc || !target || !editable()) return;
  const brush = createBoxBrush(bounds.min, bounds.max, newBrushTexture(), { format: doc.format });
  insertAndSelect({ primitives: [{ entityId: target.entityId, primitive: brush }], entities: [] });
}

/** Adds a point entity (from the entity browser) at a point, snapped to the grid. */
export function createPointEntity(cls: string, at?: Vec3): void {
  const session = S.session.value;
  if (!session || !editable()) return;
  const where = at ?? viewTarget() ?? [0, 0, 0];
  const g = step();
  const def = S.entityDefs.value ? flattenEntityDef(S.entityDefs.value, cls) : undefined;
  if (def && !isPointEntity(def)) {
    S.notify("info", `${cls} is a brush entity. Select brushes and use “Make ${cls}” in the entity browser.`);
    return;
  }
  // Sit on the surface: lift by the bottom of the entity's box.
  const lift = def?.size ? -def.size.min[2] : 0;
  const origin: Vec3 = [snap(where[0], g), snap(where[1], g), snap(where[2] + lift, g)];
  const properties: Array<[string, string]> = [["classname", cls], ["origin", origin.map(formatNumber).join(" ")], ...(newObjectTarget()?.props ?? [])];
  const id = globalThis.crypto.randomUUID();
  session.undo.stopCapturing();
  addEntity(session.doc, { id, properties, primitives: [] });
  session.undo.stopCapturing();
  setSelection({ entities: new Set([id]), brushes: new Set() });
}

/** Turns the selected loose brushes into a brush entity of class `cls` (like TrenchBroom's "Create func_door"). */
export function makeBrushEntity(cls: string): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  if (!session || !doc || !editable()) return;
  const ids = [...S.selection.value.brushes];
  if (ids.length === 0) {
    S.notify("info", `Select one or more brushes first, then make them a ${cls}.`);
    return;
  }
  const prims = doc.entities.flatMap((e) => e.primitives.filter((p) => ids.includes(p.id)));
  const id = globalThis.crypto.randomUUID();
  session.undo.stopCapturing();
  session.doc.transact(() => {
    deleteBrushes(session.doc, ids);
    addEntity(session.doc, { id, properties: [["classname", cls]], primitives: prims });
  }, LOCAL_ORIGIN);
  session.undo.stopCapturing();
  setSelection({ entities: new Set([id]), brushes: new Set() });
}

// ---- properties and textures -----------------------------------------------------------

export function setEntityProperty(entityId: string, key: string, value: string): void {
  const session = S.session.value;
  if (!session || !editable() || !key.trim()) return;
  session.undo.stopCapturing();
  setProperty(session.doc, entityId, key.trim(), value);
}

export function removeEntityProperty(entityId: string, key: string): void {
  const session = S.session.value;
  if (!session || !editable() || key === "classname") return;
  session.undo.stopCapturing();
  removeProperty(session.doc, entityId, key);
}

/** Puts a texture on the selected faces, or every face of the selected brushes. */
export function applyTexture(name: string): void {
  if (S.faceSelection.value.size > 0) {
    applyTextureToFaces(name);
    return;
  }
  S.currentTexture.value = name;
  const session = S.session.value;
  const doc = S.currentDoc.value;
  if (!session || !doc) return;
  const ids = new Set(S.selection.value.brushes);
  for (const e of doc.entities) {
    if (!S.selection.value.entities.has(e.id)) continue;
    for (const p of e.primitives) if (p.kind === "brush") ids.add(p.id);
  }
  if (ids.size === 0) return;
  if (!editable()) return;
  session.undo.stopCapturing();
  session.doc.transact(() => {
    for (const id of ids) setTexture(session.doc, id, name);
  }, LOCAL_ORIGIN);
  session.undo.stopCapturing();
}

export function undo(): void {
  S.session.value?.undo.undo();
  settleUndoSelection();
}

export function redo(): void {
  S.session.value?.undo.redo();
  settleUndoSelection();
}

/** The 2D depth for new brushes: the last selection's extent along the view's normal (TrenchBroom). */
export function drawDepth(axis: 0 | 1 | 2): [number, number] {
  const b = S.lastSelectionBounds.value;
  if (b && b.max[axis] - b.min[axis] > 0) return [b.min[axis], b.max[axis]];
  const g = Math.max(S.grid.value, 1);
  return axis === 2 ? [0, g * 8] : [-g * 4, g * 4];
}

/** View › Camera › Move Camera To: asks for a position. */
export function promptMoveCamera(): void {
  const fmt = (n: number) => String(Math.round(n));
  S.prompt.value = {
    title: "Move Camera To",
    label: "Position (x y z)",
    value: viewer.cameraPosition().map(fmt).join(" "),
    ok: (v) => {
      const nums = v.trim().split(/[\s,]+/).map(Number);
      if (nums.length !== 3 || nums.some((n) => !Number.isFinite(n))) {
        S.notify("error", "Enter three numbers, like 0 0 64.");
        return;
      }
      viewer.moveCameraTo(nums as [number, number, number]);
    },
  };
}

/** Edit › Select by Line Number: selects what is on those lines of the downloaded .map. */
export function promptSelectLines(): void {
  S.prompt.value = {
    title: "Select by Line Number",
    label: "Lines (e.g. 12, 40-45)",
    value: "",
    ok: (v) => {
      const doc = S.currentDoc.value;
      if (!doc) return;
      const sel = selectionAtLines(doc, parseLineNumbers(v));
      if (sel.brushes.size + sel.entities.size === 0) {
        S.notify("info", "Nothing selectable on those lines (as in Download .map).");
        return;
      }
      setSelection(sel);
    },
  };
}
