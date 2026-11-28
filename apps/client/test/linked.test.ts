import { describe, expect, it } from "vitest";
import { applyAffine, getProperty, parseMap, rotationMatrix, type Affine } from "@gullymop/mapcore";
import { carryContents, compose, formatProtected, protectedKeys, contentPoints, contentsOf, formatTransform, invert, parseTransform, solveAffine, structureKey, translation } from "../src/linked";

const map = parseMap(`// Game: Generic
// Format: Valve
{
"classname" "worldspawn"
"mapversion" "220"
}
{
"classname" "func_group"
"_tb_type" "_tb_group"
"_tb_name" "Door"
"_tb_id" "1"
"_tb_linked_group_id" "abcd"
{
( 0 0 0 ) ( 0 1 0 ) ( 0 0 1 ) base [ 0 -1 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 0 0 0 ) ( 0 0 1 ) ( 1 0 0 ) base [ 1 0 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 0 0 0 ) ( 1 0 0 ) ( 0 1 0 ) base [ -1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1
( 16 16 16 ) ( 16 17 16 ) ( 17 16 16 ) base [ 1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1
( 16 16 16 ) ( 17 16 16 ) ( 16 16 17 ) base [ -1 0 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 16 16 16 ) ( 16 16 17 ) ( 16 17 16 ) base [ 0 1 0 0 ] [ 0 0 -1 0 ] 0 1 1
}
}
{
"classname" "light"
"origin" "8 8 8"
"angle" "0"
"_tb_group" "1"
}
`);
const group = map.entities[1]!;

describe("linked groups", () => {
  it("reads and writes TrenchBroom's transformation property", () => {
    const t = parseTransform("1 0 0 32 0 1 0 16 0 0 1 0 0 0 0 1");
    expect(t).toEqual(translation([32, 16, 0]));
    expect(formatTransform(t)).toBe("1 0 0 32 0 1 0 16 0 0 1 0 0 0 0 1");
    expect(formatTransform(translation([0, 0, 0]))).toBeUndefined();
    expect(parseTransform(undefined)).toEqual(translation([0, 0, 0]));
  });

  it("composes and inverts", () => {
    const r: Affine = { m: rotationMatrix(2, 90), t: [5, 0, 0] };
    const both = compose(r, invert(r)!);
    expect(formatTransform(both)).toBeUndefined();
  });

  it("collects a group's contents and recognizes a whole-group move", () => {
    const c = contentsOf(map, group);
    expect(c.primitives).toHaveLength(1);
    expect(c.entities.map((e) => getProperty(e, "classname"))).toEqual(["light"]);
    const pts = contentPoints(c);
    const a: Affine = { m: rotationMatrix(2, 90), t: [64, 0, 0] };
    const moved = pts.map((p) => applyAffine(a, p));
    expect(formatTransform(solveAffine(pts, moved)!)).toBe(formatTransform(a));
    // Moving only some points is not a whole-group transform.
    expect(solveAffine(pts, pts.map((p, i) => (i === 0 ? ([p[0] + 8, p[1], p[2]] as typeof p) : p)))).toBeNull();
  });

  it("carries contents into a sibling through its transformation", () => {
    const c = contentsOf(map, group);
    const out = carryContents(c, "1", translation([0, 0, 0]), "7", { m: rotationMatrix(2, 90), t: [100, 0, 0] }, 20)!;
    expect(out.entities[0]!.properties).toContainEqual(["_tb_group", "7"]);
    expect(out.entities[0]!.properties).toContainEqual(["origin", "92 8 8"]);
    expect(out.entities[0]!.properties).toContainEqual(["angle", "90"]);
    expect(out.primitives[0]!.id).not.toBe(c.primitives[0]!.id);
    expect(structureKey({ primitives: out.primitives, entities: out.entities })).toBe(structureKey(c));
  });

  it("keeps protected properties of the target", () => {
    const c = contentsOf(map, group);
    const light = c.entities[0]!;
    const target = { ...light, properties: [...light.properties.filter(([k]) => k !== "_tb_group"), ["_tb_group", "7"], ["targetname", "door2"], ["_tb_protected_properties", formatProtected(["targetname"])]] as Array<[string, string]> };
    const source = { ...c, entities: [{ ...light, properties: [...light.properties, ["targetname", "door1"], ["light", "300"]] as Array<[string, string]> }] };
    const out = carryContents(source, "1", translation([0, 0, 0]), "7", translation([0, 0, 0]), 20, [target])!;
    const props = Object.fromEntries(out.entities[0]!.properties);
    expect(props["targetname"]).toBe("door2"); // protected on the target
    expect(props["light"]).toBe("300"); // everything else follows the source
    expect(protectedKeys(out.entities[0]!)).toEqual(["targetname"]);
    expect(protectedKeys({ id: "x", primitives: [], properties: [["_tb_protected_properties", "a\\;b;c"]] })).toEqual(["a;b", "c"]);
  });
});
