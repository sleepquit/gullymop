import { describe, expect, it } from "vitest";
import {
  about,
  brushFromPoints,
  brushVertices,
  clipBrush,
  computeBrushGeometry,
  convexHull,
  createBoxBrush,
  faceAttributes,
  faceTexCoords,
  facePolygons,
  fitTexture,
  flipMatrix,
  flipPoints,
  hollowBrush,
  intersectBrushes,
  moveFace,
  moveVertices,
  nudgeTexture,
  resetAlignment,
  rotationMatrix,
  scaleMatrix,
  shearMatrix,
  subtractBrush,
  transformBrush,
  withAttributes,
  type Brush,
  type Vec3,
} from "../src";

const box = (min: Vec3, max: Vec3, texture = "t"): Brush => createBoxBrush(min, max, texture);
const bounds = (b: Brush) => computeBrushGeometry(b).bounds;
const valid = (b: Brush | null): boolean => b !== null && computeBrushGeometry(b).valid;
const volume = (b: Brush): number => {
  const g = bounds(b)!;
  return (g.max[0] - g.min[0]) * (g.max[1] - g.min[1]) * (g.max[2] - g.min[2]);
};
const size = { width: 64, height: 64 };

/** Texture coordinates at a world point of each face (to check texture lock). */
function uvAt(b: Brush, point: (faceIndex: number) => Vec3): Array<[number, number]> {
  const g = computeBrushGeometry(b);
  return b.faces.map((f, i) => faceTexCoords(f, g.faces[i]!.plane!.normal, point(i), size));
}

describe("transforms", () => {
  it("rotates 90 degrees exactly and keeps the brush valid", () => {
    const b = box([0, 0, 0], [64, 32, 16]);
    const r = transformBrush(b, about([0, 0, 0], rotationMatrix(2, 90)));
    expect(valid(r)).toBe(true);
    expect(bounds(r)).toEqual({ min: [-32, 0, 0], max: [0, 64, 16] });
  });

  it("flips and keeps every face pointing outward", () => {
    const b = box([0, 0, 0], [64, 32, 16]);
    const f = transformBrush(b, about([32, 0, 0], flipMatrix(0)));
    expect(valid(f)).toBe(true);
    expect(bounds(f)).toEqual(bounds(b));
  });

  it("keeps Valve textures glued to the surface (texture lock) through rotate, scale and shear", () => {
    const b = box([0, 0, 0], [64, 64, 64]);
    const corner = (i: number): Vec3 => computeBrushGeometry(b).faces[i]!.vertices[0]!;
    const before = uvAt(b, corner);
    for (const m of [rotationMatrix(2, 30), scaleMatrix([2, 1, 0.5]), shearMatrix(0, 2, 0.5)]) {
      const a = about([10, 20, 30], m);
      const t = transformBrush(b, a, true);
      const after = uvAt(t, (i) => {
        const p = corner(i);
        const q: Vec3 = [
          a.m[0] * p[0] + a.m[1] * p[1] + a.m[2] * p[2] + a.t[0],
          a.m[3] * p[0] + a.m[4] * p[1] + a.m[5] * p[2] + a.t[1],
          a.m[6] * p[0] + a.m[7] * p[1] + a.m[8] * p[2] + a.t[2],
        ];
        return q;
      });
      after.forEach(([s, t2], i) => {
        expect(s).toBeCloseTo(before[i]![0], 4);
        expect(t2).toBeCloseTo(before[i]![1], 4);
      });
    }
  });
});

describe("convex hull and vertex editing", () => {
  it("rebuilds a box from its corners, keeping textures on matching planes", () => {
    const b = box([0, 0, 0], [32, 32, 32], "wall");
    const r = brushFromPoints(brushVertices(b), b.faces, "fallback", "valve")!;
    expect(r.faces).toHaveLength(6);
    expect(r.faces.every((f) => f.texture === "wall")).toBe(true);
    expect(bounds(r)).toEqual(bounds(b));
  });

  it("finds the hull of a pyramid", () => {
    expect(convexHull([[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10], [1, 1, 1]])).toHaveLength(4);
  });

  it("moves a corner outward, and refuses one pushed inside", () => {
    const b = box([0, 0, 0], [32, 32, 32]);
    const moved = moveVertices(b, [{ from: [32, 32, 32], to: [48, 48, 48] }], "f", "valve");
    expect(valid(moved)).toBe(true);
    expect(brushVertices(moved!).some((v) => v[0] === 48 && v[1] === 48 && v[2] === 48)).toBe(true);
    expect(moveVertices(b, [{ from: [32, 32, 32], to: [16, 16, 16] }], "f", "valve")).toBeNull();
  });
});

describe("clip and CSG", () => {
  it("clips a box in half and adds the cut face", () => {
    const b = box([0, 0, 0], [64, 64, 64]);
    // Plane x = 32 facing +x keeps the -x half.
    const plane: [Vec3, Vec3, Vec3] = [[32, 0, 0], [32, 0, 64], [32, 64, 0]];
    const half = clipBrush(b, plane, "cut", "valve")!;
    expect(bounds(half)).toEqual({ min: [0, 0, 0], max: [32, 64, 64] });
    const other = clipBrush(b, flipPoints(plane), "cut", "valve")!;
    expect(bounds(other)).toEqual({ min: [32, 0, 0], max: [64, 64, 64] });
  });

  it("intersects overlapping boxes and returns null for disjoint ones", () => {
    const i = intersectBrushes([box([0, 0, 0], [64, 64, 64]), box([32, 32, 32], [96, 96, 96])])!;
    expect(bounds(i)).toEqual({ min: [32, 32, 32], max: [64, 64, 64] });
    expect(intersectBrushes([box([0, 0, 0], [8, 8, 8]), box([16, 16, 16], [24, 24, 24])])).toBeNull();
  });

  it("subtracts into convex pieces that fill the rest exactly", () => {
    const big = box([0, 0, 0], [96, 96, 96], "rock");
    const hole = box([32, 32, -8], [64, 64, 104], "brick");
    const pieces = subtractBrush(big, hole);
    expect(pieces.length).toBeGreaterThanOrEqual(4);
    expect(pieces.every(valid)).toBe(true);
    const total = pieces.reduce((s, p) => s + volume(p), 0);
    expect(total).toBeCloseTo(96 * 96 * 96 - 32 * 32 * 96);
    // Faces lying on the hole's sides take the hole's texture.
    expect(pieces.some((p) => p.faces.some((f) => f.texture === "brick"))).toBe(true);
    expect(subtractBrush(big, box([200, 200, 200], [210, 210, 210]))).toEqual([big]);
  });

  it("hollows a box into six walls", () => {
    const walls = hollowBrush(box([0, 0, 0], [128, 128, 128]), 16)!;
    expect(walls).toHaveLength(6);
    const total = walls.reduce((s, p) => s + volume(p), 0);
    expect(total).toBeCloseTo(128 ** 3 - 96 ** 3);
  });

  it("extrudes a face, and refuses to make a face vanish", () => {
    const b = box([0, 0, 0], [64, 64, 64]);
    const top = facePolygons(b).find((p) => p.plane.normal[2] === 1)!.face;
    expect(bounds(moveFace(b, top.id, 32)!)).toEqual({ min: [0, 0, 0], max: [64, 64, 96] });
    expect(moveFace(b, top.id, -64)).toBeNull();
  });
});

describe("texture alignment", () => {
  it("fits the texture once across a face", () => {
    const b = box([0, 0, 0], [128, 64, 64]);
    const p = facePolygons(b).find((x) => x.plane.normal[2] === 1)!;
    const fitted = fitTexture(p.face, p.vertices, size);
    const us = p.vertices.map((v) => faceTexCoords(fitted, p.plane.normal, v, size)[0]);
    expect(Math.max(...us) - Math.min(...us)).toBeCloseTo(1);
    expect(Math.min(...us)).toBeCloseTo(0);
  });

  it("rotates Valve axes about the face normal and resets them", () => {
    const f = box([0, 0, 0], [64, 64, 64]).faces[3]!; // +z
    const r = withAttributes(f, { rotation: 90 });
    expect(r.rotation).toBe(90);
    expect(r.uv.type === "valve" && Math.abs(r.uv.uAxis.y)).toBeCloseTo(1);
    const reset = resetAlignment(r);
    expect(faceAttributes(reset)).toEqual({ offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1, rotation: 0 });
  });

  it("nudges along the texture axis closest to the direction asked for", () => {
    const f = box([0, 0, 0], [64, 64, 64]).faces[3]!; // +z, u = +x
    expect(faceAttributes(nudgeTexture(f, [1, 0, 0], 8)).offsetX).toBe(-8);
    expect(faceAttributes(nudgeTexture(f, [0, 1, 0], 8)).offsetY).not.toBe(0);
  });
});
