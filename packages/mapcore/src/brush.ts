import type { Brush, Face, MapFormat, Vec3 } from "./types";

/** Valve texture axes for each box face, as TrenchBroom writes new cubes. */
const VALVE_AXES: Array<[[number, number, number], [number, number, number]]> = [
  [[0, -1, 0], [0, 0, -1]], // -x
  [[1, 0, 0], [0, 0, -1]], // -y
  [[-1, 0, 0], [0, -1, 0]], // -z
  [[1, 0, 0], [0, -1, 0]], // +z
  [[-1, 0, 0], [0, 0, -1]], // +y
  [[0, 1, 0], [0, 0, -1]], // +x
];

/**
 * Creates an axis-aligned box brush with the same point layout and face order
 * TrenchBroom uses for a new cube (-x, -y, -z, +z, +y, +x).
 */
export function createBoxBrush(
  min: Vec3,
  max: Vec3,
  texture: string,
  options: { format?: MapFormat; idFactory?: () => string } = {},
): Brush {
  const format = options.format ?? "valve";
  const newId = options.idFactory ?? (() => globalThis.crypto.randomUUID());
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;

  const planes: Array<[Vec3, Vec3, Vec3]> = [
    [[x0, y0, z0], [x0, y0 + 1, z0], [x0, y0, z0 + 1]],
    [[x0, y0, z0], [x0, y0, z0 + 1], [x0 + 1, y0, z0]],
    [[x0, y0, z0], [x0 + 1, y0, z0], [x0, y0 + 1, z0]],
    [[x1, y1, z1], [x1, y1 + 1, z1], [x1 + 1, y1, z1]],
    [[x1, y1, z1], [x1 + 1, y1, z1], [x1, y1, z1 + 1]],
    [[x1, y1, z1], [x1, y1, z1 + 1], [x1, y1 + 1, z1]],
  ];

  const faces: Face[] = planes.map((points, i) => {
    const axes = VALVE_AXES[i]!;
    return {
      id: newId(),
      points,
      texture,
      uv:
        format === "valve"
          ? {
              type: "valve",
              uAxis: { x: axes[0][0], y: axes[0][1], z: axes[0][2], offset: 0 },
              vAxis: { x: axes[1][0], y: axes[1][1], z: axes[1][2], offset: 0 },
            }
          : { type: "standard", offsetX: 0, offsetY: 0 },
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
    };
  });

  return { kind: "brush", id: newId(), faces };
}
