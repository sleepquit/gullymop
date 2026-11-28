import { describe, expect, it } from "vitest";
import { capOutlines, identitySweep, isNoOp, stationMapper, sweepBrushPoints, sweepSource, type SweepParams } from "../src/sweep";

type V3 = [number, number, number];
// A 64×64 face on the plane x = 0 facing -x... and one on y = 0 for the arc.
const square: V3[] = [
  [0, 0, 0],
  [0, 64, 0],
  [0, 64, 64],
  [0, 0, 64],
];
const params = (p: Partial<SweepParams> = {}): SweepParams => ({ segments: 4, iterations: 1, path: "straight", snapToInteger: false, ...p });
const xs = (pts: V3[]) => [Math.min(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[0]))];

describe("sweep", () => {
  it("lofts a face along a straight line in equal segments", () => {
    const src = sweepSource([square], [[1, 0, 0]]);
    const tr = { ...identitySweep(), translation: [64, 0, 0] as V3 };
    const brushes = sweepBrushPoints(src, tr, params());
    expect(brushes).toHaveLength(4);
    expect(brushes.map(xs)).toEqual([
      [0, 16],
      [16, 32],
      [32, 48],
      [48, 64],
    ]);
    expect(isNoOp(tr)).toBe(false);
    expect(isNoOp(identitySweep())).toBe(true);
  });

  it("revolves around the pivot that carries the face onto the cap", () => {
    // Face centered at (96, 0, 32); a quarter turn about Z lands it at (0, 96, 32).
    const face: V3[] = [
      [64, 0, 0],
      [128, 0, 0],
      [128, 0, 64],
      [64, 0, 64],
    ];
    const src = sweepSource([face], [[0, -1, 0]]);
    const tr = { translation: [-96, 96, 0] as V3, angles: [90, 0, 0] as V3, scale: 1 };
    const station = stationMapper(src, tr, params({ path: "arc" }));
    const mid = station(src.center, 0.5);
    expect(mid[0]).toBeCloseTo(96 * Math.SQRT1_2, 6);
    expect(mid[1]).toBeCloseTo(96 * Math.SQRT1_2, 6);
    expect(mid[2]).toBeCloseTo(32, 6);
    const end = station([128, 0, 0], 1);
    expect(end.map((v) => Math.round(v))).toEqual([0, 128, 0]);
    // The straight path ends in the same place.
    const straightEnd = stationMapper(src, tr, params())([128, 0, 0], 1);
    expect(straightEnd.map((v) => Math.round(v))).toEqual([0, 128, 0]);
  });

  it("snaps stations to integers except the source face", () => {
    const src = sweepSource([square], [[1, 0, 0]]);
    const tr = { ...identitySweep(), translation: [10, 0, 0] as V3 };
    const [first] = sweepBrushPoints(src, tr, params({ segments: 3, snapToInteger: true }));
    expect(xs(first!)).toEqual([0, 3]);
  });

  it("repeats the run from the previous cap", () => {
    const src = sweepSource([square], [[1, 0, 0]]);
    const tr = { ...identitySweep(), translation: [32, 0, 0] as V3 };
    const brushes = sweepBrushPoints(src, tr, params({ segments: 2, iterations: 3 }));
    expect(brushes).toHaveLength(6);
    expect(xs(brushes[5]!)).toEqual([80, 96]);
    expect(xs(capOutlines(src, tr, params({ iterations: 3 }))[0]!)).toEqual([96, 96]);
  });
});
