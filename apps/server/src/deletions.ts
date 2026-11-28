// "Recently deleted": the server remembers what was deleted from a room, by
// whom and when, so anyone can bring it back. Yjs drops a deleted brush's
// contents at once, so a plain copy of every primitive and entity is kept
// up to date (only what changed is re-read) and consulted when one goes away.
import * as Y from "yjs";
import { INIT_ORIGIN, docFormat, readPrimitive, roots, toMapDoc, type Roots } from "@gullymop/doc";
import { classname, type Entity, type Primitive } from "@gullymop/mapcore";

export interface DeletedItem {
  id: string;
  kind: "brush" | "entity";
  /** Short description: the entity's classname, or the brush's textures. */
  label: string;
  /** For a brush: the entity it was in. */
  parentId?: string;
  by: string;
  at: number;
  data: Primitive | Entity;
}

export const MAX_DELETED = 50;
export const DELETED_TTL_MS = 2 * 24 * 3_600_000;
/** Bigger items are not kept (a huge entity deleted at once). */
const MAX_ITEM_BYTES = 256 * 1024;

const labelOfBrush = (p: Primitive): string => {
  if (p.kind !== "brush") return "Patch";
  const tex = [...new Set(p.faces.map((f) => f.texture))];
  return `Brush (${tex.slice(0, 2).join(", ")}${tex.length > 2 ? ", …" : ""})`;
};

/**
 * Watches a room's document. `who(origin)` names whoever made a change;
 * `record` is called with each deletion, `restored` with ids that came back.
 */
export function trackDeletions(
  doc: Y.Doc,
  who: (origin: unknown) => string | null,
  record: (items: DeletedItem[]) => void,
  restored: (ids: string[]) => void,
): () => void {
  const r: Roots = roots(doc);
  const format = () => docFormat(doc);
  const prims = new Map<string, Primitive>();
  const parentOf = new Map<string, string>();
  const entities = new Map<string, { properties: Entity["properties"]; primIds: string[] }>();
  for (const e of toMapDoc(doc).entities) {
    entities.set(e.id, { properties: e.properties, primIds: e.primitives.map((p) => p.id) });
    for (const p of e.primitives) {
      prims.set(p.id, p);
      parentOf.set(p.id, e.id);
    }
  }
  const dirtyPrims = new Set<string>();
  const dirtyEntities = new Set<string>();
  const onPrims = (events: Array<Y.YEvent<any>>): void => {
    for (const e of events) {
      if (e.target === r.primitives) for (const k of (e as Y.YMapEvent<unknown>).keysChanged) dirtyPrims.add(k);
      else if (typeof e.path[0] === "string") dirtyPrims.add(e.path[0]);
    }
  };
  const onEntities = (events: Array<Y.YEvent<any>>): void => {
    for (const e of events) {
      if (e.target === r.entities) for (const k of (e as Y.YMapEvent<unknown>).keysChanged) dirtyEntities.add(k);
      else if (typeof e.path[0] === "string") dirtyEntities.add(e.path[0]);
    }
  };
  r.primitives.observeDeep(onPrims);
  r.entities.observeDeep(onEntities);

  const after = (tr: Y.Transaction): void => {
    if (dirtyPrims.size === 0 && dirtyEntities.size === 0) return;
    const by = tr.origin === "load" || tr.origin === INIT_ORIGIN ? null : who(tr.origin);
    const fmt = format();
    const gone: DeletedItem[] = [];
    const back: string[] = [];
    const now = Date.now();
    const goneEntities = new Set<string>();

    // 1. Brushes that exist: keep their latest form.
    for (const id of dirtyPrims) {
      const pm = r.primitives.get(id);
      if (!pm) continue;
      const p = readPrimitive(pm, id, fmt);
      if (!p) continue;
      if (!prims.has(id)) back.push(id);
      prims.set(id, p);
    }
    // 2. Entities (a deleted one is put together from the brushes still remembered).
    for (const id of dirtyEntities) {
      const em = r.entities.get(id);
      if (!em) {
        const old = entities.get(id);
        entities.delete(id);
        if (!old) continue;
        const data: Entity = { id, properties: old.properties, primitives: old.primIds.map((p) => prims.get(p)).filter((p): p is Primitive => !!p) };
        if (by !== null && classname(data) !== "worldspawn") {
          goneEntities.add(id);
          gone.push({ id, kind: "entity", label: classname(data) ?? "Entity", by, at: now, data });
        }
        continue;
      }
      const primIds = ((em.get("primitives") as Y.Array<string> | undefined)?.toArray() ?? []).filter((p, i, a) => a.indexOf(p) === i);
      const props = em.get("props") as Y.Map<string> | undefined;
      const order = (em.get("propOrder") as Y.Array<string> | undefined)?.toArray() ?? [];
      const keys = [...new Set([...order, ...(props?.keys() ?? [])])];
      const properties = keys.flatMap((k): Array<[string, string]> => {
        const v = props?.get(k);
        return v === undefined ? [] : [[k, v]];
      });
      if (!entities.has(id)) back.push(id);
      for (const p of primIds) parentOf.set(p, id);
      entities.set(id, { properties, primIds });
    }
    // 3. Brushes that are gone.
    for (const id of dirtyPrims) {
      if (r.primitives.has(id)) continue;
      const old = prims.get(id);
      prims.delete(id);
      const parent = parentOf.get(id);
      parentOf.delete(id);
      // A brush that went with its entity is part of that entity's entry.
      if (!old || by === null || (parent && goneEntities.has(parent))) continue;
      gone.push({ id, kind: "brush", label: labelOfBrush(old), ...(parent ? { parentId: parent } : {}), by, at: now, data: old });
    }
    dirtyPrims.clear();
    dirtyEntities.clear();
    const kept = gone.filter((g) => JSON.stringify(g.data).length <= MAX_ITEM_BYTES);
    if (kept.length) record(kept);
    if (back.length) restored(back);
  };
  doc.on("afterTransaction", after);
  return () => {
    r.primitives.unobserveDeep(onPrims);
    r.entities.unobserveDeep(onEntities);
    doc.off("afterTransaction", after);
  };
}
