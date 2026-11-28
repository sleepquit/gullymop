import { paraxialBase } from "./csg";
import { facePlane, paraxialAxes, type TextureSize } from "./geometry";
import { clean, mulMat3Vec, rotationAboutAxis } from "./transform";
import type { Face, Vec3 } from "./types";
import { cross, dot, length, normalize, scale, sub } from "./vec";

/**
 * Texture alignment on single faces, the face inspector's operations:
 * offset, scale and rotation (with "multi" for differing faces), reset,
 * fit, flip, and camera-relative nudges as TrenchBroom's shortcuts do them.
 */

export interface FaceAttributes {
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
}

export function faceAttributes(face: Face): FaceAttributes {
  return face.uv.type === "valve"
    ? { offsetX: face.uv.uAxis.offset, offsetY: face.uv.vAxis.offset, scaleX: face.scaleX, scaleY: face.scaleY, rotation: face.rotation }
    : { offsetX: face.uv.offsetX, offsetY: face.uv.offsetY, scaleX: face.scaleX, scaleY: face.scaleY, rotation: face.rotation };
}

/** World-space texture axes (direction the texture's u and v run on this face), without scale. */
export function textureAxes(face: Face): { u: Vec3; v: Vec3 } | null {
  if (face.uv.type === "valve") {
    const { uAxis: a, vAxis: b } = face.uv;
    return { u: [a.x, a.y, a.z], v: [b.x, b.y, b.z] };
  }
  const plane = facePlane(face);
  if (!plane) return null;
  return paraxialAxes(plane.normal, face.rotation, 1, 1);
}

/** Changes some attributes. In Valve format a rotation change turns the texture axes about the face normal. */
export function withAttributes(face: Face, change: Partial<FaceAttributes>): Face {
  const out: Face = structuredClone(face);
  if (change.scaleX !== undefined) out.scaleX = change.scaleX === 0 ? face.scaleX : clean(change.scaleX);
  if (change.scaleY !== undefined) out.scaleY = change.scaleY === 0 ? face.scaleY : clean(change.scaleY);
  if (out.uv.type === "valve") {
    if (change.offsetX !== undefined) out.uv.uAxis.offset = clean(change.offsetX);
    if (change.offsetY !== undefined) out.uv.vAxis.offset = clean(change.offsetY);
    if (change.rotation !== undefined && change.rotation !== face.rotation) {
      const plane = facePlane(face);
      if (plane) {
        const m = rotationAboutAxis(plane.normal, change.rotation - face.rotation);
        const turn = (ax: { x: number; y: number; z: number; offset: number }) => {
          const r = mulMat3Vec(m, [ax.x, ax.y, ax.z]);
          return { x: clean(r[0]), y: clean(r[1]), z: clean(r[2]), offset: ax.offset };
        };
        out.uv = { type: "valve", uAxis: turn(out.uv.uAxis), vAxis: turn(out.uv.vAxis) };
      }
      out.rotation = clean(((change.rotation % 360) + 360) % 360);
    }
  } else {
    if (change.offsetX !== undefined) out.uv.offsetX = clean(change.offsetX);
    if (change.offsetY !== undefined) out.uv.offsetY = clean(change.offsetY);
    if (change.rotation !== undefined) out.rotation = clean(((change.rotation % 360) + 360) % 360);
  }
  return out;
}

/**
 * Resets alignment: offsets 0, scale 1, rotation 0. Valve faces get axes
 * from Quake's base projection ("paraxial"); with `faceAligned` the axes are
 * projected into the face plane instead, so the texture is not stretched on
 * slopes.
 */
export function resetAlignment(face: Face, faceAligned = false): Face {
  const out: Face = { ...structuredClone(face), rotation: 0, scaleX: 1, scaleY: 1 };
  if (out.uv.type === "standard") {
    out.uv = { type: "standard", offsetX: 0, offsetY: 0 };
    return out;
  }
  const plane = facePlane(face);
  if (!plane) return out;
  let { u, v } = paraxialBase(plane.normal);
  if (faceAligned) {
    const n = plane.normal;
    const project = (a: Vec3): Vec3 => normalize(sub(a, scale(n, dot(a, n))));
    u = project(u);
    v = normalize(cross(n, u));
    // Keep v pointing the way the base projection does (down on walls).
    if (dot(v, paraxialBase(n).v) < 0) v = scale(v, -1);
  }
  out.uv = {
    type: "valve",
    uAxis: { x: clean(u[0]), y: clean(u[1]), z: clean(u[2]), offset: 0 },
    vAxis: { x: clean(v[0]), y: clean(v[1]), z: clean(v[2]), offset: 0 },
  };
  return out;
}

/** Scales and offsets the texture so it covers the face exactly `repeatX` by `repeatY` times. */
export function fitTexture(face: Face, polygon: Vec3[], size: TextureSize, repeatX = 1, repeatY = 1): Face {
  const axes = textureAxes(face);
  if (!axes || polygon.length < 3) return face;
  const us = polygon.map((p) => dot(p, axes.u));
  const vs = polygon.map((p) => dot(p, axes.v));
  const spanU = Math.max(...us) - Math.min(...us);
  const spanV = Math.max(...vs) - Math.min(...vs);
  if (spanU < 1e-6 || spanV < 1e-6) return face;
  const sx = spanU / (size.width * repeatX);
  const sy = spanV / (size.height * repeatY);
  return withAttributes(face, { scaleX: sx, scaleY: sy, offsetX: -Math.min(...us) / sx, offsetY: -Math.min(...vs) / sy });
}

/** Mirrors the texture on the face (TrenchBroom flips by negating the scale). */
export function flipTexture(face: Face, horizontal: boolean): Face {
  return horizontal ? withAttributes(face, { scaleX: -face.scaleX }) : withAttributes(face, { scaleY: -face.scaleY });
}

/**
 * Moves the texture on the face by `distance` texels in a world direction
 * (the camera's up or right, projected on the face), so arrow keys move it
 * the way you see it, as in TrenchBroom.
 */
export function nudgeTexture(face: Face, worldDir: Vec3, distance: number): Face {
  const plane = facePlane(face);
  const axes = textureAxes(face);
  if (!plane || !axes) return face;
  const n = plane.normal;
  const along = sub(worldDir, scale(n, dot(worldDir, n)));
  if (length(along) < 1e-6) return face;
  const dir = normalize(along);
  // Snap to whichever texture axis is closest, so a nudge changes one offset.
  const du = dot(dir, normalize(axes.u));
  const dv = dot(dir, normalize(axes.v));
  const a = faceAttributes(face);
  if (Math.abs(du) >= Math.abs(dv)) return withAttributes(face, { offsetX: a.offsetX - Math.sign(du) * distance });
  return withAttributes(face, { offsetY: a.offsetY - Math.sign(dv) * distance });
}

/** Rotates the texture by `degrees`, counter-clockwise as seen from `viewDir` (the camera's direction). */
export function rotateTexture(face: Face, degrees: number, viewDir: Vec3): Face {
  const plane = facePlane(face);
  if (!plane) return face;
  const sign = dot(plane.normal, viewDir) < 0 ? 1 : -1;
  return withAttributes(face, { rotation: face.rotation + sign * degrees });
}

/** Copies texture and alignment from `source` onto `target` (TrenchBroom's Alt+click transfer). */
export function transferTexture(source: Face, target: Face, textureOnly: boolean): Face {
  if (textureOnly) return { ...target, texture: source.texture };
  const out: Face = { ...structuredClone(target), texture: source.texture, rotation: source.rotation, scaleX: source.scaleX, scaleY: source.scaleY };
  if (source.uv.type === target.uv.type) out.uv = structuredClone(source.uv);
  return out;
}

/** Combined value of an attribute over several faces, or null if they differ ("multi"). */
export function common<T>(values: T[]): T | null {
  if (values.length === 0) return null;
  return values.every((v) => v === values[0]) ? values[0]! : null;
}
