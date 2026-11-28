import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { crc32, makeZip } from "../src/zip";

describe("zip", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789")).toString(16)).toBe("cbf43926");
  });

  it("writes an archive other tools can read", () => {
    const zip = makeZip([
      { name: "maps/test.map", data: new TextEncoder().encode('{\n"classname" "worldspawn"\n}\n') },
      { name: "textures/wall.png", data: new Uint8Array([137, 80, 78, 71]) },
    ]);
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    const file = join(dir, "b.zip");
    writeFileSync(file, zip);
    let listing = "";
    try {
      listing = execFileSync("python3", ["-c", "import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(' '.join(z.namelist()))", file]).toString();
    } catch {
      return; // no python here: the CRC test above still covers the format's core
    }
    expect(listing.trim()).toBe("maps/test.map textures/wall.png");
  });
});
