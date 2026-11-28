import { describe, expect, it } from "vitest";
import { entityAngles, flattenEntityDef, indexEntities, modelAttribute, parseFgd, parseMdl, resolveModel } from "../src";

const props = (o: Record<string, string>) => (k: string) => o[k];

describe("resolveModel", () => {
  it("reads the plain and object forms", () => {
    expect(resolveModel('"progs/armor.mdl"', props({}))).toEqual({ path: "progs/armor.mdl", skin: 0, frame: 0 });
    expect(resolveModel('{ "path": ":progs/armor.mdl", "skin": 2, "frame": 1 }', props({}))).toEqual({ path: "progs/armor.mdl", skin: 2, frame: 1 });
  });
  it("uses property values in place of literals", () => {
    expect(resolveModel('{ "path": model, "skin": skin }', props({ model: "progs/x.mdl", skin: "3" }))).toEqual({ path: "progs/x.mdl", skin: 3, frame: 0 });
    expect(resolveModel("", props({ model: "models/tree.mdl" }))?.path).toBe("models/tree.mdl");
  });
  it("picks the first entry of a conditional whose condition holds", () => {
    const args = '{{ spawnflags == "1" -> "progs/a.mdl", spawnflags == 2 -> { "path": "progs/b.mdl" }, "progs/c.mdl" }}';
    expect(resolveModel(args, props({ spawnflags: "1" }))?.path).toBe("progs/a.mdl");
    expect(resolveModel(args, props({ spawnflags: "2" }))?.path).toBe("progs/b.mdl");
    expect(resolveModel(args, props({}))?.path).toBe("progs/c.mdl");
  });
  it("inherits the model attribute from base classes", () => {
    const fgd = parseFgd('@BaseClass model("progs/g_shot.mdl") = Weapon [] @PointClass base(Weapon) = weapon_supershotgun : "SSG" []');
    const def = flattenEntityDef(indexEntities(fgd.entities), "weapon_supershotgun")!;
    expect(resolveModel(modelAttribute(def), props({}))?.path).toBe("progs/g_shot.mdl");
  });
});

describe("entityAngles", () => {
  it("reads angle, angles and the up/down shortcuts", () => {
    expect(entityAngles(props({ angle: "90" }))).toEqual([0, 90, 0]);
    expect(entityAngles(props({ angle: "-1" }))).toEqual([-90, 0, 0]);
    expect(entityAngles(props({ angles: "10 20 30" }))).toEqual([10, 20, 30]);
    expect(entityAngles(props({}))).toEqual([0, 0, 0]);
  });
});

/** A tiny one-triangle model with a 2×2 skin. */
function tinyMdl(): ArrayBuffer {
  const sw = 2, sh = 2, nv = 3, nt = 1;
  const size = 84 + (4 + sw * sh) + nv * 12 + nt * 16 + (4 + 24 + nv * 4);
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  v.setUint32(0, 0x4f504449, true);
  v.setInt32(4, 6, true);
  [1, 1, 1, 0, 0, 0].forEach((x, i) => v.setFloat32(8 + i * 4, x, true));
  [1, sw, sh, nv, nt, 1].forEach((x, i) => v.setInt32(48 + i * 4, x, true));
  let o = 84;
  v.setInt32(o, 0, true); o += 4;
  [1, 2, 3, 4].forEach((x, i) => v.setUint8(o + i, x)); o += 4;
  [[0, 0, 0], [0, 1, 0], [0, 0, 1]].forEach(([seam, s, t], i) => { v.setInt32(o + i * 12, seam!, true); v.setInt32(o + i * 12 + 4, s!, true); v.setInt32(o + i * 12 + 8, t!, true); });
  o += nv * 12;
  [1, 0, 1, 2].forEach((x, i) => v.setInt32(o + i * 4, x, true)); o += 16;
  v.setInt32(o, 0, true); o += 4 + 24;
  [[0, 0, 0], [10, 0, 0], [0, 10, 0]].forEach((p, i) => p.forEach((x, a) => v.setUint8(o + i * 4 + a, x)));
  return buf;
}

describe("parseMdl", () => {
  it("reads geometry, texture coordinates and the skin", () => {
    const m = parseMdl(tinyMdl())!;
    expect(m).not.toBeNull();
    expect(m.positions.length).toBe(9);
    expect(m.skin).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(m.bounds).toEqual({ min: [0, 0, 0], max: [10, 10, 0] });
    // Winding flipped: vertex 0, then 2, then 1.
    expect([...m.positions]).toEqual([0, 0, 0, 0, 10, 0, 10, 0, 0]);
  });
  it("rejects other files", () => {
    expect(parseMdl(new ArrayBuffer(200))).toBeNull();
    expect(parseMdl(tinyMdl().slice(0, 120))).toBeNull();
  });
});
