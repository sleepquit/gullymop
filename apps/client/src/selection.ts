import {
  computeBrushGeometry,
  flattenEntityDef,
  getProperty,
  type Brush,
  type Entity,
  type EntityIndex,
  type MapDoc,
  type Vec3,
} from "@gullymop/mapcore";

/** What is selected, by stable id. */
export interface Selection {
  entities: Set<string>;
  brushes: Set<string>;
}

export const emptySelection = (): Selection => ({ entities: new Set(), brushes: new Set() });

export function isEmpty(sel: Selection): boolean {
  return sel.entities.size === 0 && sel.brushes.size === 0;
}

/** Drops ids that no longer exist in the document. */
export function pruneSelection(doc: MapDoc, sel: Selection): Selection {
  const entities = new Set<string>();
  const brushes = new Set<string>();
  for (const e of doc.entities) {
    if (sel.entities.has(e.id)) entities.add(e.id);
    for (const p of e.primitives) if (sel.brushes.has(p.id)) brushes.add(p.id);
  }
  return { entities, brushes };
}

/**
 * TrenchBroom groups: a closed group is picked as a whole; a group you have
 * opened (double click) lets you pick what is inside. These are the
 * `_tb_id`s of the open group and the groups around it.
 */
let openGroups = new Set<string>();
export function setOpenGroups(ids: Set<string>): void {
  openGroups = ids;
}
export function getOpenGroups(): Set<string> {
  return openGroups;
}

const isGroup = (e: Entity): boolean => getProperty(e, "_tb_type") === "_tb_group";

/** True for entities that are containers, where clicking a brush selects the brush itself. */
export function isContainerEntity(doc: MapDoc, entityId: string): boolean {
  const e = doc.entities.find((x) => x.id === entityId);
  if (!e) return false;
  const cls = getProperty(e, "classname");
  const type = getProperty(e, "_tb_type");
  if (type === "_tb_group") return openGroups.has(getProperty(e, "_tb_id") ?? "");
  return cls === "worldspawn" || type === "_tb_layer";
}

/** The group entity with this `_tb_id`. */
export function groupByTbId(doc: MapDoc, tbId: string): Entity | undefined {
  return doc.entities.find((e) => isGroup(e) && getProperty(e, "_tb_id") === tbId);
}

/** The outermost closed group around an entity (or the entity itself). */
function outermostClosed(doc: MapDoc, e: Entity): Entity {
  let current = e;
  for (let depth = 0; depth < 64; depth++) {
    const parentId = getProperty(current, "_tb_group");
    if (parentId === undefined || openGroups.has(parentId)) return current;
    const parent = groupByTbId(doc, parentId);
    if (!parent) return current;
    current = parent;
  }
  return current;
}

/** The id to select when the user clicks something belonging to `entityId`/`brushId`. */
export function selectionTarget(
  doc: MapDoc,
  hit: { entityId: string; brushId?: string | undefined },
): { kind: "brush" | "entity"; id: string } {
  if (hit.brushId && isContainerEntity(doc, hit.entityId)) return { kind: "brush", id: hit.brushId };
  const e = doc.entities.find((x) => x.id === hit.entityId);
  return { kind: "entity", id: e ? outermostClosed(doc, e).id : hit.entityId };
}

/** The selection plus every member of selected groups (entities whose `_tb_group` points at them), recursively. */
export function expandSelection(doc: MapDoc, sel: Selection): Selection {
  const entities = new Set(sel.entities);
  const groupIds = new Set<string>();
  for (const e of doc.entities) if (entities.has(e.id) && isGroup(e)) groupIds.add(getProperty(e, "_tb_id") ?? "");
  let grew = groupIds.size > 0;
  while (grew) {
    grew = false;
    for (const e of doc.entities) {
      const parent = getProperty(e, "_tb_group");
      if (parent === undefined || !groupIds.has(parent) || entities.has(e.id)) continue;
      entities.add(e.id);
      grew = true;
      if (isGroup(e)) groupIds.add(getProperty(e, "_tb_id") ?? "");
    }
  }
  return { entities, brushes: new Set(sel.brushes) };
}

/** Everything that would move if this selection were moved, without double counting. */
export function movableIds(doc: MapDoc, sel: Selection): { entityIds: string[]; brushIds: string[] } {
  const all = expandSelection(doc, sel);
  const covered = new Set<string>();
  for (const e of doc.entities) {
    if (all.entities.has(e.id)) for (const p of e.primitives) covered.add(p.id);
  }
  return {
    entityIds: [...all.entities],
    brushIds: [...all.brushes].filter((id) => !covered.has(id)),
  };
}

function parseOrigin(value: string | undefined): Vec3 | null {
  if (value === undefined) return null;
  const n = value.trim().split(/\s+/).map(Number);
  return n.length >= 3 && n.slice(0, 3).every(Number.isFinite) ? [n[0]!, n[1]!, n[2]!] : null;
}

const BOX_EDGES: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 3], [3, 2], [2, 0], [4, 5], [5, 7], [7, 6], [6, 4], [0, 4], [1, 5], [2, 6], [3, 7],
];

function brushEdges(brush: Brush, out: number[]): void {
  const g = computeBrushGeometry(brush);
  for (const f of g.faces) {
    const n = f.vertices.length;
    if (n < 3) continue;
    if (f.vertices.some((v) => Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(v[2])) > 1e5)) continue;
    for (let i = 0; i < n; i++) {
      const a = f.vertices[i]!;
      const b = f.vertices[(i + 1) % n]!;
      out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
  }
}

/** Line segments (pairs of xyz points) outlining the selection, for drawing a highlight. */
export function outlineFor(doc: MapDoc, selIn: Selection, entityDefs?: EntityIndex): Float32Array {
  const sel = expandSelection(doc, selIn);
  const out: number[] = [];
  const done = new Set<string>();
  const brushById = new Map<string, Brush>();
  for (const e of doc.entities) for (const p of e.primitives) if (p.kind === "brush") brushById.set(p.id, p);

  const addBrush = (id: string): void => {
    if (done.has(id)) return;
    done.add(id);
    const b = brushById.get(id);
    if (b) brushEdges(b, out);
  };

  for (const id of sel.brushes) addBrush(id);
  for (const e of doc.entities) {
    if (!sel.entities.has(e.id)) continue;
    if (e.primitives.length > 0) {
      for (const p of e.primitives) addBrush(p.id);
      continue;
    }
    const origin = parseOrigin(getProperty(e, "origin"));
    if (!origin) continue;
    const name = getProperty(e, "classname") ?? "";
    const size = (entityDefs ? flattenEntityDef(entityDefs, name)?.size : undefined) ?? {
      min: [-8, -8, -8] as Vec3,
      max: [8, 8, 8] as Vec3,
    };
    const corner = (i: number): Vec3 => [
      origin[0] + (i & 1 ? size.max[0] : size.min[0]),
      origin[1] + (i & 2 ? size.max[1] : size.min[1]),
      origin[2] + (i & 4 ? size.max[2] : size.min[2]),
    ];
    for (const [a, b] of BOX_EDGES) out.push(...corner(a), ...corner(b));
  }
  return new Float32Array(out);
}
