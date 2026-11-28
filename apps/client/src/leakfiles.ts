// Point files (.pts, .lin: the leak trace qbsp writes) and portal files (.prt).
type V3 = [number, number, number];

/** One point per line: "x y z". Lines that are not three numbers are skipped. */
export function parsePointFile(text: string): V3[] {
  const out: V3[] = [];
  for (const line of text.split(/\r?\n/)) {
    const n = line.trim().split(/\s+/).map(Number);
    if (n.length >= 3 && n.slice(0, 3).every(Number.isFinite)) out.push([n[0]!, n[1]!, n[2]!]);
  }
  return out;
}

/**
 * Portal polygons. Works for PRT1, PRT1-AM and PRT2: every line with "( x y z )"
 * groups is one polygon; header lines have none.
 */
export function parsePortalFile(text: string): V3[][] {
  const out: V3[][] = [];
  for (const line of text.split(/\r?\n/)) {
    const poly: V3[] = [];
    for (const m of line.matchAll(/\(([^)]*)\)/g)) {
      const n = m[1]!.trim().split(/\s+/).map(Number);
      if (n.length === 3 && n.every(Number.isFinite)) poly.push([n[0]!, n[1]!, n[2]!]);
    }
    if (poly.length >= 3) out.push(poly);
  }
  return out;
}

/** Segments for a polyline through the points. */
export function polylineSegments(points: V3[]): V3[] {
  const segs: V3[] = [];
  for (let i = 1; i < points.length; i++) segs.push(points[i - 1]!, points[i]!);
  return segs;
}

/** Segments outlining each polygon. */
export function outlineSegments(polys: V3[][]): V3[] {
  const segs: V3[] = [];
  for (const p of polys) for (let i = 0; i < p.length; i++) segs.push(p[i]!, p[(i + 1) % p.length]!);
  return segs;
}
