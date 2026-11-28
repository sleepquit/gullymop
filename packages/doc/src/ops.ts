import * as Y from "yjs";
import {
  classname,
  formatNumber,
  translateBrush,
  type Brush,
  type Entity,
  type Primitive,
  type Vec3,
} from "@gullymop/mapcore";
import {
  LOCAL_ORIGIN,
  docFormat,
  geometryOf,
  readEntity,
  readPrimitive,
  roots,
  writeEntity,
  writePrimitive,
  type Roots,
} from "./model";

/**
 * Editing operations. Each one is a single Yjs transaction (so it is atomic
 * for other users and one step for undo) and touches as few fields as it can,
 * which is what lets simultaneous edits merge.
 */

export interface OpOptions {
  /** Transaction origin; only `LOCAL_ORIGIN` edits are undoable by default. */
  origin?: unknown;
  /** Keep textures fixed to surfaces when moving (TrenchBroom default). */
  textureLock?: boolean;
}

const originOf = (o?: OpOptions): unknown => o?.origin ?? LOCAL_ORIGIN;

function readBrush(doc: Y.Doc, r: Roots, id: string): Brush | undefined {
  const m = r.primitives.get(id);
  const prim = m ? readPrimitive(m, id, docFormat(doc)) : undefined;
  return prim?.kind === "brush" ? prim : undefined;
}

/** The entity that owns a brush, if it still exists. */
export function entityOfBrush(doc: Y.Doc, brushId: string): string | undefined {
  const r = roots(doc);
  for (const [entityId, em] of r.entities) {
    const prims = em.get("primitives") as Y.Array<string> | undefined;
    if (prims?.toArray().includes(brushId)) return entityId;
  }
  return undefined;
}

function parseOrigin(value: string | undefined): Vec3 | undefined {
  if (value === undefined) return undefined;
  const n = value.trim().split(/\s+/).map(Number);
  return n.length >= 3 && n.slice(0, 3).every(Number.isFinite) ? [n[0]!, n[1]!, n[2]!] : undefined;
}

function moveBrushInTransaction(doc: Y.Doc, r: Roots, id: string, delta: Vec3, lock: boolean): void {
  const brush = readBrush(doc, r, id);
  const m = r.primitives.get(id);
  if (!brush || !m) return;
  const moved = translateBrush(brush, delta, lock);
  m.set("geometry", geometryOf(moved));
  if (!lock) return;
  const faces = m.get("faces") as Y.Map<Y.Map<unknown>> | undefined;
  moved.faces.forEach((face, i) => {
    const fm = faces?.get(face.id);
    if (fm && JSON.stringify(face.uv) !== JSON.stringify(brush.faces[i]!.uv)) fm.set("uv", structuredClone(face.uv));
  });
}

/** Moves brushes by `delta`. */
export function moveBrushes(doc: Y.Doc, brushIds: string[], delta: Vec3, options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => {
    for (const id of brushIds) moveBrushInTransaction(doc, r, id, delta, options?.textureLock ?? true);
  }, originOf(options));
}

/**
 * Moves whole entities: point entities by their `origin`, brush entities by
 * moving their brushes.
 */
export function moveEntities(doc: Y.Doc, entityIds: string[], delta: Vec3, options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => {
    for (const id of entityIds) {
      const em = r.entities.get(id);
      if (!em) continue;
      const prims = (em.get("primitives") as Y.Array<string> | undefined)?.toArray() ?? [];
      if (prims.length > 0) {
        for (const pid of prims) moveBrushInTransaction(doc, r, pid, delta, options?.textureLock ?? true);
        continue;
      }
      const props = em.get("props") as Y.Map<string> | undefined;
      const origin = parseOrigin(props?.get("origin"));
      if (!props || !origin) continue;
      props.set(
        "origin",
        [origin[0] + delta[0], origin[1] + delta[1], origin[2] + delta[2]].map(formatNumber).join(" "),
      );
    }
  }, originOf(options));
}

export function setProperty(doc: Y.Doc, entityId: string, key: string, value: string, options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => {
    const em = r.entities.get(entityId);
    const props = em?.get("props") as Y.Map<string> | undefined;
    const order = em?.get("propOrder") as Y.Array<string> | undefined;
    if (!props || !order) return;
    if (!props.has(key) && !order.toArray().includes(key)) order.push([key]);
    props.set(key, value);
  }, originOf(options));
}

export function removeProperty(doc: Y.Doc, entityId: string, key: string, options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => {
    const props = r.entities.get(entityId)?.get("props") as Y.Map<string> | undefined;
    props?.delete(key);
  }, originOf(options));
}

/** Sets the texture on the given faces of a brush (all faces if `faceIds` is omitted). */
export function setTexture(
  doc: Y.Doc,
  brushId: string,
  texture: string,
  faceIds?: string[],
  options?: OpOptions,
): void {
  const r = roots(doc);
  doc.transact(() => {
    const faces = r.primitives.get(brushId)?.get("faces") as Y.Map<Y.Map<unknown>> | undefined;
    if (!faces) return;
    for (const [id, fm] of faces) {
      if (!faceIds || faceIds.includes(id)) fm.set("texture", texture);
    }
  }, originOf(options));
}

export function addBrush(doc: Y.Doc, entityId: string, brush: Brush, options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => {
    const prims = r.entities.get(entityId)?.get("primitives") as Y.Array<string> | undefined;
    if (!prims) return;
    r.primitives.set(brush.id, writePrimitive(brush));
    prims.push([brush.id]);
  }, originOf(options));
}

/**
 * Adds several things at once as one edit (one undo step): primitives into
 * existing entities, and whole new entities. Used by duplicate and paste.
 * Primitives whose entity no longer exists are skipped.
 */
export function insertObjects(
  doc: Y.Doc,
  items: { primitives?: Array<{ entityId: string; primitive: Primitive }>; entities?: Entity[] },
  options?: OpOptions,
): void {
  const r = roots(doc);
  doc.transact(() => {
    for (const { entityId, primitive } of items.primitives ?? []) {
      const prims = r.entities.get(entityId)?.get("primitives") as Y.Array<string> | undefined;
      if (!prims) continue;
      r.primitives.set(primitive.id, writePrimitive(primitive));
      prims.push([primitive.id]);
    }
    for (const entity of items.entities ?? []) writeEntity(r, entity);
  }, originOf(options));
}

export function addEntity(doc: Y.Doc, entity: Entity, options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => writeEntity(r, entity), originOf(options));
}

export function deleteBrushes(doc: Y.Doc, brushIds: string[], options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => {
    for (const id of brushIds) {
      for (const [, em] of r.entities) {
        const prims = em.get("primitives") as Y.Array<string> | undefined;
        if (!prims) continue;
        // Remove every occurrence (concurrent inserts could have duplicated one).
        for (let i = prims.length - 1; i >= 0; i--) if (prims.get(i) === id) prims.delete(i, 1);
      }
      r.primitives.delete(id);
    }
  }, originOf(options));
}

/** Deletes entities and their brushes. The worldspawn entity is never deleted. */
export function deleteEntities(doc: Y.Doc, entityIds: string[], options?: OpOptions): void {
  const r = roots(doc);
  const format = docFormat(doc);
  doc.transact(() => {
    for (const id of entityIds) {
      const entity = readEntity(r, id, format);
      if (!entity || classname(entity) === "worldspawn") continue;
      for (const p of entity.primitives) r.primitives.delete(p.id);
      r.entities.delete(id);
      for (let i = r.entityOrder.length - 1; i >= 0; i--) if (r.entityOrder.get(i) === id) r.entityOrder.delete(i, 1);
    }
  }, originOf(options));
}

/** An undo manager that only undoes this user's own edits. */
export function createUndoManager(doc: Y.Doc): Y.UndoManager {
  const r = roots(doc);
  return new Y.UndoManager([r.entityOrder, r.entities, r.primitives], {
    trackedOrigins: new Set([LOCAL_ORIGIN]),
    captureTimeout: 400,
  });
}

