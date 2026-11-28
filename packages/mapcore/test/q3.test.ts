import { describe, expect, it } from "vitest";
import { brushDefAsBrush, computeBrushGeometry, createBoxBrush, parseBrushDef, parseMap, parsePatch, tessellatePatch } from "../src";

const PATCH = `{
patchDef2
{
textures/base_wall/concrete
( 3 3 0 0 0 )
(
( ( 0 0 0 0 0 ) ( 0 32 0 0 0.5 ) ( 0 64 0 0 1 ) )
( ( 32 0 32 0.5 0 ) ( 32 32 32 0.5 0.5 ) ( 32 64 32 0.5 1 ) )
( ( 64 0 0 1 0 ) ( 64 32 0 1 0.5 ) ( 64 64 0 1 1 ) )
)
}
}`;

const box = createBoxBrush([0, 0, 0], [64, 64, 64], "base/wall");
const BRUSHDEF = `{\nbrushDef\n{\n${box.faces
  .map((f) => `${f.points.map((p) => `( ${p.join(" ")} )`).join(" ")} ( ( 0.015625 0 0 ) ( 0 0.015625 0 ) ) base/wall 0 0 0`)
  .join("\n")}\n}\n}`;

describe("Quake 3 patches", () => {
  it("reads and tessellates a patch", () => {
    const p = parsePatch(PATCH)!;
    expect(p).toMatchObject({ texture: "base_wall/concrete", width: 3, height: 3 });
    const m = tessellatePatch(p, 4);
    // 4×4 quads, two triangles a quad, both windings.
    expect(m.positions.length).toBe(4 * 4 * 4 * 9);
    // The middle of the curve is at half the control height.
    const zs = m.positions.filter((_, i) => i % 3 === 2);
    expect(Math.max(...zs)).toBeCloseTo(16);
  });
  it("survives a round trip through the map parser", () => {
    const doc = parseMap(`{\n"classname" "worldspawn"\n${PATCH}\n}\n`);
    const prim = doc.entities[0]!.primitives[0]!;
    expect(prim.kind).toBe("opaque");
    expect(parsePatch((prim as { raw: string }).raw)).not.toBeNull();
  });
});

describe("Quake 3 brush primitives", () => {
  it("reads a brushDef into a brush with the right shape", () => {
    const faces = parseBrushDef(BRUSHDEF)!;
    expect(faces).toHaveLength(6);
    const g = computeBrushGeometry(brushDefAsBrush("b", faces));
    expect(g.valid).toBe(true);
    expect(g.vertices).toHaveLength(8);
  });
});

describe("moving Quake 3 primitives", () => {
  it("moves patch control points and keeps the rest of the text", async () => {
    const { translateOpaque } = await import("../src");
    const moved = translateOpaque(PATCH, [10, 0, -5])!;
    const p = parsePatch(moved)!;
    expect(p.points[0]![0]!.slice(0, 3)).toEqual([10, 0, -5]);
    expect(p.points[1]![1]).toEqual([42, 32, 27, 0.5, 0.5]);
    expect(moved).toContain("( 3 3 0 0 0 )");
    expect(moved).toContain("textures/base_wall/concrete");
  });
  it("moves brush primitive planes, not texture matrices", async () => {
    const { translateOpaque } = await import("../src");
    const moved = translateOpaque(BRUSHDEF, [0, 0, 64])!;
    const faces = parseBrushDef(moved)!;
    expect(faces[0]!.matrix).toEqual([0.015625, 0, 0, 0, 0.015625, 0]);
    const g = computeBrushGeometry(brushDefAsBrush("b", faces));
    expect(Math.min(...g.vertices.map((v) => v[2]))).toBe(64);
  });
});

describe("turning and mirroring Quake 3 primitives", () => {
  it("turns a patch", async () => {
    const { transformOpaque } = await import("../src");
    const turned = transformOpaque(PATCH, ([x, y, z]) => [-y, x, z])!;
    expect(parsePatch(turned)!.points[2]![0]!.slice(0, 3)).toEqual([-0, 64, 0].map((n) => n + 0));
  });
  it("keeps a mirrored brush primitive a valid solid", async () => {
    const { transformOpaque } = await import("../src");
    const mirrored = transformOpaque(BRUSHDEF, ([x, y, z]) => [-x, y, z], true)!;
    const g = computeBrushGeometry(brushDefAsBrush("b", parseBrushDef(mirrored)!));
    expect(g.valid).toBe(true);
    expect(Math.min(...g.vertices.map((v) => v[0]))).toBe(-64);
    const plain = transformOpaque(BRUSHDEF, ([x, y, z]) => [-x, y, z], false)!;
    expect(computeBrushGeometry(brushDefAsBrush("b", parseBrushDef(plain)!)).valid).toBe(false);
  });
});

describe("editing Quake 3 primitives", () => {
  it("moves single patch control points", async () => {
    const { patchPoints, setPatchPoints } = await import("../src");
    expect(patchPoints(PATCH)).toHaveLength(9);
    const out = setPatchPoints(PATCH, new Map([[4, [32, 32, 48] as [number, number, number]]]))!;
    expect(patchPoints(out)[4]).toEqual([32, 32, 48]);
    expect(patchPoints(out)[3]).toEqual([32, 0, 32]);
    expect(parsePatch(out)!.points[1]![1]!.slice(3)).toEqual([0.5, 0.5]);
  });
  it("turns a brush primitive into an ordinary brush", async () => {
    const { brushDefToBrush } = await import("../src");
    const b = brushDefToBrush(BRUSHDEF, "x")!;
    expect(computeBrushGeometry(b).valid).toBe(true);
    expect(new Set(b.faces.map((f) => f.id)).size).toBe(6);
    expect(b.faces[0]!.texture).toBe("base/wall");
  });
});
