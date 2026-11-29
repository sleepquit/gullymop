// Which brushes are solid in Walk Mode (pure; see app/walk.ts for the mode itself).
import { computeBrushGeometry, facePlane, getProperty, resolveTbLayers, type Brush, type Entity, type MapDoc, type Vec3 } from "@gullymop/mapcore";
import type { Collider } from "./walkphysics";

export interface GroupRule {
  pattern: string;
  collide: boolean;
}

/** Whether a class is solid when nobody said otherwise. */
export function solidByDefault(classname: string, description?: string): boolean {
  if (/^trigger_/i.test(classname) || /illusionary/i.test(classname)) return false;
  if (description && /\b(no collision|not solid|non-?solid|not collidable|invisible, not solid)\b/i.test(description)) return false;
  return true;
}

function compile(rules: readonly GroupRule[]): Array<{ re: RegExp; collide: boolean }> {
  const out: Array<{ re: RegExp; collide: boolean }> = [];
  for (const r of rules) {
    if (!r.pattern.trim()) continue;
    try {
      out.push({ re: new RegExp(r.pattern, "i"), collide: r.collide });
    } catch {
      // An unfinished pattern: skip it until it is valid.
    }
  }
  return out;
}

/** Names of the groups an entity sits in, innermost first. */
function groupNames(doc: MapDoc, e: Entity, byTbId: Map<string, Entity>): string[] {
  // A group's own brushes live in its func_group entity, so its own name counts too.
  const names: string[] = getProperty(e, "_tb_type") === "_tb_group" ? [getProperty(e, "_tb_name") ?? ""] : [];
  let parent = getProperty(e, "_tb_group");
  for (let depth = 0; parent && depth < 32; depth++) {
    const g = byTbId.get(parent);
    if (!g) break;
    names.push(getProperty(g, "_tb_name") ?? "");
    parent = getProperty(g, "_tb_group");
  }
  void doc;
  return names;
}

const planeCache = new WeakMap<Brush, Collider | null>();
function colliderOf(b: Brush): Collider | null {
  if (planeCache.has(b)) return planeCache.get(b)!;
  const planes = b.faces.map((f) => facePlane(f)).filter((p): p is NonNullable<typeof p> => p !== null);
  const g = computeBrushGeometry(b);
  let c: Collider | null = null;
  if (g.valid && g.vertices.length) {
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const v of g.vertices) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, v[k]!)), (max[k] = Math.max(max[k]!, v[k]!));
    c = { planes, min, max };
  }
  // Only unchanging (frozen) brushes are worth remembering.
  if (Object.isFrozen(b)) planeCache.set(b, c);
  return c;
}

/** The solids of a map for walking, and how many brushes were left out by the rules. */
export function collidersFor(
  doc: MapDoc,
  groupRules: readonly GroupRule[],
  hiddenLayers: ReadonlySet<string>,
  classIsSolid: (classname: string) => boolean = (c) => solidByDefault(c),
): { colliders: Collider[]; passable: number } {
  const rules = compile(groupRules);
  const byTbId = new Map<string, Entity>();
  for (const e of doc.entities) {
    const id = getProperty(e, "_tb_id");
    if (id && getProperty(e, "_tb_type") === "_tb_group") byTbId.set(id, e);
  }
  const { entityLayer } = resolveTbLayers(doc);
  const colliders: Collider[] = [];
  let passable = 0;
  doc.entities.forEach((e, i) => {
    if (hiddenLayers.has(entityLayer[i]!)) return;
    const brushes = e.primitives.filter((p): p is Brush => p.kind === "brush");
    if (brushes.length === 0) return;
    const names = groupNames(doc, e, byTbId);
    const rule = rules.find((r) => names.some((n) => r.re.test(n)));
    const classname = getProperty(e, "classname") ?? "";
    // A group entity's brushes belong to the world (func_group); its class is not the point.
    const solid = rule ? rule.collide : getProperty(e, "_tb_type") === "_tb_group" ? classIsSolid("func_group") : classIsSolid(classname);
    if (!solid) {
      passable += brushes.length;
      return;
    }
    for (const b of brushes) {
      const c = colliderOf(b);
      if (c) colliders.push(c);
    }
  });
  return { colliders, passable };
}

