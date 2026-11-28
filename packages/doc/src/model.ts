import * as Y from "yjs";
import type { Brush, Entity, Face, MapDoc, MapFormat, Primitive, Vec3 } from "@gullymop/mapcore";

/**
 * Shared document layout (all in one Y.Doc):
 *
 *   meta            Y.Map     format, game?, formatHeader?
 *   entityOrder     Y.Array   entity ids in file order
 *   entities        Y.Map     id -> Y.Map {
 *                               props:      Y.Map   key -> value (merges per key)
 *                               propOrder:  Y.Array key order, for writing back
 *                               primitives: Y.Array primitive ids in order }
 *   primitives      Y.Map     id -> Y.Map, either
 *                               brush:  { kind, geometry, faces, textures }
 *                               opaque: { kind, raw }
 *
 * A brush's `geometry` (the face planes) is ONE value, so concurrent geometry
 * edits never produce a half-merged, invalid solid: last writer wins. Face
 * appearance is two maps keyed by face id: `textures` (the texture name) and
 * `faces` (one plain value with uv, rotation, scale and surface), so a
 * retexture and a move or turn (which realigns textures) both survive, as do
 * edits to different faces. Two people realigning the same face at the same
 * instant: the later alignment wins whole. (Rooms made before this used one
 * Y.Map per face with a register per field and no `textures` map; those are
 * still read and edited field by field.) This takes about 16 KB of server
 * memory a brush instead of 26.
 *
 * Values stored in the document are cloned on the way in and out, so callers
 * can never mutate shared state by accident.
 */

/** Origin used for local edits; the undo manager only tracks this. */
export const LOCAL_ORIGIN = "local";
/** Origin used when seeding a document from a map. */
export const INIT_ORIGIN = "init";

export interface Geometry {
  /** Face ids, in file order. */
  order: string[];
  points: Record<string, [Vec3, Vec3, Vec3]>;
}

export interface Roots {
  meta: Y.Map<unknown>;
  entityOrder: Y.Array<string>;
  entities: Y.Map<Y.Map<unknown>>;
  primitives: Y.Map<Y.Map<unknown>>;
}

export function roots(doc: Y.Doc): Roots {
  return {
    meta: doc.getMap("meta"),
    entityOrder: doc.getArray<string>("entityOrder"),
    entities: doc.getMap<Y.Map<unknown>>("entities"),
    primitives: doc.getMap<Y.Map<unknown>>("primitives"),
  };
}

export function isInitialized(doc: Y.Doc): boolean {
  return doc.getMap("meta").has("format");
}

export function docFormat(doc: Y.Doc): MapFormat {
  return (doc.getMap("meta").get("format") as MapFormat | undefined) ?? "valve";
}

const clone = <T>(v: T): T => structuredClone(v);

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** Everything about a face's look but its texture: stored as one plain value. */
export type FaceAlign = Pick<Face, "uv" | "rotation" | "scaleX" | "scaleY"> & { surface?: Face["surface"] };

/** The fields of a face that can change without changing the brush's shape. */
export type FaceData = FaceAlign & { texture: string };

/** A face's entry in a brush's `faces` map: its alignment, or a Y.Map of every field (rooms made before compact faces). */
export type StoredFace = FaceAlign | Y.Map<unknown>;

export function writeAlign(face: Face): FaceAlign {
  const d: FaceAlign = { uv: clone(face.uv), rotation: face.rotation, scaleX: face.scaleX, scaleY: face.scaleY };
  if (face.surface) d.surface = clone(face.surface);
  return d;
}

/** Adds a new face to a brush's maps. */
export function writeFace(prim: Y.Map<unknown>, face: Face): void {
  (prim.get("faces") as Y.Map<StoredFace>).set(face.id, writeAlign(face));
  textureMap(prim).set(face.id, face.texture);
}

function textureMap(prim: Y.Map<unknown>): Y.Map<string> {
  let t = prim.get("textures") as Y.Map<string> | undefined;
  if (!t) prim.set("textures", (t = new Y.Map<string>()));
  return t;
}

/** One field of a face, whichever way it is stored. */
export function faceField(prim: Y.Map<unknown>, id: string, key: keyof FaceData): unknown {
  const stored = (prim.get("faces") as Y.Map<StoredFace> | undefined)?.get(id);
  if (stored instanceof Y.Map) return stored.get(key);
  if (key === "texture") return (prim.get("textures") as Y.Map<string> | undefined)?.get(id);
  return stored ? (stored as Record<string, unknown>)[key] : undefined;
}

/**
 * Changes fields of a face, writing only what differs. The texture and the
 * alignment are stored apart, so a retexture and a move (which realigns the
 * texture) by two people at once both survive. Old-style faces change field
 * by field.
 */
export function patchFace(prim: Y.Map<unknown>, id: string, change: Partial<FaceData>): void {
  const faces = prim.get("faces") as Y.Map<StoredFace> | undefined;
  const stored = faces?.get(id);
  if (!faces || !stored) return;
  const changed = Object.entries(change).filter(([k, v]) => v !== undefined && JSON.stringify(faceField(prim, id, k as keyof FaceData)) !== JSON.stringify(v));
  if (changed.length === 0) return;
  if (stored instanceof Y.Map) {
    for (const [k, v] of changed) stored.set(k, clone(v));
    return;
  }
  let align: Record<string, unknown> | undefined;
  for (const [k, v] of changed) {
    if (k === "texture") textureMap(prim).set(id, v as string);
    else (align ??= { ...stored })[k] = clone(v);
  }
  if (align) faces.set(id, align as FaceAlign);
}

/** Removes a face from a brush's maps. */
export function deleteFace(prim: Y.Map<unknown>, id: string): void {
  (prim.get("faces") as Y.Map<StoredFace> | undefined)?.delete(id);
  (prim.get("textures") as Y.Map<string> | undefined)?.delete(id);
}

export function geometryOf(brush: Brush): Geometry {
  const points: Geometry["points"] = {};
  for (const f of brush.faces) points[f.id] = clone(f.points);
  return { order: brush.faces.map((f) => f.id), points };
}

export function writePrimitive(prim: Primitive): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  if (prim.kind === "opaque") {
    m.set("kind", "opaque");
    m.set("raw", prim.raw);
    return m;
  }
  m.set("kind", "brush");
  m.set("geometry", geometryOf(prim));
  const faces = new Y.Map<StoredFace>();
  const textures = new Y.Map<string>();
  for (const f of prim.faces) {
    faces.set(f.id, writeAlign(f));
    textures.set(f.id, f.texture);
  }
  m.set("faces", faces);
  m.set("textures", textures);
  return m;
}

export function writeEntity(r: Roots, entity: Entity): void {
  const em = new Y.Map<unknown>();
  const props = new Y.Map<string>();
  const order = new Y.Array<string>();
  const seen = new Set<string>();
  for (const [k, v] of entity.properties) {
    props.set(k, v);
    if (!seen.has(k)) {
      seen.add(k);
      order.push([k]);
    }
  }
  const prims = new Y.Array<string>();
  prims.push(entity.primitives.map((p) => p.id));
  em.set("props", props);
  em.set("propOrder", order);
  em.set("primitives", prims);
  r.entities.set(entity.id, em);
  for (const p of entity.primitives) r.primitives.set(p.id, writePrimitive(p));
  r.entityOrder.push([entity.id]);
}

/** Fills an empty document from a parsed map. */
export function initDocFromMap(doc: Y.Doc, map: MapDoc, origin: unknown = INIT_ORIGIN): void {
  doc.transact(() => {
    const r = roots(doc);
    r.meta.set("format", map.format);
    if (map.game !== undefined) r.meta.set("game", map.game);
    if (map.formatHeader !== undefined) r.meta.set("formatHeader", map.formatHeader);
    for (const e of map.entities) writeEntity(r, e);
  }, origin);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function defaultUv(format: MapFormat): Face["uv"] {
  return format === "valve"
    ? {
        type: "valve",
        uAxis: { x: 1, y: 0, z: 0, offset: 0 },
        vAxis: { x: 0, y: 0, z: -1, offset: 0 },
      }
    : { type: "standard", offsetX: 0, offsetY: 0 };
}

export function readPrimitive(m: Y.Map<unknown>, id: string, format: MapFormat): Primitive | undefined {
  if (m.get("kind") === "opaque") {
    return { kind: "opaque", id, raw: String(m.get("raw") ?? "") };
  }
  const geometry = m.get("geometry") as Geometry | undefined;
  if (!geometry) return undefined;

  const faces: Face[] = [];
  for (const faceId of geometry.order) {
    const points = geometry.points[faceId];
    if (!points) continue;
    const face: Face = {
      id: faceId,
      points: clone(points),
      texture: (faceField(m, faceId, "texture") as string | undefined) ?? "__TB_empty",
      uv: clone((faceField(m, faceId, "uv") as Face["uv"] | undefined) ?? defaultUv(format)),
      rotation: (faceField(m, faceId, "rotation") as number | undefined) ?? 0,
      scaleX: (faceField(m, faceId, "scaleX") as number | undefined) ?? 1,
      scaleY: (faceField(m, faceId, "scaleY") as number | undefined) ?? 1,
    };
    const surface = faceField(m, faceId, "surface") as Face["surface"] | undefined;
    if (surface) face.surface = clone(surface);
    faces.push(face);
  }
  return { kind: "brush", id, faces };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function readProperties(em: Y.Map<unknown>): Entity["properties"] {
  const props = em.get("props") as Y.Map<string> | undefined;
  const propOrder = em.get("propOrder") as Y.Array<string> | undefined;
  const properties: Entity["properties"] = [];
  if (props) {
    // Keys in recorded order first, then any that raced in without an order entry.
    const keys = uniqueStrings([...(propOrder?.toArray() ?? []), ...props.keys()]);
    for (const k of keys) {
      const v = props.get(k);
      if (v !== undefined) properties.push([k, v]);
    }
  }
  return properties;
}

export function readEntity(r: Roots, id: string, format: MapFormat): Entity | undefined {
  const em = r.entities.get(id);
  if (!em) return undefined;
  const properties = readProperties(em);
  const primIds = em.get("primitives") as Y.Array<string> | undefined;
  const primitives: Primitive[] = [];
  for (const pid of uniqueStrings(primIds?.toArray() ?? [])) {
    const pm = r.primitives.get(pid);
    const prim = pm ? readPrimitive(pm, pid, format) : undefined;
    if (prim) primitives.push(prim);
  }
  return { id, properties, primitives };
}

/** Snapshot of the shared document as a plain map. */
export function toMapDoc(doc: Y.Doc): MapDoc {
  const r = roots(doc);
  const format = docFormat(doc);
  const entities: Entity[] = [];
  for (const id of uniqueStrings(r.entityOrder.toArray())) {
    const e = readEntity(r, id, format);
    if (e) entities.push(e);
  }
  const result: MapDoc = { format, entities };
  const game = r.meta.get("game");
  if (typeof game === "string") result.game = game;
  const header = r.meta.get("formatHeader");
  if (typeof header === "string") result.formatHeader = header;
  return result;
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}

/**
 * Reads the shared document as a plain map, re-reading only the primitives
 * that changed since the last read; unchanged primitives are the very same
 * (frozen) objects, so later stages can cache work per primitive.
 */
export class MapDocReader {
  private cache = new Map<string, { source: Y.Map<unknown>; prim: Primitive }>();
  private dirty = new Set<string>();
  private format: MapFormat | null = null;
  private stop: () => void;

  constructor(private doc: Y.Doc) {
    const prims = roots(doc).primitives;
    const onChange = (events: Array<Y.YEvent<any>>): void => {
      for (const e of events) {
        if (e.target === prims) for (const k of (e as Y.YMapEvent<unknown>).keysChanged) this.dirty.add(k);
        else if (typeof e.path[0] === "string") this.dirty.add(e.path[0]);
      }
    };
    prims.observeDeep(onChange);
    this.stop = () => prims.unobserveDeep(onChange);
  }

  read(): MapDoc {
    const r = roots(this.doc);
    const format = docFormat(this.doc);
    if (format !== this.format) {
      this.cache.clear();
      this.format = format;
    }
    for (const id of this.dirty) this.cache.delete(id);
    this.dirty.clear();
    const primitive = (pid: string): Primitive | undefined => {
      const pm = r.primitives.get(pid);
      if (!pm) return undefined;
      const hit = this.cache.get(pid);
      if (hit && hit.source === pm) return hit.prim;
      const prim = readPrimitive(pm, pid, format);
      if (prim) this.cache.set(pid, { source: pm, prim: deepFreeze(prim) });
      return prim;
    };
    const entities: Entity[] = [];
    for (const id of uniqueStrings(r.entityOrder.toArray())) {
      const em = r.entities.get(id);
      if (!em) continue;
      const primIds = em.get("primitives") as Y.Array<string> | undefined;
      const prims: Primitive[] = [];
      for (const pid of uniqueStrings(primIds?.toArray() ?? [])) {
        const p = primitive(pid);
        if (p) prims.push(p);
      }
      entities.push({ id, properties: readProperties(em), primitives: prims });
    }
    const result: MapDoc = { format, entities };
    const game = r.meta.get("game");
    if (typeof game === "string") result.game = game;
    const header = r.meta.get("formatHeader");
    if (typeof header === "string") result.formatHeader = header;
    return result;
  }

  destroy(): void {
    this.stop();
  }
}
