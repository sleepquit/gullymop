/**
 * In-memory model of a .map file.
 *
 * Design notes:
 * - Every node carries a stable `id`. .map files have no ids for brushes or
 *   faces, so they are assigned at parse time. They are never serialized.
 * - Entity properties are an ordered list so we can write them back in the
 *   same order TrenchBroom (or any other tool) produced them. That includes
 *   the `_tb_*` properties TrenchBroom uses for layers and groups, which are
 *   therefore preserved without being specially interpreted.
 * - Primitives we do not understand (patches, brush primitives) are kept as
 *   opaque raw text so a round-trip never silently drops them.
 */

export type Vec3 = [number, number, number];

/** Map formats handled so far. More (Quake 2/3 variants) come later. */
export type MapFormat = "standard" | "valve";

export interface TextureAxis {
  x: number;
  y: number;
  z: number;
  offset: number;
}

/** Quake-style texture mapping: offsets only, axes derived from face normal. */
export interface StandardUV {
  type: "standard";
  offsetX: number;
  offsetY: number;
}

/** Valve 220 texture mapping: explicit U and V axes. */
export interface ValveUV {
  type: "valve";
  uAxis: TextureAxis;
  vAxis: TextureAxis;
}

/** Quake 2 style trailing face attributes (contents, surface flags, value). */
export interface SurfaceAttrs {
  contents: number;
  flags: number;
  value: number;
}

export interface Face {
  id: string;
  /** Three points defining the face plane, in file order. */
  points: [Vec3, Vec3, Vec3];
  texture: string;
  uv: StandardUV | ValveUV;
  rotation: number;
  scaleX: number;
  scaleY: number;
  surface?: SurfaceAttrs;
}

export interface Brush {
  kind: "brush";
  id: string;
  faces: Face[];
}

/** A primitive we do not model (patchDef2, brushDef, ...). Stored verbatim. */
export interface OpaquePrimitive {
  kind: "opaque";
  id: string;
  /** Exact source text from the opening `{` to the matching `}`. */
  raw: string;
}

export type Primitive = Brush | OpaquePrimitive;

export type Property = [key: string, value: string];

export interface Entity {
  id: string;
  properties: Property[];
  /** Brushes (and opaque primitives) in file order. */
  primitives: Primitive[];
}

export interface MapDoc {
  format: MapFormat;
  /** Value of the `// Game:` header comment, if present. */
  game?: string;
  /** Value of the `// Format:` header comment, if present (kept verbatim). */
  formatHeader?: string;
  /** Entity 0 is the worldspawn. */
  entities: Entity[];
}
