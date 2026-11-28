import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  MapSyntaxError,
  classname,
  docsEqual,
  getProperty,
  parseMap,
  serializeMap,
  setProperty,
  worldspawn,
} from "../src";

const fixtureDir = join(__dirname, "fixtures");
const fixtures = readdirSync(fixtureDir).filter((f) => f.endsWith(".map"));

let counter = 0;
const seqId = () => `id${counter++}`;

describe("round-trip of TrenchBroom-style files", () => {
  it("has fixtures", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  for (const name of fixtures) {
    it(`${name} is byte-identical after parse + serialize`, () => {
      const text = readFileSync(join(fixtureDir, name), "utf8");
      expect(serializeMap(parseMap(text))).toBe(text);
    });
  }
});

describe("Valve format", () => {
  const doc = parseMap(readFileSync(join(fixtureDir, "valve-layers.map"), "utf8"));

  it("detects the format and header", () => {
    expect(doc.format).toBe("valve");
    expect(doc.game).toBe("Generic");
    expect(doc.formatHeader).toBe("Valve");
  });

  it("parses entities, brushes and texture axes", () => {
    expect(doc.entities).toHaveLength(4);
    expect(classname(worldspawn(doc)!)).toBe("worldspawn");
    const brush = worldspawn(doc)!.primitives[0]!;
    expect(brush.kind).toBe("brush");
    if (brush.kind !== "brush") return;
    expect(brush.faces).toHaveLength(6);
    const first = brush.faces[0]!;
    expect(first.points[1]).toEqual([-64, -63, -16]);
    expect(first.uv).toEqual({
      type: "valve",
      uAxis: { x: 0, y: -1, z: 0, offset: 0 },
      vAxis: { x: 0, y: 0, z: -1, offset: 0 },
    });
  });

  it("keeps TrenchBroom layer and group properties untouched", () => {
    const layer = doc.entities[1]!;
    expect(getProperty(layer, "_tb_type")).toBe("_tb_layer");
    expect(getProperty(layer, "_tb_name")).toBe("Details");
    expect(getProperty(doc.entities[2]!, "_tb_layer")).toBe("1");
  });

  it("preserves non-integer numbers and rotation", () => {
    const group = doc.entities[3]!;
    const sign = group.primitives[0]!;
    if (sign.kind !== "brush") throw new Error("expected brush");
    expect(sign.faces[0]!.rotation).toBe(15);
    expect(sign.faces[0]!.scaleX).toBe(0.5);
  });
});

describe("Standard format", () => {
  const doc = parseMap(readFileSync(join(fixtureDir, "standard-basic.map"), "utf8"));

  it("detects the format", () => {
    expect(doc.format).toBe("standard");
  });

  it("keeps literal backslash sequences and escaped quotes in values", () => {
    expect(getProperty(worldspawn(doc)!, "message")).toBe("Hello\\nWorld");
    expect(getProperty(doc.entities[1]!, "_note")).toBe('say "hi"');
  });
});

describe("opaque primitives", () => {
  const doc = parseMap(readFileSync(join(fixtureDir, "standard-patch.map"), "utf8"));

  it("keeps patches as raw text and still parses neighbouring brushes", () => {
    const prims = worldspawn(doc)!.primitives;
    expect(prims.map((p) => p.kind)).toEqual(["opaque", "brush"]);
    const patch = prims[0]!;
    if (patch.kind !== "opaque") throw new Error("expected opaque");
    expect(patch.raw.startsWith("{\npatchDef2")).toBe(true);
    expect(patch.raw.endsWith("}")).toBe(true);
  });
});

describe("tolerance of non-canonical input", () => {
  const messy = `
    // a stray comment
    {
      "classname"   "worldspawn"   // trailing comment
      {
        (-64 -64 -16) (-64 -63 -16) (-64 -64 -15) "my tex" 0.0 0.0 0 1.0 1.0
        (-64 -64 -16) (-64 -64 -15) (-63 -64 -16) wall 0 0 0 1 1
        (-64 -64 -16) (-63 -64 -16) (-64 -63 -16) wall 0 0 0 1 1
        (64 64 16) (64 65 16) (65 64 16) wall 0 0 0 1 1
        (64 64 16) (65 64 16) (64 64 17) wall 0 0 0 1 1
        (64 64 16) (64 64 17) (64 65 16) wall 0 0 0 1 1
      }
    }`;

  it("parses odd spacing, comments and quoted texture names", () => {
    const doc = parseMap(messy);
    const brush = worldspawn(doc)!.primitives[0]!;
    if (brush.kind !== "brush") throw new Error("expected brush");
    expect(brush.faces[0]!.texture).toBe("my tex");
    expect(brush.faces[0]!.points[0]).toEqual([-64, -64, -16]);
  });

  it("re-serializes to a canonical form that parses back to the same document", () => {
    const doc = parseMap(messy);
    const text = serializeMap(doc);
    expect(text).toContain('"my tex"');
    expect(docsEqual(doc, parseMap(text))).toBe(true);
    // And canonical output is stable.
    expect(serializeMap(parseMap(text))).toBe(text);
  });
});

describe("Quake 2 style surface attributes", () => {
  const text = `{
"classname" "worldspawn"
{
( 0 0 0 ) ( 0 1 0 ) ( 0 0 1 ) wall 0 0 0 1 1 1 2 3
( 0 0 0 ) ( 0 0 1 ) ( 1 0 0 ) wall 0 0 0 1 1
( 0 0 0 ) ( 1 0 0 ) ( 0 1 0 ) wall 0 0 0 1 1 0 0 0
}
}`;

  it("parses and writes trailing contents, flags and value", () => {
    const doc = parseMap(text);
    const brush = worldspawn(doc)!.primitives[0]!;
    if (brush.kind !== "brush") throw new Error("expected brush");
    expect(brush.faces[0]!.surface).toEqual({ contents: 1, flags: 2, value: 3 });
    expect(brush.faces[1]!.surface).toBeUndefined();
    expect(serializeMap(doc)).toContain("wall 0 0 0 1 1 1 2 3");
  });
});

describe("ids", () => {
  it("assigns unique ids to every node and never serializes them", () => {
    counter = 0;
    const text = readFileSync(join(fixtureDir, "valve-layers.map"), "utf8");
    const doc = parseMap(text, { idFactory: seqId });
    const ids = new Set<string>();
    for (const e of doc.entities) {
      ids.add(e.id);
      for (const p of e.primitives) {
        ids.add(p.id);
        if (p.kind === "brush") for (const f of p.faces) ids.add(f.id);
      }
    }
    // 4 entities + 2 brushes + 12 faces
    expect(ids.size).toBe(18);
    expect(serializeMap(doc)).not.toMatch(/id\d+/);
  });
});

describe("editing", () => {
  it("setProperty keeps order and updates in place", () => {
    const doc = parseMap(readFileSync(join(fixtureDir, "standard-basic.map"), "utf8"));
    const light = doc.entities[1]!;
    setProperty(light, "light", "500");
    setProperty(light, "style", "2");
    expect(light.properties.map(([k]) => k)).toEqual([
      "classname",
      "origin",
      "light",
      "_note",
      "style",
    ]);
    expect(getProperty(light, "light")).toBe("500");
  });
});

describe("errors", () => {
  it("reports unterminated entities", () => {
    expect(() => parseMap('{\n"classname" "worldspawn"\n')).toThrow(MapSyntaxError);
  });

  it("reports bad numbers with a line number", () => {
    const bad = `{
"classname" "worldspawn"
{
( 0 0 x ) ( 0 1 0 ) ( 0 0 1 ) wall 0 0 0 1 1
}
}`;
    try {
      parseMap(bad);
      throw new Error("should have thrown");
    } catch (e) {
      expect(e).toBeInstanceOf(MapSyntaxError);
      expect((e as MapSyntaxError).line).toBe(4);
    }
  });

  it("rejects maps that mix Standard and Valve texture mappings", () => {
    const mixed = `{
"classname" "worldspawn"
{
( 0 0 0 ) ( 0 1 0 ) ( 0 0 1 ) a 0 0 0 1 1
( 0 0 0 ) ( 0 0 1 ) ( 1 0 0 ) a [ 1 0 0 0 ] [ 0 0 -1 0 ] 0 1 1
}
}`;
    expect(() => parseMap(mixed)).toThrow(/mixes/);
  });

  it("reports an unterminated string", () => {
    expect(() => parseMap('{ "classname "worldspawn" }')).toThrow(MapSyntaxError);
  });
});
