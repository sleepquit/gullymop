import { describe, expect, it } from "vitest";
import { outlineSegments, parsePointFile, parsePortalFile, polylineSegments } from "../src/leakfiles";

describe("leak files", () => {
  it("reads point files", () => {
    const pts = parsePointFile("0 0 0\n  64.5 -32 16\r\n\nnot a point\n1 2\n");
    expect(pts).toEqual([
      [0, 0, 0],
      [64.5, -32, 16],
    ]);
    expect(polylineSegments(pts)).toHaveLength(2);
  });

  it("reads portal files of the common variants", () => {
    const prt1 = "PRT1\n2\n1\n4 0 1 (0 0 0 ) (0 64 0 ) (0 64 64 ) (0 0 64 )\n";
    const prt2 = "PRT2\n3\n2\n1\n4 0 1 (0 0 0) (64 0 0) (64 0 64) (0 0 64)\n0 0 1\n";
    expect(parsePortalFile(prt1)).toEqual([
      [
        [0, 0, 0],
        [0, 64, 0],
        [0, 64, 64],
        [0, 0, 64],
      ],
    ]);
    expect(parsePortalFile(prt2)).toHaveLength(1);
    expect(outlineSegments(parsePortalFile(prt1))).toHaveLength(8);
  });
});
