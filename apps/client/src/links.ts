// Entity links: an entity whose "target" (or "killtarget", "pathtarget",
// "combattarget", or a numbered one like "target2") names another entity's
// "targetname". Pure functions; app/links.ts draws them.
import type { MapDoc } from "@gullymop/mapcore";

export type LinkKind = "target" | "kill";

export interface EntityLink {
  /** Entity indexes in doc.entities. */
  from: number;
  to: number;
  kind: LinkKind;
}

const SOURCE_KEY = /^(target|killtarget|pathtarget|combattarget)\d*$/;

export function entityLinks(doc: MapDoc): EntityLink[] {
  const byName = new Map<string, number[]>();
  doc.entities.forEach((e, i) => {
    for (const [key, value] of e.properties) {
      if (key !== "targetname" || !value) continue;
      const list = byName.get(value);
      if (list) list.push(i);
      else byName.set(value, [i]);
    }
  });
  const links: EntityLink[] = [];
  const seen = new Set<string>();
  doc.entities.forEach((e, from) => {
    for (const [key, value] of e.properties) {
      if (!value || !SOURCE_KEY.test(key)) continue;
      const kind: LinkKind = key.startsWith("killtarget") ? "kill" : "target";
      for (const to of byName.get(value) ?? []) {
        if (to === from) continue;
        const key = `${from}>${to}>${kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        links.push({ from, to, kind });
      }
    }
  });
  return links;
}

/** The links reachable from the given entities, following links either way. */
export function linksConnectedTo(links: EntityLink[], start: Iterable<number>): EntityLink[] {
  const touching = new Map<number, EntityLink[]>();
  for (const l of links) {
    for (const end of [l.from, l.to]) {
      const list = touching.get(end);
      if (list) list.push(l);
      else touching.set(end, [l]);
    }
  }
  const reached = new Set<number>(start);
  const queue = [...reached];
  const out = new Set<EntityLink>();
  while (queue.length) {
    const n = queue.pop()!;
    for (const l of touching.get(n) ?? []) {
      out.add(l);
      for (const end of [l.from, l.to]) {
        if (!reached.has(end)) {
          reached.add(end);
          queue.push(end);
        }
      }
    }
  }
  return links.filter((l) => out.has(l));
}

type V3 = [number, number, number];

/**
 * Line segments (pairs of points) for links between the given centers, with a
 * small arrowhead at the middle of each pointing at the target.
 */
export function linkSegments(links: EntityLink[], centerOf: (index: number) => V3 | undefined): Map<LinkKind, V3[]> {
  const out = new Map<LinkKind, V3[]>([
    ["target", []],
    ["kill", []],
  ]);
  for (const l of links) {
    const a = centerOf(l.from);
    const b = centerOf(l.to);
    if (!a || !b) continue;
    const segs = out.get(l.kind)!;
    segs.push(a, b);
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d);
    if (len < 1e-6) continue;
    const u: V3 = [d[0] / len, d[1] / len, d[2] / len];
    const size = Math.min(12, len / 4);
    const mid: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    // Two perpendiculars so the arrow reads in every view.
    const p1 = normalize(Math.abs(u[2]) > 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 0, 1]));
    const p2 = normalize(cross(u, p1));
    for (const p of [p1, p2]) {
      for (const sign of [1, -1]) {
        segs.push(mid, [
          mid[0] - u[0] * size + p[0] * size * 0.5 * sign,
          mid[1] - u[1] * size + p[1] * size * 0.5 * sign,
          mid[2] - u[2] * size + p[2] * size * 0.5 * sign,
        ]);
      }
    }
  }
  return out;
}

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const normalize = (v: V3): V3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
