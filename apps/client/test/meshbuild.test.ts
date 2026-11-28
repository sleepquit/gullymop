import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createBoxBrush, indexEntities, parseFgd, parseMap, type MapDoc } from "@gullymop/mapcore";
import { buildScene, collectTextureNames } from "../src/meshbuild";

const fixtures = join(__dirname, "..", "..", "..", "packages", "mapcore", "test", "fixtures");
const load = (name: string): MapDoc => parseMap(readFileSync(join(fixtures, name), "utf8"));
const size64 = () => ({ width: 64, height: 64 });

describe("buildScene", () => {
  const doc = load("valve-layers.map");
  const scene = buildScene({ doc, sizeOf: size64 });

  it("splits geometry by layer and texture", () => {
    expect(scene.layers.map((l) => l.id)).toEqual(["default", "1"]);
    const base = scene.batches.get("default")!;
    const tris = (t: string) => base.find((b) => b.texture === t)!.positions.length / 9;
    // box: four wall quads, one floor quad, one ceiling quad -> 2 triangles each
    expect(tris("base_wall")).toBe(8);
    expect(tris("base_floor")).toBe(2);
    expect(tris("base_ceil")).toBe(2);
    expect(scene.batches.get("1")!.some((b) => b.texture === "shop/sign_open")).toBe(true);
  });

  it("emits consistent buffers", () => {
    for (const batches of scene.batches.values()) {
      for (const b of batches) {
        const verts = b.positions.length / 3;
        expect(b.normals.length).toBe(verts * 3);
        expect(b.uvs.length).toBe(verts * 2);
        expect(b.owners.length).toBe(verts / 3);
        for (let i = 0; i < verts; i++) {
          const len = Math.hypot(b.normals[i * 3]!, b.normals[i * 3 + 1]!, b.normals[i * 3 + 2]!);
          expect(len).toBeCloseTo(1);
        }
      }
    }
  });

  it("records which entity, brush and face each triangle belongs to", () => {
    const wall = scene.batches.get("default")!.find((b) => b.texture === "base_wall")!;
    const world = doc.entities[0]!;
    const brush = world.primitives[0]!;
    const wallFaces = brush.kind === "brush" ? new Set(brush.faces.filter((f) => f.texture === "base_wall").map((f) => f.id)) : new Set();
    for (const o of wall.owners) {
      expect(o).toMatchObject({ entityId: world.id, brushId: brush.id });
      expect(wallFaces.has(o.faceId)).toBe(true);
    }
    const signs = scene.batches.get("1")!.flatMap((b) => b.owners);
    expect(signs.every((o) => o.entityId === doc.entities[3]!.id)).toBe(true);
    expect(scene.points[0]!.entityId).toBe(doc.entities[2]!.id);
  });

  it("reports stats, bounds and point entities", () => {
    expect(scene.stats).toMatchObject({ brushes: 2, faces: 12, triangles: 24, invalidBrushes: 0 });
    expect(scene.problems).toEqual([]);
    expect(scene.bounds).toEqual({ min: [-64, -64, -16], max: [192, 64, 24] });
    expect(scene.points).toHaveLength(1);
    expect(scene.points[0]).toMatchObject({
      classname: "info_player_start",
      origin: [0, 0, 24],
      layerId: "1",
    });
    // layer and group helper entities are not counted as entities
    expect(scene.stats.entities).toBe(2);
  });

  it("computes UVs from texture size", () => {
    const small = buildScene({ doc, sizeOf: () => ({ width: 32, height: 32 }) });
    const big = buildScene({ doc, sizeOf: () => ({ width: 64, height: 64 }) });
    const a = small.batches.get("default")!.find((b) => b.texture === "base_floor")!;
    const b = big.batches.get("default")!.find((b) => b.texture === "base_floor")!;
    // Same vertices; smaller textures repeat twice as often.
    for (let i = 0; i < a.uvs.length; i++) expect(a.uvs[i]!).toBeCloseTo(b.uvs[i]! * 2);
  });

  it("uses FGD size and color for point entities", () => {
    const fgd = parseFgd(`@PointClass size(-16 -16 0, 16 16 56) color(255 0 0) = info_player_start []`);
    const withDefs = buildScene({ doc, sizeOf: size64, entityDefs: indexEntities(fgd.entities) });
    expect(withDefs.points[0]!.size).toEqual({ min: [-16, -16, 0], max: [16, 16, 56] });
    expect(withDefs.points[0]!.color).toEqual([1, 0, 0]);
  });
});

describe("invalid brushes", () => {
  it("reports an open brush and never emits unbounded triangles", () => {
    const brush = createBoxBrush([0, 0, 0], [64, 64, 64], "t");
    brush.faces.pop();
    const doc: MapDoc = {
      format: "valve",
      entities: [{ id: "e", properties: [["classname", "worldspawn"]], primitives: [brush] }],
    };
    const scene = buildScene({ doc, sizeOf: size64 });
    expect(scene.stats.invalidBrushes).toBe(1);
    expect(scene.problems[0]).toMatchObject({ entityIndex: 0, primitiveIndex: 0, classname: "worldspawn" });
    expect(scene.problems[0]!.codes).toContain("unbounded");
    for (const batches of scene.batches.values()) {
      for (const b of batches) for (const v of b.positions) expect(Math.abs(v)).toBeLessThan(1e5);
    }
  });
});

describe("collectTextureNames", () => {
  it("lists each texture once", () => {
    expect(collectTextureNames(load("valve-layers.map")).sort()).toEqual([
      "base_ceil",
      "base_floor",
      "base_wall",
      "shop/sign_open",
    ]);
  });

  it("counts patches as opaque, not drawn", () => {
    const scene = buildScene({ doc: load("standard-patch.map"), sizeOf: size64 });
    expect(scene.stats.opaquePrimitives).toBe(1);
    expect(scene.stats.brushes).toBe(1);
  });
});

describe("buildScene edges and object bounds", () => {
  it("emits each edge of a box once, and bounds per brush", () => {
    const brush = createBoxBrush([0, 0, 0], [64, 32, 16], "t");
    const doc: MapDoc = {
      format: "valve",
      entities: [{ id: "w", properties: [["classname", "worldspawn"]], primitives: [brush] }],
    };
    const scene = buildScene({ doc, sizeOf: size64 });
    const edges = [...scene.edges.values()][0]!;
    expect(edges.length / 6).toBe(12);
    expect(scene.objectBounds.get(brush.id)).toEqual({ min: [0, 0, 0], max: [64, 32, 16] });
  });
});
