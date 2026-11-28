import { describe, expect, it } from "vitest";
import { decodeWal, pcxPalette } from "../src/packages";
import { readZipDirectory, readZipEntry, makeZip } from "../src/zip";

describe("Quake 2 textures", () => {
  it("decodes a .wal with a palette", () => {
    const buf = new ArrayBuffer(100 + 4);
    const v = new DataView(buf);
    v.setUint32(32, 2, true);
    v.setUint32(36, 2, true);
    v.setUint32(40, 100, true);
    new Uint8Array(buf, 100).set([0, 1, 2, 255]);
    const pal = new Uint8Array(768);
    pal.set([10, 20, 30, 40, 50, 60, 70, 80, 90]);
    const img = decodeWal(buf, pal)!;
    expect(img.width).toBe(2);
    expect([...img.pixels.slice(0, 8)]).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);
    expect(img.pixels[15]).toBe(0);
  });
  it("reads the palette from a PCX", () => {
    const b = new Uint8Array(128 + 10 + 769);
    b[0] = 0x0a;
    b[3] = 8;
    b[b.length - 769] = 0x0c;
    b[b.length - 768] = 7;
    expect(pcxPalette(b.buffer)?.[0]).toBe(7);
    expect(pcxPalette(new ArrayBuffer(10))).toBeNull();
  });
});

describe("zip reading", () => {
  it("reads back stored entries", async () => {
    const zip = makeZip([
      { name: "textures/a.txt", data: new TextEncoder().encode("hello") },
      { name: "maps/b.map", data: new TextEncoder().encode("{}") },
    ]);
    const blob = new Blob([zip as Uint8Array<ArrayBuffer>]);
    const dir = (await readZipDirectory(blob))!;
    expect(dir.map((d) => d.name)).toEqual(["textures/a.txt", "maps/b.map"]);
    expect(await (await readZipEntry(blob, dir[0]!)).text()).toBe("hello");
  });
  it("inflates deflated entries", async () => {
    // "hi hi hi" deflated (raw), as a one-entry zip built by hand.
    const raw = new Uint8Array(await new Response(new Blob([new TextEncoder().encode("hi hi hi")]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
    const name = new TextEncoder().encode("x.txt");
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(18, raw.length, true);
    lv.setUint32(22, 8, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(20, raw.length, true);
    cv.setUint32(24, 8, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, 0, true);
    cd.set(name, 46);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, 1, true);
    ev.setUint16(10, 1, true);
    ev.setUint32(12, cd.length, true);
    ev.setUint32(16, local.length + raw.length, true);
    const blob = new Blob([local, raw, cd, end]);
    const dir = (await readZipDirectory(blob))!;
    expect(dir[0]).toMatchObject({ name: "x.txt", method: 8, size: 8 });
    expect(await (await readZipEntry(blob, dir[0]!)).text()).toBe("hi hi hi");
  });
});

describe("GameConfig materials", () => {
  it("narrows textures by extension, root and excludes", async () => {
    const { TextureLibrary } = await import("../src/textures");
    const lib = new TextureLibrary();
    lib.setMaterialConfig({ root: "textures", extensions: [".wal"], excludes: ["*_norm", "skies/*"] });
    const f = (path: string) => ({ path, file: new File([new Uint8Array(1)], path.split("/").pop()!) });
    lib.setFiles([f("baseq2/textures/e1u1/floor.wal"), f("baseq2/textures/e1u1/floor_norm.wal"), f("baseq2/textures/skies/sky1.wal"), f("baseq2/textures/e1u1/extra.png")]);
    expect(lib.localNames()).toEqual(["e1u1/floor"]);
    lib.setMaterialConfig(undefined);
    lib.setFiles([f("game/stuff/textures/wall.png")]);
    expect(lib.localNames()).toEqual(["wall"]);
  });
});

describe("Quake 3 shaders", () => {
  it("finds the image to show for each shader", async () => {
    const { parseShaders } = await import("../src/packages");
    const text = `
// a comment
textures/base_wall/glow { qer_editorimage textures/base_wall/glow_ed.tga
  surfaceparm nomarks
  { map $lightmap rgbGen identity }
  { map textures/base_wall/glow.tga blendFunc GL_DST_COLOR GL_ZERO }
}
textures/sfx/fire {
  { animMap 10 textures/sfx/fire1.tga textures/sfx/fire2.tga }
}
models/thing { { map $whiteimage } }`;
    const m = parseShaders(text);
    expect(m.get("base_wall/glow")).toBe("textures/base_wall/glow_ed.tga");
    expect(m.get("sfx/fire")).toBe("textures/sfx/fire1.tga");
    expect(m.has("models/thing")).toBe(false);
  });
});

describe("PCX", () => {
  it("decodes run-length 8-bit images", async () => {
    const { decodePcx } = await import("../src/packages");
    const head = new Uint8Array(128);
    head[0] = 0x0a; head[1] = 5; head[2] = 1; head[3] = 8;
    new DataView(head.buffer).setUint16(8, 2, true); // xmax = 2 → width 3
    new DataView(head.buffer).setUint16(10, 0, true); // ymax = 0 → height 1
    head[65] = 1;
    new DataView(head.buffer).setUint16(66, 4, true); // bytes per line (even)
    const data = new Uint8Array([0xc3, 1, 2]); // three 1s, then a 2 (padding)
    const pal = new Uint8Array(769);
    pal[0] = 0x0c;
    pal.set([10, 20, 30], 1 + 3);
    const buf = new Uint8Array([...head, ...data, ...pal]).buffer;
    const img = decodePcx(buf)!;
    expect(img.width).toBe(3);
    expect([...img.pixels.slice(0, 4)]).toEqual([10, 20, 30, 255]);
  });
});

describe("WAD lists", () => {
  it("prefers the WADs the map lists", async () => {
    const { TextureLibrary } = await import("../src/textures");
    // Two WAD2 files, each with an 8×8 texture "wall" of a different color index.
    const wad = (index: number): File => {
      const w = 8, h = 8;
      const mip = new Uint8Array(40 + w * h + (w * h) / 4 + (w * h) / 16 + (w * h) / 64);
      const mv = new DataView(mip.buffer);
      "wall".split("").forEach((c, i) => (mip[i] = c.charCodeAt(0)));
      mv.setUint32(16, w, true);
      mv.setUint32(20, h, true);
      mv.setUint32(24, 40, true);
      mip.fill(index, 40, 40 + w * h);
      const head = new Uint8Array(12);
      const hv = new DataView(head.buffer);
      "WAD2".split("").forEach((c, i) => (head[i] = c.charCodeAt(0)));
      hv.setInt32(4, 1, true);
      hv.setInt32(8, 12 + mip.length, true);
      const dir = new Uint8Array(32);
      const dv = new DataView(dir.buffer);
      dv.setInt32(0, 12, true);
      dv.setInt32(4, mip.length, true);
      dv.setInt32(8, mip.length, true);
      dir[12] = 0x44;
      "wall".split("").forEach((c, i) => (dir[16 + i] = c.charCodeAt(0)));
      return new File([head, mip, dir], "x.wad");
    };
    const lib = new TextureLibrary();
    lib.setFiles([]);
    const r = await lib.indexWads([
      { path: "id1/a.wad", file: wad(1) },
      { path: "id1/b.wad", file: wad(2) },
    ]);
    expect(r.wads).toBe(2);
    // The first pixel's palette index says which WAD it came from.
    const pick = (): number => new Uint8Array((lib as any).wadHit("wall").buf as ArrayBuffer)[12 + 40]!;
    const first = pick();
    expect(first).toBe(1);
    expect(lib.setWadList(["/quake/id1/B.wad"])).toBe(true);
    expect(pick()).not.toBe(first);
    expect(lib.setWadList(["b.wad"])).toBe(false);
    lib.setWadList(null);
    expect(pick()).toBe(first);
  });
});
