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

import { parseMd2, parseMd3 } from "../src";

function tinyMd2(): ArrayBuffer {
  const numXyz = 3, numSt = 3, numTris = 1, frameSize = 40 + numXyz * 4;
  const ofsSkins = 68, ofsSt = ofsSkins + 64, ofsTris = ofsSt + numSt * 4, ofsFrames = ofsTris + numTris * 12, end = ofsFrames + frameSize;
  const buf = new ArrayBuffer(end);
  const v = new DataView(buf);
  v.setUint32(0, 0x32504449, true);
  v.setInt32(4, 8, true);
  [4, 4, frameSize, 1, numXyz, numSt, numTris, 0, 1, ofsSkins, ofsSt, ofsTris, ofsFrames, end, end].forEach((x, i) => v.setInt32(8 + i * 4, x, true));
  "models/items/skin.pcx".split("").forEach((c, i) => v.setUint8(ofsSkins + i, c.charCodeAt(0)));
  [[0, 0], [4, 0], [0, 4]].forEach(([s, t], i) => { v.setInt16(ofsSt + i * 4, s!, true); v.setInt16(ofsSt + i * 4 + 2, t!, true); });
  [0, 1, 2, 0, 1, 2].forEach((x, i) => v.setUint16(ofsTris + i * 2, x, true));
  [2, 2, 2, 1, 1, 1].forEach((x, i) => v.setFloat32(ofsFrames + i * 4, x, true));
  [[0, 0, 0], [5, 0, 0], [0, 5, 0]].forEach((p, i) => p.forEach((x, a) => v.setUint8(ofsFrames + 40 + i * 4 + a, x)));
  return buf;
}

function tinyMd3(): ArrayBuffer {
  const nv = 3, nt = 1;
  const surf = 108, tris = 108, shaders = tris + nt * 12, st = shaders + 68, xyz = st + nv * 8, sEnd = xyz + nv * 8;
  const buf = new ArrayBuffer(108 + sEnd);
  const v = new DataView(buf);
  v.setUint32(0, 0x33504449, true);
  v.setInt32(4, 15, true);
  v.setInt32(76, 1, true); // frames
  v.setInt32(84, 1, true); // surfaces
  v.setInt32(96, surf, true);
  v.setUint32(surf, 0x33504449, true);
  [1, 1, nv, nt, tris, shaders, st, xyz, sEnd].forEach((x, i) => v.setInt32(surf + 72 + i * 4, x, true));
  [0, 1, 2].forEach((x, i) => v.setInt32(surf + tris + i * 4, x, true));
  "models/thing/skin".split("").forEach((c, i) => v.setUint8(surf + shaders + i, c.charCodeAt(0)));
  [[0, 0], [1, 0], [0, 1]].forEach(([s, t], i) => { v.setFloat32(surf + st + i * 8, s!, true); v.setFloat32(surf + st + i * 8 + 4, t!, true); });
  [[0, 0, 0], [640, 0, 0], [0, 640, 0]].forEach((p, i) => p.forEach((x, a) => v.setInt16(surf + xyz + i * 8 + a * 2, x, true)));
  return buf;
}

describe("Quake 2 and 3 models", () => {
  it("reads an .md2", () => {
    const m = parseMd2(tinyMd2())!;
    expect(m.parts[0]!.skin).toBe("models/items/skin.pcx");
    expect(m.bounds).toEqual({ min: [1, 1, 1], max: [11, 11, 1] });
    expect([...m.parts[0]!.uvs]).toEqual([0, 0, 0, 1, 1, 0]);
  });
  it("reads an .md3", () => {
    const m = parseMd3(tinyMd3())!;
    expect(m.parts).toHaveLength(1);
    expect(m.parts[0]!.skin).toBe("models/thing/skin");
    expect(m.bounds.max).toEqual([10, 10, 0]);
  });
  it("rejects other files", () => {
    expect(parseMd2(tinyMd3())).toBeNull();
    expect(parseMd3(tinyMd2())).toBeNull();
  });
});

import { parseBsp } from "../src";

/** A one-face BSP29: a 32×32 quad at z = 0 with a 16×16 texture "box". */
function tinyBsp(): ArrayBuffer {
  const parts: Record<number, Uint8Array> = {};
  const mk = (n: number, f: (v: DataView) => void): Uint8Array => { const b = new Uint8Array(n); f(new DataView(b.buffer)); return b; };
  parts[2] = mk(4 + 4 + 40 + 16 * 16 + 64 + 16 + 4, (v) => {
    v.setInt32(0, 1, true); v.setInt32(4, 8, true);
    "box".split("").forEach((c, i) => v.setUint8(8 + i, c.charCodeAt(0)));
    v.setUint32(8 + 16, 16, true); v.setUint32(8 + 20, 16, true); v.setUint32(8 + 24, 40, true);
  });
  parts[3] = mk(4 * 12, (v) => [[0, 0, 0], [32, 0, 0], [32, 32, 0], [0, 32, 0]].forEach((p, i) => p.forEach((x, a) => v.setFloat32(i * 12 + a * 4, x, true))));
  parts[6] = mk(40, (v) => { v.setFloat32(0, 1, true); v.setFloat32(16 + 4, 1, true); v.setInt32(32, 0, true); });
  parts[7] = mk(20, (v) => { v.setInt32(4, 0, true); v.setInt16(8, 4, true); v.setInt16(10, 0, true); });
  parts[12] = mk(5 * 4, (v) => [[0, 0], [0, 1], [1, 2], [2, 3], [3, 0]].forEach(([a, b], i) => { v.setUint16(i * 4, a!, true); v.setUint16(i * 4 + 2, b!, true); }));
  parts[13] = mk(16, (v) => [1, 2, 3, 4].forEach((x, i) => v.setInt32(i * 4, x, true)));
  parts[14] = mk(64, (v) => { v.setInt32(56, 0, true); v.setInt32(60, 1, true); });
  let ofs = 4 + 15 * 8;
  const head = new DataView(new ArrayBuffer(ofs));
  head.setInt32(0, 29, true);
  const body: Uint8Array[] = [];
  for (let i = 0; i < 15; i++) {
    const p = parts[i] ?? new Uint8Array(0);
    head.setInt32(4 + i * 8, ofs, true);
    head.setInt32(8 + i * 8, p.length, true);
    body.push(p);
    ofs += p.length;
  }
  const out = new Uint8Array(ofs);
  out.set(new Uint8Array(head.buffer), 0);
  let at = 4 + 15 * 8;
  for (const p of body) { out.set(p, at); at += p.length; }
  return out.buffer;
}

describe("BSP models", () => {
  it("reads model 0's faces with texture coordinates", () => {
    const m = parseBsp(tinyBsp())!;
    expect(m.version).toBe(29);
    expect(m.parts.map((p) => p.skin)).toEqual(["box"]);
    expect(m.parts[0]!.positions.length).toBe(2 * 9);
    expect(m.bounds).toEqual({ min: [0, 0, 0], max: [32, 32, 0] });
    expect(Math.max(...m.parts[0]!.uvs)).toBe(2);
    expect(m.textures[0]).toMatchObject({ name: "box" });
  });
});

import { parseHlMdl } from "../src";

function tinyHl(): ArrayBuffer {
  const H = 244, bone = H, bp = bone + 112, model = bp + 76, mesh = model + 112, verts = mesh + 20, info = verts + 36, tris = info + 4, tex = tris + 2 + 24 + 2 + 2, pix = tex + 80, skins = pix + 4 + 768, end = skins + 2;
  const buf = new ArrayBuffer(end);
  const v = new DataView(buf);
  v.setUint32(0, 0x54534449, true);
  v.setInt32(4, 10, true);
  v.setInt32(140, 1, true); v.setInt32(144, bone, true);
  v.setInt32(180, 1, true); v.setInt32(184, tex, true); v.setInt32(188, pix, true);
  v.setInt32(192, 1, true); v.setInt32(196, 1, true); v.setInt32(200, skins, true);
  v.setInt32(204, 1, true); v.setInt32(208, bp, true);
  // Bone: no parent, placed at z = 10.
  v.setInt32(bone + 32, -1, true);
  v.setFloat32(bone + 64 + 8, 10, true);
  // Body part 0 → model.
  v.setInt32(bp + 64, 1, true); v.setInt32(bp + 72, model, true);
  v.setInt32(model + 72, 1, true); v.setInt32(model + 76, mesh, true); v.setInt32(model + 80, 3, true); v.setInt32(model + 84, info, true); v.setInt32(model + 88, verts, true);
  [[0, 0, 0], [16, 0, 0], [0, 16, 0]].forEach((p, i) => p.forEach((x, a) => v.setFloat32(verts + i * 12 + a * 4, x, true)));
  // Mesh: one strip of three.
  v.setInt32(mesh, 1, true); v.setInt32(mesh + 4, tris, true); v.setInt32(mesh + 8, 0, true);
  v.setInt16(tris, 3, true);
  [[0, 0, 0, 0], [1, 0, 2, 0], [2, 0, 0, 2]].forEach((r, i) => r.forEach((x, k) => v.setInt16(tris + 2 + i * 8 + k * 2, x, true)));
  v.setInt16(tris + 26, 0, true);
  "skin.bmp".split("").forEach((c, i) => v.setUint8(tex + i, c.charCodeAt(0)));
  v.setInt32(tex + 68, 2, true); v.setInt32(tex + 72, 2, true); v.setInt32(tex + 76, pix, true);
  v.setInt16(skins, 0, true);
  return buf;
}

describe("Half-Life models", () => {
  it("reads a model in its first pose", () => {
    const m = parseHlMdl(tinyHl())!;
    expect(m.parts.map((p) => p.skin)).toEqual(["skin.bmp"]);
    expect(m.bounds).toEqual({ min: [0, 0, 10], max: [16, 16, 10] });
    expect([...m.parts[0]!.uvs]).toEqual([0, 0, 1, 0, 0, 1]);
    expect(m.textures[0]).toMatchObject({ width: 2, height: 2 });
  });
});
