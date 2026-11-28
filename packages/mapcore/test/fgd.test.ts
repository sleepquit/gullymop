import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FgdSyntaxError,
  flattenEntityDef,
  indexEntities,
  isBrushEntity,
  isPointEntity,
  loadFgd,
  parseFgd,
} from "../src";

const sample = readFileSync(join(__dirname, "fixtures", "sample.fgd"), "utf8");

describe("parseFgd", () => {
  const fgd = parseFgd(sample);
  const byName = (n: string) => fgd.entities.find((e) => e.classname === n)!;

  it("reads all classes and map size", () => {
    expect(fgd.mapSize).toEqual([-4096, 4096]);
    expect(fgd.entities.map((e) => e.classname)).toEqual([
      "Targetname",
      "Targeted",
      "Lit",
      "lamp",
      "info_player_start",
      "func_door",
    ]);
  });

  it("classifies point, brush and base classes", () => {
    expect(isPointEntity(byName("lamp"))).toBe(true);
    expect(isBrushEntity(byName("func_door"))).toBe(true);
    expect(isPointEntity(byName("Targetname"))).toBe(false);
  });

  it("interprets base, size and color attributes", () => {
    const lamp = byName("lamp");
    expect(lamp.base).toEqual(["Targeted", "Lit"]);
    expect(lamp.size).toEqual({ min: [-16, -16, 0], max: [16, 16, 56] });
    expect(lamp.color).toEqual([1, 1, 0]);
    expect(byName("func_door").color).toEqual([0.5, 0.25, 1]);
    expect(lamp.attributes.find((a) => a.name === "studio")?.args).toBe('"models/lamp.mdl"');
    expect(lamp.description).toBe("A lamp");
  });

  it("parses property title, default and help", () => {
    const targeted = byName("Targeted");
    const target = targeted.properties.find((p) => p.name === "target")!;
    expect(target.type).toBe("target_destination");
    expect(target.title).toBe("Target");
    expect(target.defaultValue).toBeUndefined();
    expect(target.description).toBe("Entity to trigger");
    expect(targeted.properties.find((p) => p.name === "delay")!.defaultValue).toBe("0.5");
    expect(byName("Lit").properties.find((p) => p.name === "light")!.defaultValue).toBe("300");
  });

  it("parses choices and flags", () => {
    const lamp = byName("lamp");
    const style = lamp.properties.find((p) => p.name === "style")!;
    expect(style.type).toBe("choices");
    expect(style.defaultValue).toBe("0");
    expect(style.options!.map((o) => [o.value, o.label])).toEqual([
      ["0", "Normal"],
      ["1", "Flicker"],
      ["2", "Slow pulse"],
    ]);

    const flags = lamp.properties.find((p) => p.name === "spawnflags")!;
    expect(flags.options!.map((o) => [o.value, o.label, o.defaultOn])).toEqual([
      ["1", "Start off", false],
      ["2", "Fade in", true],
    ]);

    const sounds = byName("func_door").properties.find((p) => p.name === "sounds")!;
    expect(sounds.defaultValue).toBe("door1");
    expect(sounds.options!.map((o) => o.value)).toEqual(["door1", "door2"]);
  });

  it("handles readonly, string concatenation and ignores I/O declarations", () => {
    const lamp = byName("lamp");
    const notes = lamp.properties.find((p) => p.name === "notes")!;
    expect(notes.readonly).toBe(true);
    expect(notes.description).toBe("This is a long description split over lines.");
    expect(lamp.properties.map((p) => p.name)).toEqual(["delay", "style", "spawnflags", "notes"]);
  });

  it("skips @AutoVisGroup", () => {
    expect(fgd.entities).toHaveLength(6);
  });
});

describe("flattenEntityDef", () => {
  const index = indexEntities(parseFgd(sample).entities);

  it("merges base properties in order and lets the class override", () => {
    const lamp = flattenEntityDef(index, "lamp")!;
    expect(lamp.properties.map((p) => p.name)).toEqual([
      "targetname",
      "target",
      "delay",
      "light",
      "_color",
      "style",
      "spawnflags",
      "notes",
    ]);
    // overridden in place with the lamp's own definition
    expect(lamp.properties.find((p) => p.name === "delay")!.defaultValue).toBe("2");
  });

  it("inherits size and color from bases when not set", () => {
    const targeted = flattenEntityDef(index, "Targeted")!;
    expect(targeted.color).toEqual([0, 128 / 255, 204 / 255]);
    // lamp has its own size and color, so it keeps them
    expect(flattenEntityDef(index, "lamp")!.size).toEqual({
      min: [-16, -16, 0],
      max: [16, 16, 56],
    });
  });

  it("is case-insensitive and returns undefined for unknown classes", () => {
    expect(flattenEntityDef(index, "LAMP")?.classname).toBe("lamp");
    expect(flattenEntityDef(index, "nope")).toBeUndefined();
  });

  it("survives inheritance cycles", () => {
    const cyclic = parseFgd(`
      @BaseClass base(B) = A [ a(string) ]
      @BaseClass base(A) = B [ b(string) ]
      @PointClass base(A) = C [ ]
    `);
    const result = flattenEntityDef(indexEntities(cyclic.entities), "C")!;
    expect(result.properties.map((p) => p.name).sort()).toEqual(["a", "b"]);
  });
});

describe("loadFgd", () => {
  const files: Record<string, string> = {
    "defs/main.fgd": `@Include "base/common.fgd"\n@Include "../shared.fgd"\n@PointClass base(Common) = thing : "Main thing" [ a(string) ]`,
    "defs/base/common.fgd": `@BaseClass = Common [ common(string) ]\n@PointClass = thing : "Old thing" [ ]`,
    "shared.fgd": `@mapsize(-1000, 1000)\n@BaseClass = Shared [ s(integer) ]`,
  };
  const read = async (p: string) => {
    const text = files[p];
    if (text === undefined) throw new Error(`missing ${p}`);
    return text;
  };

  it("resolves relative includes and lets later definitions win", async () => {
    const fgd = await loadFgd("defs/main.fgd", read);
    expect(fgd.entities.map((e) => e.classname).sort()).toEqual(["Common", "Shared", "thing"]);
    expect(fgd.entities.find((e) => e.classname === "thing")!.description).toBe("Main thing");
    expect(fgd.mapSize).toEqual([-1000, 1000]);
  });

  it("does not loop on circular includes", async () => {
    const circular: Record<string, string> = {
      "a.fgd": `@Include "b.fgd"\n@BaseClass = A []`,
      "b.fgd": `@Include "a.fgd"\n@BaseClass = B []`,
    };
    const fgd = await loadFgd("a.fgd", async (p) => circular[p]!);
    expect(fgd.entities.map((e) => e.classname).sort()).toEqual(["A", "B"]);
  });
});

describe("errors", () => {
  it("reports unknown directives with a line number", () => {
    try {
      parseFgd("\n\n@Bogus = x []");
      throw new Error("should throw");
    } catch (e) {
      expect(e).toBeInstanceOf(FgdSyntaxError);
      expect((e as FgdSyntaxError).line).toBe(3);
    }
  });

  it("reports unterminated bodies and strings", () => {
    expect(() => parseFgd("@PointClass = a [ x(string)")).toThrow(FgdSyntaxError);
    expect(() => parseFgd('@PointClass = a : "oops [ ]')).toThrow(FgdSyntaxError);
  });
});

describe("empty choice values", () => {
  it("accepts a quoted empty value", () => {
    const fgd = parseFgd('@SolidClass = worldspawn [ mood(choices) : "Mood" = [ "" : "(the level\'s own)" "night" : "Night" ] ]');
    expect(fgd.entities[0]!.properties[0]!.options?.map((c) => c.value)).toEqual(["", "night"]);
  });
  it("reads a real game's FGD", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const fgd = parseFgd(readFileSync(join(__dirname, "fixtures/nxme.fgd"), "utf8"));
    expect(fgd.entities.find((e) => e.classname === "func_traffic")).toBeDefined();
  });
});
