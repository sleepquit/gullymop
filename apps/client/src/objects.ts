import {
  classname,
  cloneEntity,
  clonePrimitive,
  formatNumber,
  getProperty,
  parseMap,
  serializeMap,
  translateBrush,
  type Entity,
  type MapDoc,
  type MapFormat,
  type Primitive,
  type Vec3,
} from "@gullymop/mapcore";
import { expandSelection, isContainerEntity, type Selection } from "./selection";
import { TRANSFORM_KEY, compose, formatTransform, linkIdOf, parseTransform, translation } from "./linked";

/**
 * Pure helpers for duplicate, copy and paste. They turn a selection into
 * new objects (with fresh ids) that the shared document can insert in one go.
 */

export interface NewObjects {
  /** Primitives added to existing entities (brushes of the worldspawn, layers, groups). */
  primitives: Array<{ entityId: string; primitive: Primitive }>;
  /** Whole new entities. */
  entities: Entity[];
}

export const isEmptyObjects = (o: NewObjects): boolean => o.primitives.length === 0 && o.entities.length === 0;

/** The selection made of the new objects (to select duplicates or pasted things). */
export function selectionOf(o: NewObjects): Selection {
  return {
    brushes: new Set(o.primitives.map((p) => p.primitive.id)),
    entities: new Set(o.entities.map((e) => e.id)),
  };
}

function moveEntity(e: Entity, delta: Vec3, textureLock: boolean): Entity {
  const primitives = e.primitives.map((p) => (p.kind === "brush" ? translateBrush(p, delta, textureLock) : p));
  const properties = e.properties.map(([k, v]): [string, string] => {
    if (k !== "origin" || e.primitives.length > 0) return [k, v];
    const n = v.trim().split(/\s+/).map(Number);
    if (n.length < 3 || !n.slice(0, 3).every(Number.isFinite)) return [k, v];
    return [k, [n[0]! + delta[0], n[1]! + delta[1], n[2]! + delta[2]].map(formatNumber).join(" ")];
  });
  // A linked group's transformation moves with it.
  if (linkIdOf(e)) {
    const t = formatTransform(compose(translation(delta), parseTransform(getProperty(e, TRANSFORM_KEY))));
    const kept = properties.filter(([k]) => k !== TRANSFORM_KEY);
    return { ...e, properties: t ? [...kept, [TRANSFORM_KEY, t]] : kept, primitives };
  }
  return { ...e, properties, primitives };
}

const isZero = (v: Vec3): boolean => v[0] === 0 && v[1] === 0 && v[2] === 0;

/** Copies of the selected things, moved by `delta`, ready to insert. */
export function duplicateObjects(doc: MapDoc, selIn: Selection, delta: Vec3 = [0, 0, 0], textureLock = true): NewObjects {
  const sel = expandSelection(doc, selIn);
  const out: NewObjects = { primitives: [], entities: [] };
  const covered = new Set<string>();
  // Copied groups get fresh TrenchBroom ids, and their copied members point at them.
  let nextId = nextTbId(doc);
  const remap = new Map<string, string>();
  for (const e of doc.entities) {
    if (sel.entities.has(e.id) && getProperty(e, "_tb_type") === "_tb_group") remap.set(getProperty(e, "_tb_id") ?? "", String(nextId++));
  }
  for (const e of doc.entities) {
    if (!sel.entities.has(e.id) || classname(e) === "worldspawn" || getProperty(e, "_tb_type") === "_tb_layer") continue;
    for (const p of e.primitives) covered.add(p.id);
    let copy = cloneEntity(e);
    if (remap.size > 0) {
      copy = {
        ...copy,
        properties: copy.properties.map(([k, v]): [string, string] => ((k === "_tb_id" || k === "_tb_group") && remap.has(v) ? [k, remap.get(v)!] : [k, v])),
      };
    }
    out.entities.push(isZero(delta) ? copy : moveEntity(copy, delta, textureLock));
  }
  for (const e of doc.entities) {
    for (const p of e.primitives) {
      if (!sel.brushes.has(p.id) || covered.has(p.id)) continue;
      const copy = clonePrimitive(p);
      out.primitives.push({
        entityId: e.id,
        primitive: copy.kind === "brush" && !isZero(delta) ? translateBrush(copy, delta, textureLock) : copy,
      });
    }
  }
  return out;
}

/** The next free TrenchBroom layer/group id. */
export function nextTbId(doc: MapDoc): number {
  let max = 0;
  for (const e of doc.entities) {
    const n = Number(getProperty(e, "_tb_id"));
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max + 1;
}

/** The selection as .map text, the way TrenchBroom puts it on the clipboard. */
export function selectionToMapText(doc: MapDoc, selIn: Selection): string {
  const sel = expandSelection(doc, selIn);
  const world: Entity = { id: "clip-world", properties: [["classname", "worldspawn"]], primitives: [] };
  const entities: Entity[] = [];
  const covered = new Set<string>();
  for (const e of doc.entities) {
    if (!sel.entities.has(e.id) || classname(e) === "worldspawn") continue;
    for (const p of e.primitives) covered.add(p.id);
    entities.push(e);
  }
  for (const e of doc.entities) {
    for (const p of e.primitives) if (sel.brushes.has(p.id) && !covered.has(p.id)) world.primitives.push(p);
  }
  const fragment: MapDoc = { format: doc.format, entities: [world, ...entities] };
  return serializeMap(fragment);
}

const HELPER_KEYS = new Set(["_tb_layer", "_tb_group", "_tb_id", "_tb_type", "_tb_name", "_tb_layer_sort_index"]);

/**
 * Reads clipboard text as map objects with fresh ids. Accepts whole entities
 * and bare brushes (as TrenchBroom copies them). Brushes of the worldspawn,
 * layers and groups become loose brushes for `worldId`; TrenchBroom's layer
 * and group keys are dropped so pasted things land in the default layer.
 */
export function parseClipboard(text: string, worldId: string): { objects: NewObjects; format: MapFormat } | null {
  let doc: MapDoc;
  try {
    doc = parseMap(text);
  } catch {
    try {
      doc = parseMap(`{\n"classname" "worldspawn"\n${text}\n}`);
    } catch {
      return null;
    }
  }
  const out: NewObjects = { primitives: [], entities: [] };
  for (const e of doc.entities) {
    const type = getProperty(e, "_tb_type");
    const loose = classname(e) === "worldspawn" || type === "_tb_layer" || type === "_tb_group";
    if (loose) {
      for (const p of e.primitives) out.primitives.push({ entityId: worldId, primitive: p });
      continue;
    }
    out.entities.push({ ...e, properties: e.properties.filter(([k]) => !HELPER_KEYS.has(k)) });
  }
  if (isEmptyObjects(out)) return null;
  return { objects: out, format: doc.format };
}

/** Moves new objects by `delta`. */
export function offsetObjects(o: NewObjects, delta: Vec3, textureLock = true): NewObjects {
  if (isZero(delta)) return o;
  return {
    primitives: o.primitives.map(({ entityId, primitive }) => ({
      entityId,
      primitive: primitive.kind === "brush" ? translateBrush(primitive, delta, textureLock) : primitive,
    })),
    entities: o.entities.map((e) => moveEntity(e, delta, textureLock)),
  };
}

/** True if this selection holds anything that can be moved or copied (the worldspawn itself cannot). */
export function hasObjects(doc: MapDoc, sel: Selection): boolean {
  if (sel.brushes.size > 0) return true;
  return doc.entities.some((e) => sel.entities.has(e.id) && !isContainerEntity(doc, e.id));
}
