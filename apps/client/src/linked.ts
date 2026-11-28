// Linked groups (TrenchBroom's format): groups that share "_tb_linked_group_id"
// hold the same contents, each placed by its own "_tb_transformation" (a 4×4
// matrix, row-major, omitted when it is the identity). Editing one group's
// contents copies them into its siblings through T_sibling · T_edited⁻¹.
// Pure functions; app/linked.ts runs the sync.
import {
  applyAffine,
  classname,
  cloneEntity,
  clonePrimitive,
  formatNumber,
  getProperty,
  transformBrush,
  type Affine,
  type Brush,
  type Entity,
  type MapDoc,
  type Primitive,
  type Vec3,
} from "@gullymop/mapcore";

export const LINK_KEY = "_tb_linked_group_id";
export const PROTECTED_KEY = "_tb_protected_properties";

/** Keys protected on an entity ("a;b", with "\\;" for a literal semicolon). */
export function protectedKeys(e: Entity): string[] {
  const raw = getProperty(e, PROTECTED_KEY);
  if (!raw) return [];
  return raw
    .split(/(?<!\\);/)
    .map((k) => k.replace(/\\;/g, ";"))
    .filter(Boolean);
}

export const formatProtected = (keys: string[]): string => keys.map((k) => k.replace(/;/g, "\\;")).join(";");
export const TRANSFORM_KEY = "_tb_transformation";

export const IDENTITY: Affine = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

export const isGroup = (e: Entity): boolean => getProperty(e, "_tb_type") === "_tb_group";
export const linkIdOf = (e: Entity): string | undefined => (isGroup(e) ? getProperty(e, LINK_KEY) || undefined : undefined);

export function parseTransform(text: string | undefined): Affine {
  const n = (text ?? "").trim().split(/\s+/).map(Number);
  if (n.length !== 16 || n.some((x) => !Number.isFinite(x))) return IDENTITY;
  return { m: [n[0]!, n[1]!, n[2]!, n[4]!, n[5]!, n[6]!, n[8]!, n[9]!, n[10]!], t: [n[3]!, n[7]!, n[11]!] };
}

const tidy = (x: number): number => {
  const r = Math.round(x * 1e6) / 1e6;
  return Object.is(r, -0) ? 0 : r;
};

/** The property value, or undefined for the identity (TrenchBroom leaves it out). */
export function formatTransform(a: Affine): string | undefined {
  const m = a.m.map(tidy);
  const t = a.t.map(tidy);
  if (m.every((x, i) => x === IDENTITY.m[i]) && t.every((x) => x === 0)) return undefined;
  const f = (x: number) => formatNumber(x);
  return [m[0], m[1], m[2], t[0], m[3], m[4], m[5], t[1], m[6], m[7], m[8], t[2], 0, 0, 0, 1].map((x) => f(x!)).join(" ");
}

/** a ∘ b: apply b, then a. */
export function compose(a: Affine, b: Affine): Affine {
  const m = new Array<number>(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[r * 3 + c] = a.m[r * 3]! * b.m[c]! + a.m[r * 3 + 1]! * b.m[3 + c]! + a.m[r * 3 + 2]! * b.m[6 + c]!;
  return { m: m as Affine["m"], t: applyAffine(a, b.t) };
}

export function invert(a: Affine): Affine | null {
  const [a0, a1, a2, a3, a4, a5, a6, a7, a8] = a.m;
  const det = a0 * (a4 * a8 - a5 * a7) - a1 * (a3 * a8 - a5 * a6) + a2 * (a3 * a7 - a4 * a6);
  if (Math.abs(det) < 1e-12) return null;
  const i = 1 / det;
  const m: Affine["m"] = [
    (a4 * a8 - a5 * a7) * i,
    (a2 * a7 - a1 * a8) * i,
    (a1 * a5 - a2 * a4) * i,
    (a5 * a6 - a3 * a8) * i,
    (a0 * a8 - a2 * a6) * i,
    (a2 * a3 - a0 * a5) * i,
    (a3 * a7 - a4 * a6) * i,
    (a1 * a6 - a0 * a7) * i,
    (a0 * a4 - a1 * a3) * i,
  ];
  const t = applyAffine({ m, t: [0, 0, 0] }, a.t);
  return { m, t: [-t[0], -t[1], -t[2]] };
}

export const translation = (d: Vec3): Affine => ({ m: [...IDENTITY.m] as Affine["m"], t: [...d] });

/** A group's contents: its own primitives and every entity inside it (nested groups too), in file order. */
export interface Contents {
  primitives: Primitive[];
  entities: Entity[];
}

export function contentsOf(doc: MapDoc, group: Entity): Contents {
  const ids = new Set([getProperty(group, "_tb_id") ?? ""]);
  const entities: Entity[] = [];
  let grew = true;
  const taken = new Set<string>();
  while (grew) {
    grew = false;
    for (const e of doc.entities) {
      if (taken.has(e.id) || !ids.has(getProperty(e, "_tb_group") ?? "\u0000")) continue;
      taken.add(e.id);
      grew = true;
      if (isGroup(e)) ids.add(getProperty(e, "_tb_id") ?? "");
    }
  }
  for (const e of doc.entities) if (taken.has(e.id)) entities.push(e);
  return { primitives: group.primitives, entities };
}

/** A fingerprint of what the contents are made of (not where they are). */
export function structureKey(c: Contents): string {
  const prim = (p: Primitive) => (p.kind === "brush" ? `b${p.faces.length}:${p.faces.map((f) => f.texture).join(",")}` : "o");
  const ent = (e: Entity) =>
    `${classname(e)}{${e.properties
      .filter(([k]) => k !== "origin" && k !== "angle" && k !== "_tb_id" && k !== "_tb_group" && k !== TRANSFORM_KEY)
      .map(([k, v]) => `${k}=${v}`)
      .join(";")}}[${e.primitives.map(prim).join("|")}]`;
  return `${c.primitives.map(prim).join("|")}#${c.entities.map(ent).join("#")}`;
}

/** Every position in the contents (brush plane points and entity origins), in a fixed order. */
export function contentPoints(c: Contents): Vec3[] {
  const pts: Vec3[] = [];
  const brush = (p: Primitive) => {
    if (p.kind === "brush") for (const f of p.faces) pts.push(...f.points);
  };
  c.primitives.forEach(brush);
  for (const e of c.entities) {
    const o = parseOrigin(e);
    if (o) pts.push(o);
    e.primitives.forEach(brush);
  }
  return pts;
}

const parseOrigin = (e: Entity): Vec3 | null => {
  const n = (getProperty(e, "origin") ?? "").trim().split(/\s+/).map(Number);
  return n.length === 3 && n.every(Number.isFinite) ? (n as Vec3) : null;
};

const close = (a: Vec3, b: Vec3, eps = 0.01): boolean => Math.abs(a[0] - b[0]) < eps && Math.abs(a[1] - b[1]) < eps && Math.abs(a[2] - b[2]) < eps;

export function samePoints(a: Vec3[], b: Vec3[]): boolean {
  return a.length === b.length && a.every((p, i) => close(p, b[i]!));
}

/** The affine map taking every `from` point to the matching `to` point, if there is one. */
export function solveAffine(from: Vec3[], to: Vec3[]): Affine | null {
  if (from.length !== to.length || from.length < 4) return null;
  // Four points that span space.
  const p0 = from[0]!;
  const picks = [0];
  const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  for (let i = 1; i < from.length && picks.length < 2; i++) if (Math.hypot(...sub(from[i]!, p0)) > 1e-6) picks.push(i);
  for (let i = 1; i < from.length && picks.length < 3; i++) {
    if (Math.hypot(...cross(sub(from[picks[1]!]!, p0), sub(from[i]!, p0))) > 1e-6) picks.push(i);
  }
  for (let i = 1; i < from.length && picks.length < 4; i++) {
    const n = cross(sub(from[picks[1]!]!, p0), sub(from[picks[2]!]!, p0));
    if (Math.abs(dot(n, sub(from[i]!, p0))) > 1e-6) picks.push(i);
  }
  if (picks.length < 4) return null;
  // Columns of D map to columns of E: M = E · D⁻¹.
  const d = picks.slice(1).map((i) => sub(from[i]!, p0));
  const e = picks.slice(1).map((i) => sub(to[i]!, to[0]!));
  const D: Affine = { m: [d[0]![0], d[1]![0], d[2]![0], d[0]![1], d[1]![1], d[2]![1], d[0]![2], d[1]![2], d[2]![2]], t: [0, 0, 0] };
  const Dinv = invert(D);
  if (!Dinv) return null;
  const E: Affine = { m: [e[0]![0], e[1]![0], e[2]![0], e[0]![1], e[1]![1], e[2]![1], e[0]![2], e[1]![2], e[2]![2]], t: [0, 0, 0] };
  const m = compose(E, Dinv).m;
  const mp0 = applyAffine({ m, t: [0, 0, 0] }, p0);
  const a: Affine = { m, t: sub(to[0]!, mp0) };
  return from.every((p, i) => close(applyAffine(a, p), to[i]!)) ? a : null;
}

export const isIdentity = (a: Affine): boolean => formatTransform(a) === undefined;

/**
 * The contents of `source` (placed by `sourceT`) carried into a group placed
 * by `targetT`: fresh ids, nested groups renumbered from `nextTbId`, direct
 * members pointing at `targetTbId`.
 */
export function carryContents(
  source: Contents,
  sourceTbId: string,
  sourceT: Affine,
  targetTbId: string,
  targetT: Affine,
  nextTbId: number,
  /** The target's current entities (same order), whose protected properties are kept. */
  targetEntities: Entity[] = [],
): { primitives: Primitive[]; entities: Entity[]; nextTbId: number } | null {
  const inv = invert(sourceT);
  if (!inv) return null;
  const M = compose(targetT, inv);
  const brush = (p: Primitive): Primitive => {
    const copy = clonePrimitive(p);
    return copy.kind === "brush" ? (transformBrush(copy as Brush, M, true) as Primitive) : copy;
  };
  const remap = new Map<string, string>([[sourceTbId, targetTbId]]);
  for (const e of source.entities) if (isGroup(e)) remap.set(getProperty(e, "_tb_id") ?? "", String(nextTbId++));
  const entities = source.entities.map((e) => {
    const copy = cloneEntity(e);
    const properties = copy.properties.map(([k, v]): [string, string] => {
      if ((k === "_tb_id" || k === "_tb_group") && remap.has(v)) return [k, remap.get(v)!];
      if (k === "origin") {
        const o = parseOrigin(e);
        return o ? [k, applyAffine(M, o).map((x) => formatNumber(tidy(x))).join(" ")] : [k, v];
      }
      if (k === "angle") {
        const a = Number(v);
        if (!Number.isFinite(a) || a === -1 || a === -2) return [k, v];
        const r = (a * Math.PI) / 180;
        const dir = applyAffine({ m: M.m, t: [0, 0, 0] }, [Math.cos(r), Math.sin(r), 0]);
        const deg = (((Math.atan2(dir[1], dir[0]) * 180) / Math.PI) % 360 + 360) % 360;
        return [k, formatNumber(tidy(deg))];
      }
      if (k === TRANSFORM_KEY) return [k, formatTransform(compose(M, parseTransform(v))) ?? ""];
      return [k, v];
    });
    // Nested linked groups keep their link and move with the group.
    const nested = isGroup(e) && getProperty(e, LINK_KEY) && !getProperty(e, TRANSFORM_KEY) ? formatTransform(M) : undefined;
    let props = properties.filter(([k, v]) => !(k === TRANSFORM_KEY && v === ""));
    if (nested) props.push([TRANSFORM_KEY, nested]);
    // Protected properties (on either side) keep the target's own values and list.
    const target = targetEntities[source.entities.indexOf(e)];
    if (target) {
      const guarded = new Set([...protectedKeys(e), ...protectedKeys(target), PROTECTED_KEY]);
      props = props.filter(([k]) => !guarded.has(k));
      for (const [k, v] of target.properties) if (guarded.has(k)) props.push([k, v]);
    }
    return { ...copy, properties: props, primitives: copy.primitives.map((p) => (p.kind === "brush" ? (transformBrush(p as Brush, M, true) as Primitive) : p)) };
  });
  return { primitives: source.primitives.map(brush), entities, nextTbId };
}
