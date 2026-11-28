import {
  classname,
  brushDefAsBrush,
  brushDefTexCoords,
  computeBrushGeometry,
  entityAngles,
  parseBrushDef,
  parsePatch,
  tessellatePatch,
  type OpaquePrimitive,
  modelAttribute,
  resolveModel,
  type ModelRef,
  faceTexCoords,
  flattenEntityDef,
  getProperty,
  resolveTbLayers,
  type Bounds,
  type BrushProblemCode,
  type EntityIndex,
  type MapDoc,
  type TbLayer,
  type TextureSize,
  type Vec3,
} from "@gullymop/mapcore";

/**
 * Pure (no WebGL) conversion of a map into render-ready triangle buffers,
 * grouped by layer and texture so layers can be toggled and each texture
 * becomes one draw call.
 */

/** Side of the regions of space that batches are split into. */
const REGION = 1024;

/** Faces with vertices beyond this are treated as unbounded and not drawn. */
const DRAW_LIMIT = 1e5;

/** Which entity and brush a triangle belongs to (for picking). */
export interface OwnerRef {
  entityId: string;
  brushId: string;
  faceId: string;
}

export interface TextureBatch {
  texture: string;
  /** xyz per vertex, three vertices per triangle. */
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  /** One entry per triangle. */
  owners: OwnerRef[];
}

export interface PointMarker {
  entityIndex: number;
  entityId: string;
  classname: string;
  origin: Vec3;
  size: { min: Vec3; max: Vec3 };
  /** 0..1 */
  color: [number, number, number];
  layerId: string;
  /** Model to show in place of the box, from the class's model(...) attribute. */
  model?: ModelRef;
  /** [pitch, yaw, roll] degrees. */
  angles: Vec3;
}

export interface ProblemEntry {
  entityIndex: number;
  primitiveIndex: number;
  classname: string;
  layerId: string;
  codes: BrushProblemCode[];
  messages: string[];
  center: Vec3 | null;
}

export interface SceneStats {
  entities: number;
  brushes: number;
  faces: number;
  triangles: number;
  invalidBrushes: number;
  /** Primitives we preserve but do not draw (patches, brush primitives). */
  opaquePrimitives: number;
}

export interface BuiltScene {
  layers: TbLayer[];
  batches: Map<string, TextureBatch[]>;
  points: PointMarker[];
  problems: ProblemEntry[];
  bounds: Bounds | null;
  /** Bounds of each entity that has geometry or an origin, by entity index. */
  entityBounds: Map<number, Bounds>;
  /** Bounds of each brush (by brush id) and each point entity (by entity id). */
  objectBounds: Map<string, Bounds>;
  /** Brush edges per layer, as pairs of xyz points (each edge once), for the 2D views. */
  edges: Map<string, Float32Array>;
  /** The layer each entity is in, by entity id. */
  layerOf: Map<string, string>;
  stats: SceneStats;
}

export interface BuildInput {
  doc: MapDoc;
  /** Pixel size of a texture; placeholders can report any nominal size. */
  sizeOf: (texture: string) => TextureSize;
  entityDefs?: EntityIndex;
  defaultColor?: [number, number, number];
  /** Entities and brushes hidden in this view (View › Hide), by id. */
  hidden?: Set<string>;
}

export function collectTextureNames(doc: MapDoc): string[] {
  const names = new Set<string>();
  for (const e of doc.entities) {
    for (const p of e.primitives) {
      if (p.kind === "brush") for (const f of p.faces) names.add(f.texture);
      else for (const part of opaqueWork(p)?.parts ?? []) names.add(part.texture);
    }
  }
  return [...names];
}

interface Accumulator {
  positions: number[];
  normals: number[];
  uvs: number[];
  owners: OwnerRef[];
}

/**
 * A batch (or a layer's edges) while the scene is collected: what goes in it
 * is recorded as a fingerprint plus the work to fill it, and the work is only
 * done when the fingerprint differs from the last build. Brush objects stay
 * the same object while unchanged, so after an edit only the batches that
 * hold changed brushes are refilled, and the viewer keeps the GPU buffers of
 * the rest.
 */
interface Pending<T> {
  h1: number;
  h2: number;
  n: number;
  work: Array<(into: T) => void>;
}

const newPending = <T,>(): Pending<T> => ({ h1: 0x811c9dc5, h2: 0x2545f491, n: 0, work: [] });

function mix(p: { h1: number; h2: number; n: number }, v: number): void {
  p.h1 = Math.imul(p.h1 ^ v, 0x01000193) >>> 0;
  p.h2 = (Math.imul(p.h2 ^ (v >>> 16), 0x5bd1e995) + (v & 0xffff)) >>> 0;
  p.n++;
}

const fingerprint = (p: { h1: number; h2: number; n: number }): string => `${p.h1.toString(36)}.${p.h2.toString(36)}.${p.n}`;

const serials = new WeakMap<object, number>();
let nextSerial = 1;
/**
 * A number for each brush object, stable while the object lives. Only frozen
 * objects (the shared map's reader hands those out) can be trusted not to
 * change in place; anything else gets a new number every time.
 */
function serialOf(o: object): number {
  if (!Object.isFrozen(o)) return nextSerial++;
  let n = serials.get(o);
  if (n === undefined) serials.set(o, (n = nextSerial++));
  return n;
}

function stringHash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** Last build's batches and edges, by layer and texture, with their fingerprints. */
const batchCache = new Map<string, { print: string; batch: TextureBatch }>();
const edgeCache = new Map<string, { print: string; edges: Float32Array }>();

function isHelperEntity(type: string | undefined): boolean {
  return type === "_tb_layer" || type === "_tb_group";
}

function parseOrigin(value: string | undefined): Vec3 | null {
  if (value === undefined) return null;
  const n = value.trim().split(/\s+/).map(Number);
  return n.length >= 3 && n.slice(0, 3).every(Number.isFinite) ? [n[0]!, n[1]!, n[2]!] : null;
}

/** Grows bounds to take in a point: a new box for null, else the same box, changed in place. */
function grow(bounds: Bounds | null, p: Vec3): Bounds {
  if (!bounds) return { min: [p[0], p[1], p[2]], max: [p[0], p[1], p[2]] };
  for (let k = 0; k < 3; k++) {
    if (p[k]! < bounds.min[k]!) bounds.min[k] = p[k]!;
    if (p[k]! > bounds.max[k]!) bounds.max[k] = p[k]!;
  }
  return bounds;
}

export function buildScene(input: BuildInput): BuiltScene {
  const { doc, sizeOf, entityDefs } = input;
  const defaultColor = input.defaultColor ?? [0.6, 0.6, 0.6];
  const { layers, entityLayer } = resolveTbLayers(doc);

  const acc = new Map<string, Map<string, Pending<Accumulator>>>();
  const edgeAcc = new Map<string, Pending<number[]>>();
  const edgesFor = (layerId: string): Pending<number[]> => {
    let e = edgeAcc.get(layerId);
    if (!e) edgeAcc.set(layerId, (e = newPending()));
    return e;
  };
  const layerOf = new Map<string, string>();
  const hidden = input.hidden;
  const objectBounds = new Map<string, Bounds>();
  const points: PointMarker[] = [];
  const problems: ProblemEntry[] = [];
  const stats: SceneStats = {
    entities: 0,
    brushes: 0,
    faces: 0,
    triangles: 0,
    invalidBrushes: 0,
    opaquePrimitives: 0,
  };
  let bounds: Bounds | null = null;
  const entityBounds = new Map<number, Bounds>();
  const growEntity = (index: number, p: Vec3): void => {
    const b = entityBounds.get(index);
    if (b) grow(b, p);
    else entityBounds.set(index, grow(null, p));
  };

  // Batches are per layer, texture and region of space, so an edit only
  // refills the batches near it (a texture used all over the map is not one
  // huge batch). A brush goes in the region of its center.
  const batchFor = (layerId: string, texture: string, cell: string): Pending<Accumulator> => {
    let perLayer = acc.get(layerId);
    if (!perLayer) acc.set(layerId, (perLayer = new Map()));
    const key = `${texture}\u0000${cell}`;
    let a = perLayer.get(key);
    if (!a) perLayer.set(key, (a = newPending()));
    return a;
  };

  doc.entities.forEach((entity, entityIndex) => {
    const type = getProperty(entity, "_tb_type");
    const entityKey = stringHash(entity.id);
    const name = classname(entity) ?? "(no classname)";
    const layerId = entityLayer[entityIndex]!;
    layerOf.set(entity.id, layerId);
    if (!isHelperEntity(type)) stats.entities++;
    if (hidden?.has(entity.id)) return;

    entity.primitives.forEach((prim, primitiveIndex) => {
      if (hidden?.has(prim.id)) return;
      if (prim.kind === "opaque") {
        stats.opaquePrimitives++;
        // Quake 3 patches and brush primitives are kept as text but still drawn.
        const work = opaqueWork(prim);
        if (!work) return;
        const owner: OwnerRef = { entityId: entity.id, brushId: prim.id, faceId: "" };
        const primKey = serialOf(prim);
        for (const part of work.parts) {
          const p = batchFor(layerId, part.texture, cellOf(work.bounds));
          mix(p, primKey);
          mix(p, entityKey);
          p.work.push((a) => {
            for (let i = 0; i < part.positions.length; i++) a.positions.push(part.positions[i]!);
            for (let i = 0; i < part.normals.length; i++) a.normals.push(part.normals[i]!);
            for (let i = 0; i < part.uvs.length; i++) a.uvs.push(part.uvs[i]!);
            for (let i = 0; i < part.positions.length / 9; i++) a.owners.push(owner);
          });
          stats.triangles += part.positions.length / 9;
        }
        if (work.bounds) {
          bounds = grow(grow(bounds, work.bounds.min), work.bounds.max);
          growEntity(entityIndex, work.bounds.min);
          growEntity(entityIndex, work.bounds.max);
          objectBounds.set(prim.id, { min: [...work.bounds.min], max: [...work.bounds.max] });
        }
        const pe = edgesFor(layerId);
        mix(pe, primKey);
        pe.work.push((into) => {
          for (let i = 0; i < work.edges.length; i++) into.push(work.edges[i]!);
        });
        return;
      }
      stats.brushes++;
      stats.faces += prim.faces.length;
      const work = brushWork(prim);
      const { geometry, edgeList } = work;
      const primKey = serialOf(prim);

      geometry.faces.forEach((fg, faceIndex) => {
        const face = prim.faces[faceIndex]!;
        const plane = fg.plane;
        if (!plane || fg.vertices.length < 3) return;
        if (fg.vertices.some((v) => Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])) > DRAW_LIMIT)) {
          return;
        }
        const size = sizeOf(face.texture);
        const p = batchFor(layerId, face.texture, work.cell);
        mix(p, primKey);
        mix(p, faceIndex);
        mix(p, entityKey);
        mix(p, (size.width << 16) ^ size.height);
        stats.triangles += fg.vertices.length - 2;
        p.work.push((a) => {
          const owner: OwnerRef = { entityId: entity.id, brushId: prim.id, faceId: face.id };
          const uv = fg.vertices.map((v) => {
            const [s, t] = faceTexCoords(face, plane.normal, v, size);
            // Map `t` grows downward; with flipped image uploads that is -v.
            return [s, -t] as const;
          });
          const push = (i: number): void => {
            const v = fg.vertices[i]!;
            a.positions.push(v[0], v[1], v[2]);
            a.normals.push(plane.normal[0], plane.normal[1], plane.normal[2]);
            a.uvs.push(uv[i]![0], uv[i]![1]);
          };
          for (let i = 1; i < fg.vertices.length - 1; i++) {
            push(0);
            push(i);
            push(i + 1);
            a.owners.push(owner);
          }
        });
      });

      const brushBounds = work.bounds;
      if (brushBounds) {
        bounds = grow(grow(bounds, brushBounds.min), brushBounds.max);
        growEntity(entityIndex, brushBounds.min);
        growEntity(entityIndex, brushBounds.max);
        // A copy: callers may change what they get, the cache must not change.
        objectBounds.set(prim.id, { min: [...brushBounds.min], max: [...brushBounds.max] });
      }

      const pe = edgesFor(layerId);
      mix(pe, primKey);
      pe.work.push((into) => {
        for (let i = 0; i < edgeList.length; i++) into.push(edgeList[i]!);
      });

      if (!geometry.valid) {
        stats.invalidBrushes++;
        const finite = geometry.vertices.filter(
          (v) => Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])) <= DRAW_LIMIT,
        );
        const center: Vec3 | null = finite.length
          ? [
              finite.reduce((s, v) => s + v[0], 0) / finite.length,
              finite.reduce((s, v) => s + v[1], 0) / finite.length,
              finite.reduce((s, v) => s + v[2], 0) / finite.length,
            ]
          : null;
        problems.push({
          entityIndex,
          primitiveIndex,
          classname: name,
          layerId,
          codes: [...new Set(geometry.problems.map((p) => p.code))],
          messages: [...new Set(geometry.problems.map((p) => p.message))],
          center,
        });
      }
    });

    // Point entities: anything with an origin and no brushes.
    if (entity.primitives.length === 0 && !isHelperEntity(type) && name !== "worldspawn") {
      const origin = parseOrigin(getProperty(entity, "origin"));
      if (origin) {
        const def = entityDefs ? flattenEntityDef(entityDefs, name) : undefined;
        const prop = (k: string): string | undefined => getProperty(entity, k);
        const model = def ? resolveModel(modelAttribute(def), prop) : null;
        points.push({
          entityIndex,
          entityId: entity.id,
          classname: name,
          origin,
          size: def?.size ?? { min: [-8, -8, -8], max: [8, 8, 8] },
          color: def?.color ?? defaultColor,
          layerId,
          angles: entityAngles(prop),
          ...(model ? { model } : {}),
        });
        bounds = grow(bounds, origin);
        const size = def?.size ?? { min: [-8, -8, -8] as Vec3, max: [8, 8, 8] as Vec3 };
        const lo: Vec3 = [origin[0] + size.min[0], origin[1] + size.min[1], origin[2] + size.min[2]];
        const hi: Vec3 = [origin[0] + size.max[0], origin[1] + size.max[1], origin[2] + size.max[2]];
        growEntity(entityIndex, lo);
        growEntity(entityIndex, hi);
        objectBounds.set(entity.id, { min: lo, max: hi });
      }
    }
  });

  const batches = new Map<string, TextureBatch[]>();
  const seenBatches = new Set<string>();
  for (const [layerId, perTexture] of acc) {
    batches.set(
      layerId,
      [...perTexture].map(([textureAndCell, pending]) => {
        const texture = textureAndCell.slice(0, textureAndCell.indexOf("\u0000"));
        const key = `${layerId}\u0000${textureAndCell}`;
        seenBatches.add(key);
        const print = fingerprint(pending);
        const hit = batchCache.get(key);
        if (hit && hit.print === print) return hit.batch;
        const a: Accumulator = { positions: [], normals: [], uvs: [], owners: [] };
        for (const w of pending.work) w(a);
        const batch: TextureBatch = {
          texture,
          positions: new Float32Array(a.positions),
          normals: new Float32Array(a.normals),
          uvs: new Float32Array(a.uvs),
          owners: a.owners,
        };
        batchCache.set(key, { print, batch });
        return batch;
      }),
    );
  }
  for (const key of [...batchCache.keys()]) if (!seenBatches.has(key)) batchCache.delete(key);

  const edges = new Map<string, Float32Array>();
  for (const [layerId, pending] of edgeAcc) {
    const print = fingerprint(pending);
    const hit = edgeCache.get(layerId);
    if (hit && hit.print === print) {
      edges.set(layerId, hit.edges);
      continue;
    }
    const list: number[] = [];
    for (const w of pending.work) w(list);
    const arr = new Float32Array(list);
    edgeCache.set(layerId, { print, edges: arr });
    edges.set(layerId, arr);
  }
  for (const key of [...edgeCache.keys()]) if (!edgeAcc.has(key)) edgeCache.delete(key);

  return { layers, batches, points, problems, bounds, entityBounds, objectBounds, edges, layerOf, stats };
}

interface OpaquePart {
  texture: string;
  positions: number[];
  normals: number[];
  uvs: number[];
}

/** Triangles, outline and bounds of a Quake 3 patch or brush primitive, cached per primitive object. */
const opaqueCache = new WeakMap<object, { parts: OpaquePart[]; edges: number[]; bounds: Bounds | null } | null>();
function opaqueWork(prim: OpaquePrimitive): { parts: OpaquePart[]; edges: number[]; bounds: Bounds | null } | null {
  const hit = opaqueCache.get(prim);
  if (hit !== undefined) return hit;
  let result: { parts: OpaquePart[]; edges: number[]; bounds: Bounds | null } | null = null;
  const patch = /\bpatchDef[23]\b/.test(prim.raw) ? parsePatch(prim.raw) : null;
  if (patch) {
    const m = tessellatePatch(patch);
    const normals: number[] = [];
    for (let i = 0; i < m.positions.length; i += 9) {
      const p = m.positions;
      const ux = p[i + 3]! - p[i]!, uy = p[i + 4]! - p[i + 1]!, uz = p[i + 5]! - p[i + 2]!;
      const vx = p[i + 6]! - p[i]!, vy = p[i + 7]! - p[i + 1]!, vz = p[i + 8]! - p[i + 2]!;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l, ny /= l, nz /= l;
      normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    }
    result = { parts: [{ texture: m.texture, positions: m.positions, normals, uvs: m.uvs }], edges: m.edges, bounds: boundsOf(m.positions) };
  } else if (/\bbrushDef\b/.test(prim.raw)) {
    const faces = parseBrushDef(prim.raw);
    if (faces) {
      const geometry = computeBrushGeometry(brushDefAsBrush(prim.id, faces));
      const byTexture = new Map<string, OpaquePart>();
      const edges: number[] = [];
      const all: number[] = [];
      geometry.faces.forEach((fg, i) => {
        const face = faces[i]!;
        const n = fg.plane?.normal;
        if (!n || fg.vertices.length < 3) return;
        let part = byTexture.get(face.texture);
        if (!part) byTexture.set(face.texture, (part = { texture: face.texture, positions: [], normals: [], uvs: [] }));
        const put = (k: number): void => {
          const v = fg.vertices[k]!;
          const [s, t] = brushDefTexCoords(face, n, v);
          part!.positions.push(v[0], v[1], v[2]);
          part!.normals.push(n[0], n[1], n[2]);
          part!.uvs.push(s, -t);
        };
        for (let k = 1; k < fg.vertices.length - 1; k++) put(0), put(k), put(k + 1);
        for (let k = 0; k < fg.vertices.length; k++) {
          const a = fg.vertices[k]!;
          const b = fg.vertices[(k + 1) % fg.vertices.length]!;
          edges.push(a[0], a[1], a[2], b[0], b[1], b[2]);
          all.push(a[0], a[1], a[2]);
        }
      });
      if (byTexture.size) result = { parts: [...byTexture.values()], edges, bounds: boundsOf(all) };
    }
  }
  opaqueCache.set(prim, result);
  return result;
}

function boundsOf(xyz: number[]): Bounds | null {
  if (xyz.length < 3) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < xyz.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = xyz[i + k]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  return { min, max };
}

/**
 * Geometry and outline of a brush, cached per brush object: the map reader
 * hands back the same (frozen) object for brushes that did not change, so
 * a rebuild after an edit only works out the brushes that did.
 */
interface BrushWork {
  geometry: ReturnType<typeof computeBrushGeometry>;
  edgeList: number[];
  /** Bounds of the drawable vertices. */
  bounds: Bounds | null;
  /** Region of space its faces are batched in. */
  cell: string;
}

function cellOf(b: Bounds | null): string {
  return b ? `${Math.floor((b.min[0] + b.max[0]) / 2 / REGION)},${Math.floor((b.min[1] + b.max[1]) / 2 / REGION)},${Math.floor((b.min[2] + b.max[2]) / 2 / REGION)}` : "";
}
const brushCache = new WeakMap<object, BrushWork>();
function brushWork(prim: Parameters<typeof computeBrushGeometry>[0]): BrushWork {
  const hit = brushCache.get(prim);
  if (hit) return hit;
  const geometry = computeBrushGeometry(prim);
  // Each edge is shared by two faces; keep it once.
  const edgeList: number[] = [];
  const seen = new Set<string>();
  for (const fg of geometry.faces) {
    const n = fg.vertices.length;
    if (n < 2 || fg.vertices.some((v) => Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])) > DRAW_LIMIT)) continue;
    for (let i = 0; i < n; i++) {
      const a = fg.vertices[i]!;
      const b = fg.vertices[(i + 1) % n]!;
      const ka = a.map((x) => x.toFixed(3)).join(",");
      const kb = b.map((x) => x.toFixed(3)).join(",");
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edgeList.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
  }
  let bounds: Bounds | null = null;
  for (const v of geometry.vertices) if (Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])) <= DRAW_LIMIT) bounds = grow(bounds, v);
  const out = { geometry, edgeList, bounds, cell: cellOf(bounds) };
  // Only frozen brushes cannot change under the cache.
  if (Object.isFrozen(prim)) brushCache.set(prim, out);
  return out;
}
