import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeBrushGeometry,
  createBoxBrush,
  faceTexCoords,
  paraxialAxes,
  parseMap,
  planeFromPoints,
  worldspawn,
  type Brush,
  type Face,
  type Vec3,
} from "../src";

const fixtureDir = join(__dirname, "fixtures");

function dotv(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Area vector of a polygon: points along the polygon's counter-clockwise normal. */
function areaVector(poly: Vec3[]): Vec3 {
  let x = 0;
  let y = 0;
  let z = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    x += a[1] * b[2] - a[2] * b[1];
    y += a[2] * b[0] - a[0] * b[2];
    z += a[0] * b[1] - a[1] * b[0];
  }
  return [x / 2, y / 2, z / 2];
}

const box = (min: Vec3, max: Vec3) => createBoxBrush(min, max, "t");

describe("planeFromPoints", () => {
  it("gives outward normals using the Quake point convention", () => {
    // -x face of the standard TrenchBroom cube
    const p = planeFromPoints([-64, -64, -16], [-64, -63, -16], [-64, -64, -15])!;
    expect(p.normal).toEqual([-1, 0, 0]);
    expect(p.dist).toBe(64);
  });

  it("returns null for collinear points", () => {
    expect(planeFromPoints([0, 0, 0], [1, 1, 1], [2, 2, 2])).toBeNull();
  });
});

describe("computeBrushGeometry", () => {
  it("builds a valid box with 6 quads and 8 corners", () => {
    const g = computeBrushGeometry(box([-64, -64, -16], [64, 64, 16]));
    expect(g.valid).toBe(true);
    expect(g.problems).toEqual([]);
    expect(g.faces).toHaveLength(6);
    for (const f of g.faces) expect(f.vertices).toHaveLength(4);
    expect(g.vertices).toHaveLength(8);
    expect(g.bounds).toEqual({ min: [-64, -64, -16], max: [64, 64, 16] });
  });

  it("orders polygon vertices counter-clockwise seen from outside", () => {
    const g = computeBrushGeometry(box([0, 0, 0], [32, 16, 8]));
    for (const f of g.faces) {
      const a = areaVector(f.vertices);
      expect(dotv(a, f.plane!.normal)).toBeGreaterThan(0);
    }
    // total face area of a 32x16x8 box
    const total = g.faces.reduce((s, f) => s + Math.hypot(...areaVector(f.vertices)), 0);
    expect(total).toBeCloseTo(2 * (32 * 16 + 32 * 8 + 16 * 8));
  });

  it("matches the box layout of brushes parsed from a TrenchBroom-style file", () => {
    const doc = parseMap(readFileSync(join(fixtureDir, "valve-layers.map"), "utf8"));
    const brush = worldspawn(doc)!.primitives[0] as Brush;
    const g = computeBrushGeometry(brush);
    expect(g.valid).toBe(true);
    expect(g.bounds).toEqual({ min: [-64, -64, -16], max: [64, 64, 16] });

    const generated = createBoxBrush([-64, -64, -16], [64, 64, 16], "x");
    expect(generated.faces.map((f) => f.points)).toEqual(brush.faces.map((f) => f.points));
  });

  it("handles non-box solids (triangular prism)", () => {
    const base = box([0, 0, 0], [64, 64, 64]);
    // Replace the +x face with a diagonal plane through (64,0,*) and (0,64,*).
    // (index 5 is +x; the box face order is -x, -y, -z, +z, +y, +x)
    const diag: Face = {
      ...base.faces[5]!,
      points: [
        [64, 0, 0],
        [64, 0, 1],
        [0, 64, 0],
      ],
    };
    // The +y face becomes redundant (it only touches at an edge), so drop it.
    const prism: Brush = { ...base, faces: [...base.faces.slice(0, 4), diag] };
    const g = computeBrushGeometry(prism);
    expect(g.problems).toEqual([]);
    expect(g.valid).toBe(true);
    expect(g.vertices).toHaveLength(6);
    expect(g.faces[4]!.vertices).toHaveLength(4);
    expect(g.faces[4]!.plane!.normal[0]).toBeCloseTo(Math.SQRT1_2);
  });

  it("flags an open brush as unbounded", () => {
    const open = box([0, 0, 0], [16, 16, 16]);
    open.faces.pop();
    const g = computeBrushGeometry(open);
    expect(g.valid).toBe(false);
    expect(g.problems.map((p) => p.code)).toContain("unbounded");
    expect(g.bounds).toBeNull();
  });

  it("flags a degenerate plane", () => {
    const b = box([0, 0, 0], [16, 16, 16]);
    b.faces[0]!.points = [
      [0, 0, 0],
      [1, 1, 1],
      [2, 2, 2],
    ];
    const g = computeBrushGeometry(b);
    expect(g.problems.map((p) => p.code)).toContain("degenerate-plane");
    expect(g.valid).toBe(false);
  });

  it("flags a redundant face that lies outside the solid", () => {
    const b = box([0, 0, 0], [16, 16, 16]);
    const extra = createBoxBrush([0, 0, 0], [100, 16, 16], "t").faces[5]!; // +x at x=100
    b.faces.push({ ...extra, id: "extra" });
    const g = computeBrushGeometry(b);
    expect(g.problems).toContainEqual(expect.objectContaining({ code: "empty-face", faceId: "extra" }));
  });

  it("flags duplicate planes", () => {
    const b = box([0, 0, 0], [16, 16, 16]);
    b.faces.push({ ...b.faces[0]!, id: "dup" });
    const g = computeBrushGeometry(b);
    expect(g.problems.map((p) => p.code)).toContain("duplicate-plane");
  });

  it("reports too few faces", () => {
    const b = box([0, 0, 0], [16, 16, 16]);
    b.faces = b.faces.slice(0, 3);
    const g = computeBrushGeometry(b);
    expect(g.problems.map((p) => p.code)).toContain("too-few-faces");
  });

  it("computes every brush in the fixtures as valid", () => {
    for (const name of ["valve-layers.map", "standard-basic.map", "standard-patch.map"]) {
      const doc = parseMap(readFileSync(join(fixtureDir, name), "utf8"));
      for (const e of doc.entities) {
        for (const p of e.primitives) {
          if (p.kind === "brush") expect(computeBrushGeometry(p).valid, name).toBe(true);
        }
      }
    }
  });
});

describe("texture coordinates", () => {
  const size = { width: 64, height: 64 };

  it("Valve: projects along the explicit axes with scale and offset", () => {
    const brush = box([0, 0, 0], [64, 64, 64]);
    const face: Face = {
      ...brush.faces[2]!, // -z face: axes [-1 0 0] [0 -1 0]
      scaleX: 2,
      scaleY: 1,
    };
    face.uv = {
      type: "valve",
      uAxis: { x: 1, y: 0, z: 0, offset: 8 },
      vAxis: { x: 0, y: 1, z: 0, offset: 0 },
    };
    const [u, v] = faceTexCoords(face, [0, 0, -1], [32, 16, 0], size);
    expect(u).toBeCloseTo((32 / 2 + 8) / 64);
    expect(v).toBeCloseTo(16 / 64);
  });

  it("Standard: floor projects x to s and -y to t", () => {
    const axes = paraxialAxes([0, 0, 1], 0, 1, 1);
    expect(axes.u).toEqual([1, 0, 0]);
    expect(axes.v).toEqual([0, -1, 0]);
  });

  it("Standard: 90 degree rotation swaps the axes", () => {
    const axes = paraxialAxes([0, 0, 1], 90, 1, 1);
    expect(axes.u[0]).toBeCloseTo(0);
    expect(axes.u[1]).toBeCloseTo(1);
    expect(axes.v[0]).toBeCloseTo(1);
    expect(axes.v[1]).toBeCloseTo(0);
  });

  it("Standard: scale divides the axes and offset is added", () => {
    const brush = createBoxBrush([0, 0, 0], [64, 64, 64], "t", { format: "standard" });
    const top = brush.faces[3]!;
    top.scaleX = 2;
    top.uv = { type: "standard", offsetX: 16, offsetY: 0 };
    const [u] = faceTexCoords(top, [0, 0, 1], [32, 0, 64], size);
    expect(u).toBeCloseTo((32 / 2 + 16) / 64);
  });

  it("picks wall projections from the normal", () => {
    expect(paraxialAxes([1, 0, 0], 0, 1, 1).u).toEqual([0, 1, 0]);
    expect(paraxialAxes([0, 1, 0], 0, 1, 1).u).toEqual([1, 0, 0]);
    expect(paraxialAxes([0, 0, -1], 0, 1, 1).v).toEqual([0, -1, 0]);
  });
});
