import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { indexEntities, parseFgd, parseMap, type MapDoc } from "@gullymop/mapcore";
import {
  emptySelection,
  expandSelection,
  isContainerEntity,
  setOpenGroups,
  movableIds,
  outlineFor,
  pruneSelection,
  selectionTarget,
} from "../src/selection";

const fixtures = join(__dirname, "..", "..", "..", "packages", "mapcore", "test", "fixtures");
const doc: MapDoc = parseMap(readFileSync(join(fixtures, "valve-layers.map"), "utf8"));
const worldBrush = doc.entities[0]!.primitives[0]!;
const point = doc.entities[2]!; // info_player_start at 0 0 24
const group = doc.entities[3]!; // _tb_group with a brush

describe("selection helpers", () => {
  it("clicking a brush in worldspawn selects the brush; point entities select the entity", () => {
    expect(isContainerEntity(doc, doc.entities[0]!.id)).toBe(true);
    expect(selectionTarget(doc, { entityId: doc.entities[0]!.id, brushId: worldBrush.id })).toEqual({
      kind: "brush",
      id: worldBrush.id,
    });
    expect(selectionTarget(doc, { entityId: point.id })).toEqual({ kind: "entity", id: point.id });
  });

  it("a closed group is picked whole; an opened group lets you pick inside it (TrenchBroom)", () => {
    const brush = group.primitives[0]!;
    expect(isContainerEntity(doc, group.id)).toBe(false);
    expect(selectionTarget(doc, { entityId: group.id, brushId: brush.id })).toEqual({ kind: "entity", id: group.id });
    setOpenGroups(new Set(["2"]));
    try {
      expect(isContainerEntity(doc, group.id)).toBe(true);
      expect(selectionTarget(doc, { entityId: group.id, brushId: brush.id })).toEqual({ kind: "brush", id: brush.id });
    } finally {
      setOpenGroups(new Set());
    }
  });

  it("expands a selected group to its member entities, nested groups included", () => {
    const nested: MapDoc = parseMap(`{
"classname" "worldspawn"
}
{
"classname" "func_group"
"_tb_type" "_tb_group"
"_tb_id" "7"
}
{
"classname" "func_group"
"_tb_type" "_tb_group"
"_tb_id" "8"
"_tb_group" "7"
}
{
"classname" "light"
"origin" "0 0 0"
"_tb_group" "8"
}
`);
    const outer = nested.entities[1]!;
    const all = expandSelection(nested, { entities: new Set([outer.id]), brushes: new Set() });
    expect([...all.entities].sort()).toEqual([nested.entities[1]!.id, nested.entities[2]!.id, nested.entities[3]!.id].sort());
    expect(selectionTarget(nested, { entityId: nested.entities[3]!.id })).toEqual({ kind: "entity", id: outer.id });
  });

  it("clicking a brush of a real brush entity selects the whole entity", () => {
    const withDoor: MapDoc = parseMap(`{
"classname" "worldspawn"
}
{
"classname" "func_door"
{
( 0 0 0 ) ( 0 1 0 ) ( 0 0 1 ) a [ 0 -1 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 0 0 0 ) ( 0 0 1 ) ( 1 0 0 ) a [ 1 0 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 0 0 0 ) ( 1 0 0 ) ( 0 1 0 ) a [ -1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1
( 8 8 8 ) ( 8 9 8 ) ( 9 8 8 ) a [ 1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1
( 8 8 8 ) ( 9 8 8 ) ( 8 8 9 ) a [ -1 0 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 8 8 8 ) ( 8 8 9 ) ( 8 9 8 ) a [ 0 1 0 0 ] [ 0 0 -1 0 ] 0 1 1
}
}`);
    const door = withDoor.entities[1]!;
    expect(selectionTarget(withDoor, { entityId: door.id, brushId: door.primitives[0]!.id })).toEqual({
      kind: "entity",
      id: door.id,
    });
  });

  it("movableIds does not count brushes twice", () => {
    const sel = emptySelection();
    sel.entities.add(group.id);
    sel.brushes.add(group.primitives[0]!.id); // belongs to the selected entity
    sel.brushes.add(worldBrush.id);
    expect(movableIds(doc, sel)).toEqual({ entityIds: [group.id], brushIds: [worldBrush.id] });
  });

  it("pruneSelection drops ids that no longer exist", () => {
    const sel = emptySelection();
    sel.entities.add(point.id);
    sel.entities.add("gone");
    sel.brushes.add(worldBrush.id);
    sel.brushes.add("gone-too");
    const pruned = pruneSelection(doc, sel);
    expect([...pruned.entities]).toEqual([point.id]);
    expect([...pruned.brushes]).toEqual([worldBrush.id]);
  });
});

describe("outlineFor", () => {
  it("outlines a brush with every polygon edge (a box has 24 edge segments across faces)", () => {
    const sel = emptySelection();
    sel.brushes.add(worldBrush.id);
    const lines = outlineFor(doc, sel);
    expect(lines.length).toBe(24 * 6); // 6 faces x 4 edges, 2 points x 3 numbers
  });

  it("outlines a point entity as a 12-edge box using the FGD size", () => {
    const sel = emptySelection();
    sel.entities.add(point.id);
    const defaults = outlineFor(doc, sel);
    expect(defaults.length).toBe(12 * 6);
    expect(Math.min(...defaults.filter((_, i) => i % 3 === 2))).toBe(16); // z: 24 - 8

    const defs = indexEntities(parseFgd("@PointClass size(-16 -16 0, 16 16 56) = info_player_start []").entities);
    const sized = outlineFor(doc, sel, defs);
    expect(Math.max(...sized.filter((_, i) => i % 3 === 2))).toBe(80); // z: 24 + 56
  });

  it("does not outline the same brush twice when it is selected both ways", () => {
    const sel = emptySelection();
    sel.entities.add(group.id);
    sel.brushes.add(group.primitives[0]!.id);
    expect(outlineFor(doc, sel).length).toBe(24 * 6);
  });

  it("is empty for an empty selection", () => {
    expect(outlineFor(doc, emptySelection()).length).toBe(0);
  });
});
