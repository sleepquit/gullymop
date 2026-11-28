import { describe, expect, it } from "vitest";
import { decodeMiptex, parsePak, parseWad } from "../src/packages";

const name16 = (s: string, n = 16): number[] => [...s].map((c) => c.charCodeAt(0)).concat(new Array(n - s.length).fill(0));

/** A 2×2 mip texture: header, 4 mip levels (4 + 1 + 1 + 1 bytes), then for WAD3 a palette. */
function miptex(name: string, wad3: boolean): Uint8Array {
  const header = new Uint8Array(40);
  header.set(name16(name), 0);
  const dv = new DataView(header.buffer);
  dv.setUint32(16, 2, true);
  dv.setUint32(20, 2, true);
  dv.setUint32(24, 40, true);
  dv.setUint32(28, 44, true);
  dv.setUint32(32, 45, true);
  dv.setUint32(36, 46, true);
  const mips = [0, 1, 2, 255, 0, 0, 0];
  const pal = new Uint8Array(768);
  pal.set([10, 20, 30], 0);
  pal.set([40, 50, 60], 3);
  pal.set([0, 0, 255], 6);
  const parts = [...header, ...mips, ...(wad3 ? [0, 1, ...pal] : [])];
  return new Uint8Array(parts);
}

function wad(magic: "WAD2" | "WAD3", entries: Array<[string, Uint8Array]>): ArrayBuffer {
  const bodies: number[] = [];
  const dir: number[] = [];
  let offset = 12;
  for (const [n, data] of entries) {
    const rec = new Uint8Array(32);
    const dv = new DataView(rec.buffer);
    dv.setInt32(0, offset, true);
    dv.setInt32(4, data.length, true);
    dv.setInt32(8, data.length, true);
    rec[12] = 0x44;
    rec.set(name16(n), 16);
    dir.push(...rec);
    bodies.push(...data);
    offset += data.length;
  }
  const head = new Uint8Array(12);
  head.set([...magic].map((c) => c.charCodeAt(0)), 0);
  new DataView(head.buffer).setInt32(4, entries.length, true);
  new DataView(head.buffer).setInt32(8, offset, true);
  return new Uint8Array([...head, ...bodies, ...dir]).buffer;
}

describe("Quake packages", () => {
  it("reads a PAK directory", () => {
    const body = new TextEncoder().encode("hello");
    const dirAt = 12 + body.length;
    const buf = new Uint8Array(dirAt + 64);
    buf.set([..."PACK"].map((c) => c.charCodeAt(0)), 0);
    const dv = new DataView(buf.buffer);
    dv.setInt32(4, dirAt, true);
    dv.setInt32(8, 64, true);
    buf.set(body, 12);
    buf.set(name16("gfx/palette.lmp", 56), dirAt);
    dv.setInt32(dirAt + 56, 12, true);
    dv.setInt32(dirAt + 60, body.length, true);
    expect(parsePak(buf.buffer)).toEqual([{ name: "gfx/palette.lmp", offset: 12, length: 5 }]);
    expect(parsePak(new ArrayBuffer(20))).toBeNull();
  });

  it("decodes Quake textures with a palette and Half-Life ones with their own", () => {
    const q = wad("WAD2", [["{fence", miptex("{fence", false)]]);
    const [tex] = parseWad(q)!;
    expect(tex).toMatchObject({ name: "{fence", version: 2 });
    expect(decodeMiptex(q, tex!, null)).toBeNull(); // no palette
    const pal = new Uint8Array(768);
    pal.set([1, 2, 3], 3);
    const img = decodeMiptex(q, tex!, pal)!;
    expect([img.width, img.height]).toEqual([2, 2]);
    expect([...img.pixels.slice(4, 8)]).toEqual([1, 2, 3, 255]);
    expect(img.pixels[15]).toBe(0); // index 255 in a "{" texture is see-through

    const h = wad("WAD3", [["brick", miptex("brick", true)]]);
    const [ht] = parseWad(h)!;
    const himg = decodeMiptex(h, ht!, null)!;
    expect([...himg.pixels.slice(0, 4)]).toEqual([10, 20, 30, 255]);
    expect([...himg.pixels.slice(4, 8)]).toEqual([40, 50, 60, 255]);
  });
});
