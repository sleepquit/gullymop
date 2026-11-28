export * from "./types";
export { MapSyntaxError } from "./tokenizer";
export { parseMap, type ParseOptions } from "./parser";
export { serializeMap, formatNumber } from "./serializer";
export {
  computeBrushGeometry,
  facePlane,
  faceTexCoords,
  paraxialAxes,
  planeFromPoints,
  type Bounds,
  type BrushGeometry,
  type BrushProblem,
  type BrushProblemCode,
  type FaceGeometry,
  type Plane,
  type TextureSize,
} from "./geometry";
export { clonePrimitive, createBoxBrush, translateBrush, translateFace } from "./brush";
export { DEFAULT_LAYER_ID, resolveTbLayers, type TbLayer, type TbLayerInfo } from "./tb";
export {
  GameConfigError,
  parseGameConfig,
  stripJsonExtras,
  supportedMapFormats,
  type FileFormatEntry,
  type FlagDef,
  type GameConfig,
} from "./gameconfig";
export {
  FgdSyntaxError,
  flattenEntityDef,
  indexEntities,
  isBrushEntity,
  isPointEntity,
  loadFgd,
  parseFgd,
  type ChoiceOption,
  type ClassAttribute,
  type EntityDef,
  type EntityIndex,
  type FgdFile,
  type FgdReader,
  type PropertyDef,
} from "./fgd";
export { classname, cloneEntity, docsEqual, getProperty, removeProperty, setProperty, worldspawn } from "./entity";
