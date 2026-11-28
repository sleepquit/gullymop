// Edit › Select by Line Number: finds the entities and brushes that the given
// line numbers fall in, in the .map text as Gullymop writes it (Download .map).
import { getProperty, serializeMap, type MapDoc } from "@gullymop/mapcore";
import { selectionTarget, type Selection } from "./selection";

export interface LineRange {
  start: number;
  end: number;
}

export interface ObjectLines {
  /** Per entity, in file order. */
  entities: LineRange[];
  /** Per entity, the line range of each of its primitives. */
  primitives: LineRange[][];
}

/** Line ranges (1-based, inclusive) of every entity and primitive in map text. */
export function objectLines(text: string): ObjectLines {
  const entities: LineRange[] = [];
  const primitives: LineRange[][] = [];
  let line = 1;
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") {
      line++;
      inString = false; // strings never span lines in .map files
      continue;
    }
    if (inString) {
      if (c === "\\" && text[i + 1] === '"') i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i + 1 < text.length && text[i + 1] !== "\n") i++;
    } else if (c === "{") {
      if (depth === 0) {
        entities.push({ start: line, end: line });
        primitives.push([]);
      } else if (depth === 1) {
        primitives[primitives.length - 1]!.push({ start: line, end: line });
      }
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) entities[entities.length - 1]!.end = line;
      else if (depth === 1) {
        const list = primitives[primitives.length - 1]!;
        list[list.length - 1]!.end = line;
      }
    }
  }
  return { entities, primitives };
}

/** Parses "12, 40-45 90" into line numbers (ranges capped at 100,000 lines). */
export function parseLineNumbers(input: string): number[] {
  const out: number[] = [];
  for (const part of input.split(/[\s,;]+/)) {
    if (!part) continue;
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    for (let n = lo; n <= Math.min(hi, lo + 100_000); n++) out.push(n);
  }
  return out;
}

/**
 * What a click would select for each line: the brush (or its closed group) when
 * the line is inside a brush, otherwise the entity. Worldspawn and layers
 * themselves are never selected.
 */
export function selectionAtLines(doc: MapDoc, lineNumbers: number[]): Selection {
  const ranges = objectLines(serializeMap(doc));
  const sel: Selection = { entities: new Set(), brushes: new Set() };
  const within = (r: LineRange, n: number) => n >= r.start && n <= r.end;
  for (const n of lineNumbers) {
    const ei = ranges.entities.findIndex((r) => within(r, n));
    const entity = doc.entities[ei];
    if (!entity) continue;
    const pi = ranges.primitives[ei]!.findIndex((r) => within(r, n));
    const brush = entity.primitives[pi];
    const target = selectionTarget(doc, { entityId: entity.id, brushId: brush?.id });
    if (target.kind === "brush") {
      sel.brushes.add(target.id);
      continue;
    }
    const chosen = doc.entities.find((e) => e.id === target.id);
    if (!chosen) continue;
    const cls = getProperty(chosen, "classname");
    if (cls === "worldspawn" || getProperty(chosen, "_tb_type") === "_tb_layer") continue;
    sel.entities.add(target.id);
  }
  return sel;
}
