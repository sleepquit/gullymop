import { facePolygons } from "./csg";
import { BASE_AXES, faceTexCoords, facePlane, paraxialAxes } from "./geometry";
import type { Brush, Face, MapDoc, MapFormat, Vec3 } from "./types";

/**
 * Converting a map between Standard (Quake) and Valve 220 texture alignment.
 * Shapes never change. Standard to Valve is exact. Valve to Standard is exact
 * for textures that are lined up with an axis-aligned projection (what
 * Standard can say); others (skewed, or projected along a slanted face) get
 * the nearest Standard alignment, and are counted in the report.
 */

export interface ConversionReport {
  faces: number;
  /** Faces whose texture will look different: Standard cannot express their Valve alignment. */
  approximated: number;
  /** Brushes with at least one such face. */
  approximatedBrushes: string[];
}

const round = (x: number, places: number): number => {
  const f = 10 ** places;
  const r = Math.round(x * f) / f;
  return Object.is(r, -0) ? 0 : r;
};

function baseFor(normal: Vec3): { u: Vec3; v: Vec3; s: number; t: number } {
  let best = 0;
  let bestDot = -Infinity;
  BASE_AXES.forEach(([n], i) => {
    const d = normal[0] * n[0] + normal[1] * n[1] + normal[2] * n[2];
    if (d - bestDot > 1e-6) {
      best = i;
      bestDot = d;
    }
  });
  const [, u, v] = BASE_AXES[best]!;
  const s = u[0] !== 0 ? 0 : u[1] !== 0 ? 1 : 2;
  const t = v[0] !== 0 ? 0 : v[1] !== 0 ? 1 : 2;
  return { u: [...u] as Vec3, v: [...v] as Vec3, s, t };
}

function toValve(face: Face): Face {
  if (face.uv.type === "valve") return face;
  const plane = facePlane(face);
  if (!plane) return face;
  const { u, v } = paraxialAxes(plane.normal, face.rotation, 1, 1);
  return {
    ...face,
    uv: {
      type: "valve",
      uAxis: { x: round(u[0], 6), y: round(u[1], 6), z: round(u[2], 6), offset: face.uv.offsetX },
      vAxis: { x: round(v[0], 6), y: round(v[1], 6), z: round(v[2], 6), offset: face.uv.offsetY },
    },
  };
}

function toStandard(face: Face): Face {
  if (face.uv.type === "standard") return face;
  const plane = facePlane(face);
  const { uAxis, vAxis } = face.uv;
  const fallback: Face = { ...face, uv: { type: "standard", offsetX: uAxis.offset, offsetY: vAxis.offset }, rotation: 0 };
  if (!plane) return fallback;
  const b = baseFor(plane.normal);
  const sx0 = face.scaleX === 0 ? 1 : face.scaleX;
  const sy0 = face.scaleY === 0 ? 1 : face.scaleY;
  // Effective axes (texels per unit), in the two coordinates the paraxial projection uses.
  const ue = [[uAxis.x, uAxis.y, uAxis.z][b.s]! / sx0, [uAxis.x, uAxis.y, uAxis.z][b.t]! / sx0];
  const ve = [[vAxis.x, vAxis.y, vAxis.z][b.s]! / sy0, [vAxis.x, vAxis.y, vAxis.z][b.t]! / sy0];
  const lenU = Math.hypot(ue[0]!, ue[1]!);
  if (lenU < 1e-9) return fallback;
  const angle = Math.atan2(ue[1]!, ue[0]!) - Math.atan2(b.u[b.t]!, b.u[b.s]!);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  // The base v axis turned by the same angle; the texture's v runs along it (or against it: a flip).
  const rv = [cos * b.v[b.s]! - sin * b.v[b.t]!, sin * b.v[b.s]! + cos * b.v[b.t]!];
  const along = rv[0]! * ve[0]! + rv[1]! * ve[1]!;
  const degrees = (((angle * 180) / Math.PI) % 360 + 360) % 360;
  return {
    ...face,
    uv: { type: "standard", offsetX: uAxis.offset, offsetY: vAxis.offset },
    rotation: round(degrees, 4),
    scaleX: round(1 / lenU, 6),
    scaleY: Math.abs(along) < 1e-9 ? 1 : round(1 / along, 6),
  };
}

/** Whether two versions of a face put the texture in the same place on its corners. */
function sameLook(a: Face, b: Face, corners: Vec3[], normal: Vec3): boolean {
  const one = { width: 1, height: 1 };
  return corners.every((p) => {
    const [s1, t1] = faceTexCoords(a, normal, p, one);
    const [s2, t2] = faceTexCoords(b, normal, p, one);
    return Math.abs(s1 - s2) < 0.05 && Math.abs(t1 - t2) < 0.05;
  });
}

/** A copy of the map in the other format, with a report on what could not be carried over exactly. */
export function convertMapFormat(doc: MapDoc, to: MapFormat): { doc: MapDoc; report: ConversionReport } {
  const out: MapDoc = structuredClone(doc);
  const report: ConversionReport = { faces: 0, approximated: 0, approximatedBrushes: [] };
  if (doc.format === to) return { doc: out, report };
  out.format = to;
  out.formatHeader = to === "valve" ? "Valve" : "Standard";
  for (const e of out.entities) {
    if (e.properties.some(([k, v]) => k === "classname" && v === "worldspawn")) {
      const rest = e.properties.filter(([k]) => k !== "mapversion");
      e.properties = to === "valve" ? [rest[0]!, ["mapversion", "220"], ...rest.slice(1)] : rest;
    }
    e.primitives = e.primitives.map((p) => {
      if (p.kind !== "brush") return p;
      const polys = to === "standard" ? facePolygons(p) : [];
      let off = false;
      const faces = p.faces.map((f) => {
        report.faces++;
        if (to === "valve") return toValve(f);
        const next = toStandard(f);
        const poly = polys.find((q) => q.face.id === f.id);
        if (poly && !sameLook(f, next, poly.vertices, poly.plane.normal)) {
          report.approximated++;
          off = true;
        }
        return next;
      });
      if (off) report.approximatedBrushes.push(p.id);
      return { ...p, faces } satisfies Brush;
    });
  }
  return { doc: out, report };
}
