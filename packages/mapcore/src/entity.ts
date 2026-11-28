import { clonePrimitive } from "./brush";
import type { Entity, MapDoc } from "./types";

export function getProperty(entity: Entity, key: string): string | undefined {
  return entity.properties.find(([k]) => k === key)?.[1];
}

/** Sets a property, keeping its position if it already exists. */
export function setProperty(entity: Entity, key: string, value: string): void {
  const existing = entity.properties.find(([k]) => k === key);
  if (existing) existing[1] = value;
  else entity.properties.push([key, value]);
}

export function removeProperty(entity: Entity, key: string): boolean {
  const i = entity.properties.findIndex(([k]) => k === key);
  if (i < 0) return false;
  entity.properties.splice(i, 1);
  return true;
}

export function classname(entity: Entity): string | undefined {
  return getProperty(entity, "classname");
}

export function worldspawn(doc: MapDoc): Entity | undefined {
  return doc.entities.find((e) => classname(e) === "worldspawn");
}

/**
 * Structural equality that ignores generated ids. Two documents are "equal"
 * when they would serialize to the same map regardless of how ids were assigned.
 */
export function docsEqual(a: MapDoc, b: MapDoc): boolean {
  const strip = (_key: string, value: unknown): unknown => (_key === "id" ? undefined : value);
  return JSON.stringify(a, strip) === JSON.stringify(b, strip);
}

/** A copy of an entity, its properties and its primitives, with fresh ids. */
export function cloneEntity(entity: Entity, newId: () => string = () => globalThis.crypto.randomUUID()): Entity {
  return {
    id: newId(),
    properties: entity.properties.map(([k, v]) => [k, v]),
    primitives: entity.primitives.map((p) => clonePrimitive(p, newId)),
  };
}

/** Keys an entity lists more than once (a .map may; the engine keeps the last value). */
export function duplicateKeys(e: Entity): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const [k] of e.properties) {
    if (seen.has(k)) dup.add(k);
    seen.add(k);
  }
  return [...dup];
}

/** One line describing repeated keys in a map, or null when there are none. */
export function describeDuplicateKeys(doc: MapDoc): string | null {
  const hits = doc.entities
    .map((e, i) => ({ i, name: classname(e) ?? "entity", keys: duplicateKeys(e) }))
    .filter((h) => h.keys.length > 0);
  if (hits.length === 0) return null;
  const sample = hits
    .slice(0, 3)
    .map((h) => `#${h.i} ${h.name} (${h.keys.join(", ")})`)
    .join("; ");
  return `${hits.length} entit${hits.length === 1 ? "y lists" : "ies list"} a key more than once: ${sample}${hits.length > 3 ? "; …" : ""}. Rooms keep the last value of each, as the Quake engine does.`;
}
