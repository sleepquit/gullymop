import { LOCAL_ORIGIN, addEntity, deleteEntities, movePrimitives, removeProperty, setFaces, setProperty, type FaceChange } from "@gullymop/doc";
import { classname, computeBrushGeometry, getProperty, intersectBrushes, type Brush, type Entity, type MapDoc } from "@gullymop/mapcore";
import { nextTbId } from "../objects";
import { emptySelection, expandSelection, groupByTbId, isContainerEntity, setOpenGroups, type Selection } from "../selection";
import { VIEW_AXES } from "../views";
import { queueRebuild, refreshMap, setSelection, updateHighlights } from "./controller";
import { deleteSelection } from "./edit";
import { selectedBrushes } from "./shape";
import * as S from "./store";

/**
 * Keeping an overview, TrenchBroom style: layers, groups, hiding and
 * isolating, selecting by touching or inside, and replacing textures.
 *
 * Layers and groups are stored the way TrenchBroom stores them
 * (`func_group` entities with `_tb_*` keys), so maps round-trip. Hiding is
 * kept for you alone; locking a layer is shared with the room, like
 * TrenchBroom's `_tb_layer_locked`.
 */

const DEFAULT = "default";

function editable(): boolean {
  if (S.canEdit.value) return true;
  S.notify("info", S.session.value ? "You are watching this room; spectators cannot edit." : "Start a room with this map to edit it.");
  return false;
}

/** One undo step. */
function step(fn: (doc: import("yjs").Doc) => void): void {
  const session = S.session.value;
  if (!session) return;
  session.undo.stopCapturing();
  session.doc.transact(() => fn(session.doc), LOCAL_ORIGIN);
  session.undo.stopCapturing();
}

const doc = (): MapDoc | undefined => S.currentDoc.value;
const layerEntity = (d: MapDoc, id: string): Entity | undefined =>
  d.entities.find((e) => getProperty(e, "_tb_type") === "_tb_layer" && getProperty(e, "_tb_id") === id);
const world = (d: MapDoc): Entity | undefined => d.entities.find((e) => classname(e) === "worldspawn");

// ---- layers ---------------------------------------------------------------------------

export function addLayer(name: string): void {
  const d = doc();
  if (!d || !editable()) return;
  const id = String(nextTbId(d));
  const sort = Math.max(-1, ...d.entities.map((e) => Number(getProperty(e, "_tb_layer_sort_index") ?? -1))) + 1;
  step((y) =>
    addEntity(y, {
      id: globalThis.crypto.randomUUID(),
      properties: [
        ["classname", "func_group"],
        ["_tb_type", "_tb_layer"],
        ["_tb_name", name.trim() || `Layer ${id}`],
        ["_tb_id", id],
        ["_tb_layer_sort_index", String(sort)],
      ],
      primitives: [],
    }),
  );
  S.currentLayer.value = id;
}

export function renameLayer(id: string, name: string): void {
  const d = doc();
  const e = d && layerEntity(d, id);
  if (!e || !name.trim() || !editable()) return;
  step((y) => setProperty(y, e.id, "_tb_name", name.trim()));
}

/** Deletes a layer; what was in it moves to the default layer, as in TrenchBroom. */
export function deleteLayer(id: string): void {
  const d = doc();
  const e = d && layerEntity(d, id);
  const w = d && world(d);
  if (!d || !e || !w || !editable()) return;
  step((y) => {
    movePrimitives(y, e.primitives.map((p) => p.id), w.id);
    for (const x of d.entities) if (getProperty(x, "_tb_layer") === id) removeProperty(y, x.id, "_tb_layer");
    deleteEntities(y, [e.id]);
  });
  if (S.currentLayer.value === id) S.currentLayer.value = DEFAULT;
}

/** Locking is shared with the room (stored in the map like TrenchBroom does). */
export function setLayerLocked(id: string, locked: boolean): void {
  const d = doc();
  const e = d && layerEntity(d, id);
  if (!e || !editable()) return;
  step((y) => (locked ? setProperty(y, e.id, "_tb_layer_locked", "1") : removeProperty(y, e.id, "_tb_layer_locked")));
  if (locked) setSelection(emptySelection());
}

/** Moves the selected objects into a layer (TrenchBroom: "Move to Layer"). */
export function moveSelectionToLayer(id: string): void {
  const d = doc();
  if (!d || !editable()) return;
  const target = id === DEFAULT ? world(d) : layerEntity(d, id);
  if (!target) return;
  const sel = S.selection.value;
  const loose = [...sel.brushes];
  const ents = d.entities.filter((e) => sel.entities.has(e.id) && !isContainerEntity(d, e.id));
  if (loose.length === 0 && ents.length === 0) {
    S.notify("info", "Select something to move to the layer.");
    return;
  }
  step((y) => {
    if (loose.length) movePrimitives(y, loose, target.id);
    for (const e of ents) {
      if (id === DEFAULT) removeProperty(y, e.id, "_tb_layer");
      else setProperty(y, e.id, "_tb_layer", id);
    }
  });
  S.notify("info", `Moved to ${id === DEFAULT ? "the default layer" : getProperty(target, "_tb_name") ?? "the layer"}.`);
}

/** Where new things go: the current layer's entity (for brushes) and its id (for entities). */
export function currentLayerTarget(): { entityId: string; layerId: string | null } | null {
  const d = doc();
  if (!d) return null;
  const id = S.currentLayer.value;
  const layer = id === DEFAULT ? undefined : layerEntity(d, id);
  const w = world(d);
  if (layer) return { entityId: layer.id, layerId: id };
  return w ? { entityId: w.id, layerId: null } : null;
}

/**
 * Where new brushes and entities go: into the open group if there is one,
 * else the current layer (TrenchBroom). `props` are the keys a new entity
 * needs to land there.
 */
export function newObjectTarget(): { entityId: string; props: Array<[string, string]> } | null {
  const d = doc();
  if (!d) return null;
  const openId = S.openGroupId.value;
  const group = openId ? groupByTbId(d, openId) : undefined;
  if (group && openId) return { entityId: group.id, props: [["_tb_group", openId]] };
  const t = currentLayerTarget();
  return t ? { entityId: t.entityId, props: t.layerId ? [["_tb_layer", t.layerId]] : [] } : null;
}

/** Ids of entities in locked layers (they cannot be picked). */
export function lockedLayers(): Set<string> {
  const scene = S.built.value;
  return new Set((scene?.layers ?? []).filter((l) => l.locked).map((l) => l.id));
}

// ---- groups --------------------------------------------------------------------------------

/** Ctrl+G: puts the selection in a new group. */
export function groupSelection(name?: string): void {
  const d = doc();
  if (!d || !editable()) return;
  const sel = S.selection.value;
  const loose = [...sel.brushes];
  const ents = d.entities.filter((e) => sel.entities.has(e.id) && !isContainerEntity(d, e.id));
  if (loose.length + ents.length === 0) {
    S.notify("info", "Select what to group first.");
    return;
  }
  const id = String(nextTbId(d));
  const groupId = globalThis.crypto.randomUUID();
  // The group lives where the first thing was: in its open parent group, or its layer.
  const parentGroup = S.openGroupId.value;
  const scene = S.built.value;
  const firstEntityId = ents[0]?.id ?? d.entities.find((e) => e.primitives.some((p) => loose.includes(p.id)))?.id;
  const layer = firstEntityId ? scene?.layerOf.get(firstEntityId) : undefined;
  const props: Array<[string, string]> = [
    ["classname", "func_group"],
    ["_tb_type", "_tb_group"],
    ["_tb_name", name?.trim() || `Group ${id}`],
    ["_tb_id", id],
  ];
  if (parentGroup) props.push(["_tb_group", parentGroup]);
  else if (layer && layer !== DEFAULT) props.push(["_tb_layer", layer]);
  step((y) => {
    addEntity(y, { id: groupId, properties: props, primitives: [] });
    if (loose.length) movePrimitives(y, loose, groupId);
    for (const e of ents) {
      removeProperty(y, e.id, "_tb_layer");
      setProperty(y, e.id, "_tb_group", id);
    }
  });
  setSelection({ entities: new Set([groupId]), brushes: new Set() });
}

/** Ctrl+Shift+G: dissolves the selected groups; their contents stay where they are. */
export function ungroupSelection(): void {
  const d = doc();
  if (!d || !editable()) return;
  const groups = d.entities.filter((e) => S.selection.value.entities.has(e.id) && getProperty(e, "_tb_type") === "_tb_group");
  if (groups.length === 0) {
    S.notify("info", "Select a group to ungroup.");
    return;
  }
  const freed: Selection = emptySelection();
  step((y) => {
    for (const g of groups) {
      const tbId = getProperty(g, "_tb_id") ?? "";
      const parentGroup = getProperty(g, "_tb_group");
      const layer = getProperty(g, "_tb_layer");
      // Brushes go to the parent group, the layer, or the world.
      const dest = (parentGroup && groupByTbId(d, parentGroup)) || (layer && layerEntity(d, layer)) || world(d);
      if (dest) movePrimitives(y, g.primitives.map((p) => p.id), dest.id);
      for (const p of g.primitives) freed.brushes.add(p.id);
      for (const e of d.entities) {
        if (getProperty(e, "_tb_group") !== tbId) continue;
        if (parentGroup) setProperty(y, e.id, "_tb_group", parentGroup);
        else {
          removeProperty(y, e.id, "_tb_group");
          if (layer) setProperty(y, e.id, "_tb_layer", layer);
        }
        freed.entities.add(e.id);
      }
      deleteEntities(y, [g.id]);
    }
  });
  setSelection(freed);
}

/** Ctrl+Alt+G: renames the selected group (or the given one). */
export function renameGroup(target?: Entity): void {
  const d = doc();
  const g = target ?? d?.entities.find((e) => S.selection.value.entities.has(e.id) && getProperty(e, "_tb_type") === "_tb_group");
  if (!g) {
    S.notify("info", "Select a group to rename.");
    return;
  }
  S.prompt.value = {
    title: "Rename Group",
    label: "Name",
    value: getProperty(g, "_tb_name") ?? "",
    ok: (v) => {
      if (v.trim() && editable()) step((y) => setProperty(y, g.id, "_tb_name", v.trim()));
    },
  };
}

/** Opens a group for editing its contents (double click). */
export function openGroup(g: Entity): void {
  const d = doc();
  if (!d) return;
  const chain = new Set<string>();
  let current: Entity | undefined = g;
  for (let i = 0; current && i < 64; i++) {
    const id = getProperty(current, "_tb_id");
    if (id) chain.add(id);
    const parent = getProperty(current, "_tb_group");
    current = parent ? groupByTbId(d, parent) : undefined;
  }
  setOpenGroups(chain);
  S.openGroupId.value = getProperty(g, "_tb_id") ?? null;
  updateHighlights();
  S.notify("info", `Editing group “${getProperty(g, "_tb_name") ?? ""}”. Double click outside to close it.`);
}

export function closeGroups(): void {
  setOpenGroups(new Set());
  S.openGroupId.value = null;
  setSelection(emptySelection());
}

export const hasOpenGroup = (): boolean => S.openGroupId.value !== null;

// ---- hide, isolate, show ----------------------------------------------------------------------

function selectedIds(): Set<string> {
  const d = doc();
  if (!d) return new Set();
  const sel = expandSelection(d, S.selection.value);
  return new Set([...sel.entities, ...sel.brushes]);
}

function rebuild(): void {
  if (S.session.value) queueRebuild();
  else void refreshMap();
}

/** Ctrl+Alt+I: hides the selection (for you only). */
export function hideSelection(): void {
  const ids = selectedIds();
  if (ids.size === 0) return;
  S.hiddenObjects.value = new Set([...S.hiddenObjects.value, ...ids]);
  setSelection(emptySelection());
  rebuild();
}

/** Ctrl+I: hides everything except the selection. */
export function isolateSelection(): void {
  const d = doc();
  const keep = selectedIds();
  if (!d || keep.size === 0) return;
  const hide = new Set<string>();
  for (const e of d.entities) {
    if (isContainerEntity(d, e.id) || getProperty(e, "_tb_type") === "_tb_group") {
      for (const p of e.primitives) if (!keep.has(p.id) && !keep.has(e.id)) hide.add(p.id);
    } else if (!keep.has(e.id)) hide.add(e.id);
  }
  S.hiddenObjects.value = hide;
  rebuild();
}

/** Ctrl+Shift+I: shows everything hidden with Hide or Isolate. */
export function showAll(): void {
  if (S.hiddenObjects.value.size === 0) return;
  S.hiddenObjects.value = new Set();
  rebuild();
}

// ---- select touching / inside -------------------------------------------------------------------

/**
 * TrenchBroom's selection brushes: select everything the selected brushes
 * touch (Ctrl+T) or fully contain (Ctrl+E), then delete the selection
 * brushes. Select Tall (Ctrl+Shift+E) uses only the view's two axes.
 */
export function selectByBrushes(mode: "touching" | "inside" | "tall", pane: import("../views").PaneKind): void {
  const d = doc();
  const scene = S.built.value;
  const selectors = selectedBrushes().map((b) => b.brush);
  if (!d || !scene || selectors.length === 0) {
    S.notify("info", "Select one or more brushes to use as the selection volume.");
    return;
  }
  if (mode === "tall" && pane === "3d") {
    S.notify("info", "Select Tall works in a 2D view: move the mouse over one first.");
    return;
  }
  const selectorIds = new Set(selectors.map((b) => b.id));
  const result: Selection = emptySelection();
  const boundsOf = (b: Brush) => computeBrushGeometry(b).bounds;
  const insideBounds = (inner: { min: number[]; max: number[] }, outer: { min: number[]; max: number[] }, axes: number[]): boolean =>
    axes.every((i) => inner.min[i]! >= outer.min[i]! - 1e-3 && inner.max[i]! <= outer.max[i]! + 1e-3);
  const test = (candidate: Brush | null, cb: { min: number[]; max: number[] } | null): boolean => {
    for (const s of selectors) {
      if (mode === "touching" && candidate && intersectBrushes([s, candidate])) return true;
      const sb = boundsOf(s);
      if (!sb || !cb) continue;
      if (mode === "touching" && !candidate && insideBounds(cb, sb, [0, 1, 2])) return true;
      if (mode === "inside") {
        if (candidate) {
          const verts = computeBrushGeometry(candidate).vertices;
          const inside = verts.every((v) => computeBrushGeometry(s).faces.every((f) => !f.plane || v[0] * f.plane.normal[0] + v[1] * f.plane.normal[1] + v[2] * f.plane.normal[2] - f.plane.dist <= 1e-3));
          if (inside) return true;
        } else if (insideBounds(cb, sb, [0, 1, 2])) return true;
      }
      if (mode === "tall" && pane !== "3d") {
        const a = VIEW_AXES[pane];
        if (insideBounds(cb, sb, [a.right, a.up])) return true;
      }
    }
    return false;
  };
  const hiddenLayer = S.hiddenLayers.value;
  for (const e of d.entities) {
    if (hiddenLayer.has(scene.layerOf.get(e.id) ?? "")) continue;
    if (isContainerEntity(d, e.id)) {
      for (const p of e.primitives) {
        if (p.kind !== "brush" || selectorIds.has(p.id)) continue;
        if (test(p, boundsOf(p))) result.brushes.add(p.id);
      }
    } else {
      const b = scene.objectBounds.get(e.id) ?? (e.primitives[0]?.kind === "brush" ? boundsOf(e.primitives[0]) : null);
      const brushes = e.primitives.filter((p): p is Brush => p.kind === "brush");
      const hit = brushes.length > 0 ? brushes.some((p) => test(p, boundsOf(p))) : test(null, b ?? null);
      if (hit) result.entities.add(e.id);
    }
  }
  // The selection brushes are used up, as in TrenchBroom.
  if (S.canEdit.value) deleteSelection();
  setSelection(result);
  S.notify("info", `Selected ${result.brushes.size + result.entities.size} object${result.brushes.size + result.entities.size === 1 ? "" : "s"}.`);
}

// ---- replace texture --------------------------------------------------------------------------

/** Edit › Replace Texture: in the selection, or the whole map if nothing is selected. Returns the count. */
export function replaceTexture(from: string, to: string): number {
  const d = doc();
  if (!d || !editable() || !from || !to) return 0;
  const sel = expandSelection(d, S.selection.value);
  const everywhere = sel.brushes.size + sel.entities.size === 0;
  const changes = new Map<string, Map<string, FaceChange>>();
  let count = 0;
  for (const e of d.entities) {
    for (const p of e.primitives) {
      if (p.kind !== "brush") continue;
      if (!everywhere && !sel.brushes.has(p.id) && !sel.entities.has(e.id)) continue;
      for (const f of p.faces) {
        if (f.texture.toLowerCase() !== from.toLowerCase()) continue;
        let per = changes.get(p.id);
        if (!per) changes.set(p.id, (per = new Map()));
        per.set(f.id, { texture: to });
        count++;
      }
    }
  }
  if (count > 0) step((y) => setFaces(y, changes));
  return count;
}
