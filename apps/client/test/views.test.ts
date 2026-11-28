import { describe, expect, it } from "vitest";
import {
  CYCLES,
  GRID_SIZES,
  boxFromDrag,
  fit2D,
  nextGrid,
  pan2D,
  paneLayout,
  projectedArea,
  restrictToDominantAxis,
  screenToWorld2D,
  worldToScreen2D,
  zoomAt,
} from "../src/views";

describe("2D view math", () => {
  it("maps screen to world per TrenchBroom's view axes", () => {
    // Top view: right is +X, up is +Y; depth comes from the center.
    expect(screenToWorld2D("xy", [100, 200, 30], 2, 60, 40, 100, 100)).toEqual([105, 205, 30]);
    // Front view: right is +X, up is +Z.
    expect(screenToWorld2D("xz", [0, 7, 0], 1, 50, 0, 100, 100)).toEqual([0, 7, 50]);
    // Side view: right is +Y, up is +Z.
    expect(screenToWorld2D("yz", [9, 0, 0], 1, 100, 50, 100, 100)).toEqual([9, 50, 0]);
  });

  it("round-trips world and screen", () => {
    const p = screenToWorld2D("xz", [10, 20, 30], 0.5, 13, 77, 300, 200);
    const [x, y] = worldToScreen2D("xz", [10, 20, 30], 0.5, p, 300, 200);
    expect(x).toBeCloseTo(13);
    expect(y).toBeCloseTo(77);
  });

  it("zooms around the cursor", () => {
    const before = screenToWorld2D("xy", [0, 0, 0], 1, 80, 20, 200, 100);
    const z = zoomAt("xy", [0, 0, 0], 1, 80, 20, 200, 100, 2);
    expect(z.zoom).toBe(2);
    const after = screenToWorld2D("xy", z.center, z.zoom, 80, 20, 200, 100);
    expect(after[0]).toBeCloseTo(before[0]);
    expect(after[1]).toBeCloseTo(before[1]);
  });

  it("pans the shared center along the dragged view's axes only", () => {
    expect(pan2D("xz", [0, 5, 0], 2, 10, 10)).toEqual([-5, 5, 5]);
  });

  it("fits bounds into a pane", () => {
    const f = fit2D("xy", { min: [0, 0, 0], max: [1000, 500, 64] }, 500, 500, 1);
    expect(f.center).toEqual([500, 250, 32]);
    expect(f.zoom).toBeCloseTo(0.5);
  });

  it("measures area as seen in a view", () => {
    const b = { min: [0, 0, 0] as [number, number, number], max: [10, 20, 30] as [number, number, number] };
    expect(projectedArea("xy", b)).toBe(200);
    expect(projectedArea("xz", b)).toBe(300);
    expect(projectedArea("yz", b)).toBe(600);
  });
});

describe("layouts", () => {
  it("has TrenchBroom's cycling order", () => {
    expect(CYCLES[1]).toEqual(["3d", "xy", "xz", "yz"]);
    expect(paneLayout(1, 1).cells.map((c) => c.kind)).toEqual(["xy"]);
    expect(paneLayout(2, 0).cells.map((c) => c.kind)).toEqual(["3d", "xy"]);
    expect(paneLayout(2, 2).cells.map((c) => c.kind)).toEqual(["3d", "yz"]);
    expect(paneLayout(3, 1).cells.map((c) => c.kind)).toEqual(["3d", "xy", "yz"]);
    expect(paneLayout(4, 5).cells.map((c) => c.kind)).toEqual(["3d", "xy", "xz", "yz"]);
  });
});

describe("grid", () => {
  it("steps through TrenchBroom's sizes and stops at the ends", () => {
    expect(nextGrid(8, 1)).toBe(16);
    expect(nextGrid(8, -1)).toBe(4);
    expect(nextGrid(256, 1)).toBe(256);
    expect(nextGrid(GRID_SIZES[0]!, -1)).toBe(GRID_SIZES[0]);
  });

  it("keeps the dominant axis for Shift-restricted moves", () => {
    expect(restrictToDominantAxis([3, -9, 1])).toEqual([0, -9, 0]);
    expect(restrictToDominantAxis([0, 0, 0])).toEqual([0, 0, 0]);
  });

  it("builds a drawn box, with fixed depth and no flat sides", () => {
    expect(boxFromDrag([0, 0, 0], [32, -16, 0], 8, { 2: [0, 64] })).toEqual({ min: [0, -16, 0], max: [32, 0, 64] });
    // A drag along one axis still gets one grid step of thickness.
    expect(boxFromDrag([0, 0, 0], [32, 0, 0], 8, { 2: [0, 8] })).toEqual({ min: [0, 0, 0], max: [32, 8, 8] });
  });
});
