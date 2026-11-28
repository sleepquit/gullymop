import { describe, expect, it } from "vitest";
import { imageSize, stripMetadata } from "../src/blobs";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]);
}

describe("metadata stripping", () => {
  it("drops PNG text chunks and keeps the image", () => {
    // Put a tEXt chunk (with a "location") right after IHDR.
    const ihdrEnd = 8 + 12 + 13;
    const withText = Buffer.concat([PNG.subarray(0, ihdrEnd), chunk("tEXt", Buffer.from("GPS\0 52.1,4.3")), PNG.subarray(ihdrEnd)]);
    const out = stripMetadata(withText, "png");
    expect(out.equals(PNG)).toBe(true);
    expect(imageSize(out, "png")).toEqual({ width: 1, height: 1 });
  });

  it("drops JPEG EXIF and comments up to the image data", () => {
    const seg = (marker: number, body: string) => {
      const b = Buffer.from(body);
      const h = Buffer.from([0xff, marker, 0, 0]);
      h.writeUInt16BE(b.length + 2, 2);
      return Buffer.concat([h, b]);
    };
    const sof = Buffer.from([0xff, 0xc0, 0, 11, 8, 0, 2, 0, 3, 1, 1, 0x11, 0]);
    const scan = Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe0, "JFIF\0"), seg(0xe1, "Exif\0\0GPS here"), seg(0xfe, "a comment"), sof, scan]);
    const out = stripMetadata(jpg, "jpg");
    expect(out.includes(Buffer.from("GPS here"))).toBe(false);
    expect(out.includes(Buffer.from("a comment"))).toBe(false);
    expect(out.includes(Buffer.from("JFIF"))).toBe(true);
    expect(imageSize(out, "jpg")).toEqual({ width: 3, height: 2 });
  });
});
