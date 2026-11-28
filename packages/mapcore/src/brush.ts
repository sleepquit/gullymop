import { facePlane, paraxialAxes } from "./geometry";
import type { Brush, Face, MapFormat, Primitive, Vec3 } from "./types";
import { dot } from "./vec";

/**
 * Moves a face by `delta`. With `textureLock` (TrenchBroom's default) the
 * texture offsets are adjusted so the texture stays put on the surface
 * instead of sliding with the move.
 */
export function translateFace(face: Face, delta: Vec3, textureLock = true): Face {
  const points = face.points.map((p) => [p[0] + delta[0], p[1] + delta[1], p[2] + delta[2]]) as Face["points"];
  const moved: Face = { ...face, points };
  if (!textureLock) return moved;

  if (face.uv.type === "valve") {
    const { uAxis, vAxis } = face.uv;
    const sx = face.scaleX === 0 ? 1 : face.scaleX;
    const sy = face.scaleY === 0 ? 1 : face.scaleY;
    moved.uv = {
      type: "valve",
      uAxis: { ...uAxis, offset: uAxis.offset - dot(delta, [uAxis.x, uAxis.y, uAxis.z]) / sx },
      vAxis: { ...vAxis, offset: vAxis.offset - dot(delta, [vAxis.x, vAxis.y, vAxis.z]) / sy },
    };
  } else {
    const plane = facePlane(face);
    if (plane) {
      const { u, v } = paraxialAxes(plane.normal, face.rotation, face.scaleX, face.scaleY);
      moved.uv = {
        type: "standard",
        offsetX: face.uv.offsetX - dot(delta, u),
        offsetY: face.uv.offsetY - dot(delta, v),
      };
    }
  }
  return moved;
}

/** Returns a moved copy of the brush; face and brush ids are kept. */
export function translateBrush(brush: Brush, delta: Vec3, textureLock = true): Brush {
  return { ...brush, faces: brush.faces.map((f) => translateFace(f, delta, textureLock)) };
}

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

/** A copy of a primitive with fresh ids (for duplicate and paste). Geometry and texturing are kept. */
export function clonePrimitive(prim: Primitive, newId: () => string = () => globalThis.crypto.randomUUID()): Primitive {
  if (prim.kind === "opaque") return { kind: "opaque", id: newId(), raw: prim.raw };
  return { kind: "brush", id: newId(), faces: prim.faces.map((f) => ({ ...structuredClone(f), id: newId() })) };
}
