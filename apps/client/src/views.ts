import type { Bounds, Vec3 } from "@gullymop/mapcore";

/**
 * View definitions and the pure math behind the 2D views, the pane layouts
 * and grid snapping. Kept free of three.js and the DOM so it can be tested.
 */

export type PaneKind = "3d" | "xy" | "xz" | "yz";
export type View2D = Exclude<PaneKind, "3d">;

export interface ViewAxes {
  /** World axis that points right on screen. */
  right: 0 | 1 | 2;
  /** World axis that points up on screen. */
  up: 0 | 1 | 2;
  /** World axis that points out of the screen, and its sign. */
  normal: 0 | 1 | 2;
  normalSign: 1 | -1;
  title: string;
}

/** As in TrenchBroom: XY is the top view, XZ the front, YZ the side. */
export const VIEW_AXES: Record<View2D, ViewAxes> = {
  xy: { right: 0, up: 1, normal: 2, normalSign: 1, title: "Top (XY)" },
  xz: { right: 0, up: 2, normal: 1, normalSign: -1, title: "Front (XZ)" },
  yz: { right: 1, up: 2, normal: 0, normalSign: 1, title: "Side (YZ)" },
};

export const PANE_TITLES: Record<PaneKind, string> = {
  "3d": "3D",
  xy: VIEW_AXES.xy.title,
  xz: VIEW_AXES.xz.title,
  yz: VIEW_AXES.yz.title,
};

/** Unit vector along a world axis. */
export function axisVector(axis: 0 | 1 | 2, sign = 1): Vec3 {
  const v: Vec3 = [0, 0, 0];
  v[axis] = sign;
  return v;
}

/** The world point under a pane-relative pixel. Depth comes from `center`. */
export function screenToWorld2D(
  kind: View2D,
  center: Vec3,
  zoom: number,
  px: number,
  py: number,
  width: number,
  height: number,
): Vec3 {
  const a = VIEW_AXES[kind];
  const out: Vec3 = [center[0], center[1], center[2]];
  out[a.right] = center[a.right] + (px - width / 2) / zoom;
  out[a.up] = center[a.up] - (py - height / 2) / zoom;
  return out;
}

/** Pane-relative pixel of a world point. */
export function worldToScreen2D(
  kind: View2D,
  center: Vec3,
  zoom: number,
  p: Vec3,
  width: number,
  height: number,
): [number, number] {
  const a = VIEW_AXES[kind];
  return [width / 2 + (p[a.right] - center[a.right]) * zoom, height / 2 - (p[a.up] - center[a.up]) * zoom];
}

export const MIN_ZOOM = 1 / 64;
export const MAX_ZOOM = 64;

/** Zooms by `factor`, keeping the world point under the cursor where it is (as TrenchBroom does). */
export function zoomAt(
  kind: View2D,
  center: Vec3,
  zoom: number,
  px: number,
  py: number,
  width: number,
  height: number,
  factor: number,
): { center: Vec3; zoom: number } {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * factor));
  const before = screenToWorld2D(kind, center, zoom, px, py, width, height);
  const after = screenToWorld2D(kind, center, next, px, py, width, height);
  const a = VIEW_AXES[kind];
  const out: Vec3 = [center[0], center[1], center[2]];
  out[a.right] += before[a.right] - after[a.right];
  out[a.up] += before[a.up] - after[a.up];
  return { center: out, zoom: next };
}

/** Moves the shared 2D center by a pixel drag in one view (which pans the others along the same axes). */
export function pan2D(kind: View2D, center: Vec3, zoom: number, dxPx: number, dyPx: number): Vec3 {
  const a = VIEW_AXES[kind];
  const out: Vec3 = [center[0], center[1], center[2]];
  out[a.right] -= dxPx / zoom;
  out[a.up] += dyPx / zoom;
  return out;
}

/** Center and zoom that fit `bounds` into a pane of the given size. */
export function fit2D(kind: View2D, bounds: Bounds, width: number, height: number, margin = 1.15): { center: Vec3; zoom: number } {
  const a = VIEW_AXES[kind];
  const center: Vec3 = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const w = Math.max(64, bounds.max[a.right] - bounds.min[a.right]) * margin;
  const h = Math.max(64, bounds.max[a.up] - bounds.min[a.up]) * margin;
  const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min(width / w, height / h)));
  return { center, zoom };
}

// ---- layouts -------------------------------------------------------------------

export type LayoutCount = 1 | 2 | 3 | 4;

export interface PaneCell {
  kind: PaneKind;
  /** CSS grid placement. */
  column: string;
  row: string;
}

export interface PaneLayout {
  columns: string;
  rows: string;
  cells: PaneCell[];
}

/** Which views each layout cycles through with Space (TrenchBroom's order). */
export const CYCLES: Record<LayoutCount, PaneKind[]> = {
  1: ["3d", "xy", "xz", "yz"],
  2: ["xy", "xz", "yz"],
  3: ["xz", "yz"],
  4: [],
};

/** The panes for a layout. `cycle` picks the view in the cycling pane. */
export function paneLayout(count: LayoutCount, cycle: number): PaneLayout {
  const pick = (list: PaneKind[]): PaneKind => list[((cycle % list.length) + list.length) % list.length]!;
  switch (count) {
    case 1:
      return { columns: "1fr", rows: "1fr", cells: [{ kind: pick(CYCLES[1]), column: "1", row: "1" }] };
    case 2:
      return {
        columns: "1fr 1fr",
        rows: "1fr",
        cells: [
          { kind: "3d", column: "1", row: "1" },
          { kind: pick(CYCLES[2]), column: "2", row: "1" },
        ],
      };
    case 3:
      return {
        columns: "1fr 1fr",
        rows: "1fr 1fr",
        cells: [
          { kind: "3d", column: "1", row: "1 / span 2" },
          { kind: "xy", column: "2", row: "1" },
          { kind: pick(CYCLES[3]), column: "2", row: "2" },
        ],
      };
    case 4:
      return {
        columns: "1fr 1fr",
        rows: "1fr 1fr",
        cells: [
          { kind: "3d", column: "1", row: "1" },
          { kind: "xy", column: "2", row: "1" },
          { kind: "xz", column: "1", row: "2" },
          { kind: "yz", column: "2", row: "2" },
        ],
      };
  }
}

// ---- grid ------------------------------------------------------------------------

/** TrenchBroom's grid sizes; keys 1-9 pick 1..256. */
export const GRID_SIZES = [0.125, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64, 128, 256];

export function nextGrid(size: number, direction: 1 | -1): number {
  const i = GRID_SIZES.indexOf(size);
  const at = i < 0 ? GRID_SIZES.indexOf(8) : i;
  return GRID_SIZES[Math.min(GRID_SIZES.length - 1, Math.max(0, at + direction))]!;
}

export const snap = (v: number, grid: number): number => (grid > 0 ? Math.round(v / grid) * grid : v);
export const snapDown = (v: number, grid: number): number => (grid > 0 ? Math.floor(v / grid) * grid : v);
export const snapVec = (v: Vec3, grid: number): Vec3 => [snap(v[0], grid), snap(v[1], grid), snap(v[2], grid)];

/** Keeps only the largest component (TrenchBroom's Shift axis restriction). */
export function restrictToDominantAxis(v: Vec3): Vec3 {
  const ax = Math.abs(v[0]);
  const ay = Math.abs(v[1]);
  const az = Math.abs(v[2]);
  if (ax >= ay && ax >= az) return [v[0], 0, 0];
  if (ay >= az) return [0, v[1], 0];
  return [0, 0, v[2]];
}

/**
 * The box for a brush drawn from `a` to `b` (already snapped). Axes in
 * `fixed` take their extent from `depth` instead of the drag; any axis that
 * would be flat gets one grid step.
 */
export function boxFromDrag(
  a: Vec3,
  b: Vec3,
  grid: number,
  fixed: Partial<Record<0 | 1 | 2, [number, number]>> = {},
): Bounds {
  const min: Vec3 = [0, 0, 0];
  const max: Vec3 = [0, 0, 0];
  for (const i of [0, 1, 2] as const) {
    const f = fixed[i];
    let lo = f ? f[0] : Math.min(a[i], b[i]);
    let hi = f ? f[1] : Math.max(a[i], b[i]);
    if (hi - lo < 1e-6) hi = lo + Math.max(grid, 1);
    if (hi < lo) [lo, hi] = [hi, lo];
    min[i] = lo;
    max[i] = hi;
  }
  return { min, max };
}

/** Merges bounds. */
export function unionBounds(list: Array<Bounds | undefined>): Bounds | null {
  let out: Bounds | null = null;
  for (const b of list) {
    if (!b) continue;
    out = out
      ? {
          min: [Math.min(out.min[0], b.min[0]), Math.min(out.min[1], b.min[1]), Math.min(out.min[2], b.min[2])],
          max: [Math.max(out.max[0], b.max[0]), Math.max(out.max[1], b.max[1]), Math.max(out.max[2], b.max[2])],
        }
      : { min: [...b.min], max: [...b.max] };
  }
  return out;
}

/** Area of bounds as seen in a 2D view (used to pick the smallest object under the cursor). */
export function projectedArea(kind: View2D, b: Bounds): number {
  const a = VIEW_AXES[kind];
  return (b.max[a.right] - b.min[a.right]) * (b.max[a.up] - b.min[a.up]);
}
