import * as Y from "yjs";
import type { Entity, MapDoc, Primitive } from "@gullymop/mapcore";
import { classname } from "@gullymop/mapcore";
import { LOCAL_ORIGIN, roots, toMapDoc, writeEntity, writePrimitive, type Roots } from "./model";
import { deleteBrushes, deleteEntities, type OpOptions } from "./ops";

/**
 * Comparing the live map with an older copy (a checkpoint), and bringing parts
 * of the old copy back. Items are matched by id, which checkpoints keep.
 * Restoring is ordinary editing, so other people see it and it can be undone.
 */

export interface EntityChange {
  id: string;
  classname: string;
  /** Key/value properties differ. */
  propsChanged: boolean;
  /** Brushes the old copy had in this entity that are gone now. */
  removedPrimitives: Primitive[];
  /** Brushes present in both but different (moved, retextured, ...). */
  changedPrimitives: Primitive[];
  /** Brushes added since, by id. */
  addedPrimitiveIds: string[];
}

export interface HistoryDiff {
  /** Entities (with their brushes) that existed then and are gone now. */
  removed: Entity[];
  /** Entities that exist now but did not then. */
  added: Array<{ id: string; classname: string }>;
  changed: EntityChange[];
}

export const isEmptyDiff = (d: HistoryDiff): boolean =>
  d.removed.length === 0 && d.added.length === 0 && d.changed.length === 0;

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const propMap = (e: Entity): Map<string, string> => new Map(e.properties);

function propsDiffer(a: Entity, b: Entity): boolean {
  const pa = propMap(a);
  const pb = propMap(b);
  if (pa.size !== pb.size) return true;
  for (const [k, v] of pa) if (pb.get(k) !== v) return true;
  return false;
}

export function diffAgainst(current: MapDoc, old: MapDoc): HistoryDiff {
  const now = new Map(current.entities.map((e) => [e.id, e]));
  const then = new Map(old.entities.map((e) => [e.id, e]));
  const diff: HistoryDiff = { removed: [], added: [], changed: [] };

  for (const e of old.entities) if (!now.has(e.id)) diff.removed.push(e);
  for (const e of current.entities) if (!then.has(e.id)) diff.added.push({ id: e.id, classname: classname(e) ?? "" });

  for (const [id, cur] of now) {
    const before = then.get(id);
    if (!before) continue;
    const curPrims = new Map(cur.primitives.map((p) => [p.id, p]));
    const oldPrims = new Map(before.primitives.map((p) => [p.id, p]));
    const change: EntityChange = {
      id,
      classname: classname(cur) ?? "",
      propsChanged: propsDiffer(cur, before),
      removedPrimitives: before.primitives.filter((p) => !curPrims.has(p.id)),
      changedPrimitives: before.primitives.filter((p) => {
        const c = curPrims.get(p.id);
        return c !== undefined && !same(c, p);
      }),
      addedPrimitiveIds: cur.primitives.filter((p) => !oldPrims.has(p.id)).map((p) => p.id),
    };
    if (
      change.propsChanged ||
      change.removedPrimitives.length ||
      change.changedPrimitives.length ||
      change.addedPrimitiveIds.length
    ) {
      diff.changed.push(change);
    }
  }
  return diff;
}

const origin = (o?: OpOptions): unknown => o?.origin ?? LOCAL_ORIGIN;

/** Puts primitives back (or back to their old state) in an entity that still exists. */
function putPrimitives(r: Roots, entityId: string, prims: Primitive[]): void {
  const list = r.entities.get(entityId)?.get("primitives") as Y.Array<string> | undefined;
  if (!list) return;
  const listed = new Set(list.toArray());
  for (const p of prims) {
    r.primitives.set(p.id, writePrimitive(p));
    if (!listed.has(p.id)) list.push([p.id]);
  }
}

function putProperties(r: Roots, old: Entity): void {
  const em = r.entities.get(old.id);
  const props = em?.get("props") as Y.Map<string> | undefined;
  const order = em?.get("propOrder") as Y.Array<string> | undefined;
  if (!props || !order) return;
  const wanted = propMap(old);
  for (const key of [...props.keys()]) if (!wanted.has(key)) props.delete(key);
  for (let i = order.length - 1; i >= 0; i--) if (!wanted.has(order.get(i))) order.delete(i, 1);
  const have = new Set(order.toArray());
  for (const [k, v] of wanted) {
    props.set(k, v);
    if (!have.has(k)) order.push([k]);
  }
}

/** Re-adds entities (with their brushes) that were deleted. Entities that exist are left alone. */
export function restoreEntities(doc: Y.Doc, entities: Entity[], options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => {
    for (const e of entities) if (!r.entities.has(e.id)) writeEntity(r, e);
  }, origin(options));
}

/** Puts brushes back into an entity, replacing any current version. */
export function restorePrimitives(doc: Y.Doc, entityId: string, prims: Primitive[], options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => putPrimitives(r, entityId, prims), origin(options));
}

/** Sets an entity's key/value properties back to the old copy. */
export function restoreProperties(doc: Y.Doc, old: Entity, options?: OpOptions): void {
  const r = roots(doc);
  doc.transact(() => putProperties(r, old), origin(options));
}

/**
 * Makes the live map match the old copy: re-adds what was deleted, reverts what
 * changed and removes what was added since. One undo step. The worldspawn is never removed.
 */
export function restoreAll(doc: Y.Doc, old: MapDoc, options?: OpOptions): HistoryDiff {
  const diff = diffAgainst(toMapDoc(doc), old);
  const thenById = new Map(old.entities.map((e) => [e.id, e]));
  const r = roots(doc);
  doc.transact(() => {
    deleteEntities(doc, diff.added.map((a) => a.id), options);
    deleteBrushes(
      doc,
      diff.changed.flatMap((c) => c.addedPrimitiveIds),
      options,
    );
    restoreEntities(doc, diff.removed, options);
    for (const c of diff.changed) {
      putPrimitives(r, c.id, [...c.removedPrimitives, ...c.changedPrimitives]);
      const before = thenById.get(c.id);
      if (c.propsChanged && before) putProperties(r, before);
    }
  }, origin(options));
  return diff;
}
