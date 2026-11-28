import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GameConfigError, parseGameConfig, stripJsonExtras, supportedMapFormats } from "../src";

const sample = readFileSync(join(__dirname, "fixtures", "GameConfig.cfg"), "utf8");

describe("parseGameConfig", () => {
  const cfg = parseGameConfig(sample);

  it("reads basics, tolerating comments and trailing commas", () => {
    expect(cfg.version).toBe(9);
    expect(cfg.name).toBe("Sample Game");
    expect(cfg.icon).toBe("Icon.png");
  });

  it("reads file formats and picks the supported ones", () => {
    expect(cfg.fileFormats).toEqual([
      { format: "Valve", initialMap: "initial_valve.map" },
      { format: "Standard" },
      { format: "Quake3 (Legacy)" },
    ]);
    expect(supportedMapFormats(cfg)).toEqual(["valve", "standard"]);
  });

  it("reads the filesystem and materials sections", () => {
    expect(cfg.fileSystem).toEqual({
      searchPath: "id1",
      packageFormat: { extensions: [".pak"], format: "idpak" },
    });
    expect(cfg.materials).toEqual({
      root: "textures",
      extensions: [".png", ".tga"],
      palette: "gfx/palette.lmp",
      attribute: "wad",
      excludes: ["*_glow"],
    });
  });

  it("reads entity definitions without mistaking URLs for comments", () => {
    expect(cfg.entities.definitions).toEqual(["sample.fgd", "http://not-a-comment.example/x.fgd"]);
    expect(cfg.entities.modelFormats).toEqual(["mdl", "bsp"]);
    expect(cfg.entities.defaultColor).toBe("0.6 0.6 0.6 1.0");
  });

  it("reads face flags, soft bounds and keeps tags and raw data", () => {
    expect(cfg.faceAttributes.surfaceFlags).toEqual([
      { name: "light", description: "Emit light from the surface" },
      { name: "slick" },
    ]);
    expect(cfg.faceAttributes.contentFlags).toHaveLength(1);
    expect(cfg.softMapBounds).toEqual({ min: [-8192, -8192, -8192], max: [8192, 8192, 8192] });
    expect(JSON.stringify(cfg.tags)).toContain("trigger*");
    expect(cfg.raw["compilationTools"]).toBeDefined();
  });

  it("understands the older 'textures' layout", () => {
    const old = parseGameConfig(`{
      "version": 3, "name": "Old",
      "textures": {
        "package": { "type": "directory", "root": "textures" },
        "format": { "extension": "D", "format": "idmip" },
        "palette": "gfx/palette.lmp",
        "attribute": "wad"
      }
    }`);
    expect(old.materials.root).toBe("textures");
    expect(old.materials.extensions).toEqual(["D"]);
    expect(old.materials.attribute).toBe("wad");
  });

  it("falls back to defaults for a minimal config", () => {
    const min = parseGameConfig("{}");
    expect(min.name).toBe("Unnamed game");
    expect(min.fileFormats).toEqual([]);
    expect(supportedMapFormats(min)).toEqual([]);
  });
});

describe("stripJsonExtras", () => {
  it("leaves strings alone", () => {
    const text = '{"a": "// not a comment", "b": "/* nor this */", "c": "x,]"}';
    expect(JSON.parse(stripJsonExtras(text))).toEqual({
      a: "// not a comment",
      b: "/* nor this */",
      c: "x,]",
    });
  });

  it("handles escaped quotes inside strings", () => {
    const text = '{"a": "say \\"hi\\" // still string", // real comment\n "b": 1,}';
    expect(JSON.parse(stripJsonExtras(text))).toEqual({ a: 'say "hi" // still string', b: 1 });
  });
});

describe("errors", () => {
  it("rejects invalid JSON with a helpful message", () => {
    expect(() => parseGameConfig("{ name: nope }")).toThrow(GameConfigError);
  });

  it("rejects a non-object top level", () => {
    expect(() => parseGameConfig("[1, 2]")).toThrow(/object/);
  });
});
