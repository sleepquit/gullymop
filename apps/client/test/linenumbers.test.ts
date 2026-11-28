import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseMap } from "@gullymop/mapcore";
import { objectLines, parseLineNumbers, selectionAtLines } from "../src/linenumbers";

const fixtures = join(__dirname, "..", "..", "..", "packages", "mapcore", "test", "fixtures");
const doc = parseMap(readFileSync(join(fixtures, "valve-layers.map"), "utf8"));

describe("select by line number", () => {
  it("parses lists and ranges", () => {
    expect(parseLineNumbers("12, 40-42 7;3-2 x")).toEqual([12, 40, 41, 42, 7, 2, 3]);
  });

  it("finds entity and brush line ranges, ignoring braces in strings and comments", () => {
    const text = '// { not a brace\n{\n"message" "a { b } c"\n{\n( 0 0 0 ) ( 1 0 0 ) ( 0 1 0 ) x 0 0 0 1 1\n}\n}\n';
    expect(objectLines(text)).toEqual({ entities: [{ start: 2, end: 7 }], primitives: [[{ start: 4, end: 6 }]] });
  });

  it("selects what a click would: brushes of worldspawn, entities, closed groups", () => {
    const brush = doc.entities[0]!.primitives[0]!.id;
    const player = doc.entities[2]!.id;
    const group = doc.entities[3]!.id;
    expect(selectionAtLines(doc, [12])).toEqual({ entities: new Set(), brushes: new Set([brush]) });
    // Worldspawn's own lines and the layer entity select nothing.
    expect(selectionAtLines(doc, [6, 22])).toEqual({ entities: new Set(), brushes: new Set() });
    expect(selectionAtLines(doc, [29, 42])).toEqual({ entities: new Set([player, group]), brushes: new Set() });
  });
});
