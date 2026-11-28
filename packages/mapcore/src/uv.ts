import { paraxialBase } from "./csg";
import { faceTexCoords, facePlane, paraxialAxes, type TextureSize } from "./geometry";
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

/**
 * The point on the face's plane whose texture coordinates (in texels) are
 * (s, t): the inverse of faceTexCoords, for the UV editor's handles.
 */
export function pointAtTexel(face: Face, plane: { normal: Vec3; dist: number }, s: number, t: number, size: TextureSize): Vec3 | null {
  // Texel coordinates are affine in position: s(p) = s0 + p·ds, t(p) = t0 + p·dt.
  const at = (p: Vec3): [number, number] => {
    const [a, b] = faceTexCoords(face, plane.normal, p, size);
    return [a * size.width, b * size.height];
  };
  const n = plane.normal;
  const origin: Vec3 = scale(n, plane.dist);
  const helper: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const e1 = normalize(cross(n, helper));
  const e2 = cross(n, e1);
  const [s0, t0] = at(origin);
  const [s1, t1] = at([origin[0] + e1[0], origin[1] + e1[1], origin[2] + e1[2]]);
  const [s2, t2] = at([origin[0] + e2[0], origin[1] + e2[1], origin[2] + e2[2]]);
  // Solve s - s0 = a(s1 - s0) + b(s2 - s0), same for t.
  const a11 = s1 - s0, a12 = s2 - s0, a21 = t1 - t0, a22 = t2 - t0;
  const det = a11 * a22 - a12 * a21;
  if (Math.abs(det) < 1e-12) return null;
  const ds = s - s0, dt = t - t0;
  const a = (ds * a22 - a12 * dt) / det;
  const b = (a11 * dt - a21 * ds) / det;
  return [origin[0] + e1[0] * a + e2[0] * b, origin[1] + e1[1] * a + e2[1] * b, origin[2] + e1[2] * a + e2[2] * b];
}

/**
 * Turns the texture to `rotation` degrees about the point `pivot` on the face:
 * offsets are adjusted so the texel at the pivot stays where it is.
 */
export function rotateTextureAbout(face: Face, plane: { normal: Vec3 }, rotation: number, pivot: Vec3, size: TextureSize): Face {
  const before = faceTexCoords(face, plane.normal, pivot, size);
  const turned = withAttributes(face, { rotation });
  const after = faceTexCoords(turned, plane.normal, pivot, size);
  const a = faceAttributes(turned);
  return withAttributes(turned, {
    offsetX: a.offsetX + (before[0] - after[0]) * size.width,
    offsetY: a.offsetY + (before[1] - after[1]) * size.height,
  });
}
