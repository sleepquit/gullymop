import { describe, expect, it } from "vitest";
import { createBoxBrush, getProperty, type MapDoc } from "@gullymop/mapcore";
import { duplicateObjects, offsetObjects, parseClipboard, selectionOf, selectionToMapText } from "../src/objects";

function sample(): MapDoc {
  return {
    format: "valve",
    entities: [
      { id: "w", properties: [["classname", "worldspawn"]], primitives: [createBoxBrush([0, 0, 0], [64, 64, 64], "wall")] },
      { id: "l", properties: [["classname", "light"], ["origin", "8 8 8"]], primitives: [] },
      { id: "d", properties: [["classname", "func_door"]], primitives: [createBoxBrush([100, 0, 0], [110, 64, 96], "door")] },
    ],
  };
}

describe("duplicate", () => {
  it("copies brushes into their entity and entities whole, moved, with fresh ids", () => {
    const doc = sample();
    const brushId = doc.entities[0]!.primitives[0]!.id;
    const out = duplicateObjects(doc, { brushes: new Set([brushId]), entities: new Set(["l", "d"]) }, [16, 0, 0]);
    expect(out.primitives).toHaveLength(1);
    expect(out.primitives[0]!.entityId).toBe("w");
    expect(out.primitives[0]!.primitive.id).not.toBe(brushId);
    expect(out.entities.map((e) => getProperty(e, "classname"))).toEqual(["light", "func_door"]);
    expect(getProperty(out.entities[0]!, "origin")).toBe("24 8 8");
    const door = out.entities[1]!.primitives[0]!;
    expect(door.kind === "brush" && door.faces[0]!.points[0]![0]).toBe(116);
    const sel = selectionOf(out);
    expect(sel.brushes.size).toBe(1);
    expect(sel.entities.size).toBe(2);
  });

  it("never duplicates the worldspawn itself", () => {
    expect(duplicateObjects(sample(), { brushes: new Set(), entities: new Set(["w"]) }).entities).toHaveLength(0);
  });
});

describe("clipboard", () => {
  it("round-trips a selection through .map text", () => {
    const doc = sample();
    const brushId = doc.entities[0]!.primitives[0]!.id;
    const text = selectionToMapText(doc, { brushes: new Set([brushId]), entities: new Set(["l"]) });
    expect(text).toContain('"classname" "light"');
    const parsed = parseClipboard(text, "target-world")!;
    expect(parsed.format).toBe("valve");
    expect(parsed.objects.primitives.map((p) => p.entityId)).toEqual(["target-world"]);
    expect(parsed.objects.entities.map((e) => getProperty(e, "classname"))).toEqual(["light"]);
  });

  it("accepts bare brushes, as TrenchBroom copies them", () => {
    const doc = sample();
    const text = selectionToMapText(doc, { brushes: new Set([doc.entities[0]!.primitives[0]!.id]), entities: new Set() });
    const bare = text.slice(text.indexOf("{", text.indexOf('"worldspawn"')), text.lastIndexOf("}"));
    const parsed = parseClipboard(bare, "w2");
    expect(parsed?.objects.primitives).toHaveLength(1);
  });

  it("drops TrenchBroom layer and group keys, and rejects non-map text", () => {
    const text = '{\n"classname" "light"\n"origin" "0 0 0"\n"_tb_layer" "5"\n}\n';
    const parsed = parseClipboard(text, "w")!;
    expect(parsed.objects.entities[0]!.properties.map(([k]) => k)).toEqual(["classname", "origin"]);
    expect(parseClipboard("hello there", "w")).toBeNull();
  });

  it("offsets pasted objects", () => {
    const parsed = parseClipboard('{\n"classname" "light"\n"origin" "0 0 0"\n}\n', "w")!;
    const moved = offsetObjects(parsed.objects, [8, 16, 32]);
    expect(getProperty(moved.entities[0]!, "origin")).toBe("8 16 32");
  });
});
