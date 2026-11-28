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
export { classname, cloneEntity, describeDuplicateKeys, docsEqual, duplicateKeys, getProperty, removeProperty, setProperty, worldspawn } from "./entity";
export {
  IDENTITY,
  about,
  applyAffine,
  det3,
  flipMatrix,
  rotationAboutAxis,
  rotationMatrix,
  scaleMatrix,
  shearMatrix,
  transformBrush,
  transformFace,
  translation,
  type Affine,
  type Mat3,
} from "./transform";
export {
  brushFromPoints,
  brushVertices,
  brushesBounds,
  clipBrush,
  convexHull,
  facePolygons,
  flipPoints,
  freshFace,
  hollowBrush,
  intersectBrushes,
  moveFace,
  moveVertices,
  paraxialBase,
  shrinkBrush,
  subtractBrush,
  tidyBrush,
} from "./csg";
export {
  common,
  faceAttributes,
  fitTexture,
  flipTexture,
  nudgeTexture,
  resetAlignment,
  rotateTexture,
  textureAxes,
  pointAtTexel,
  rotateTextureAbout,
  transferTexture,
  withAttributes,
  type FaceAttributes,
} from "./uv";
export { entityAngles, modelAttribute, parseBsp, parseHlMdl, parseMd2, parseMd3, parseMdl, type BspModel, type HlModel, resolveModel, type AliasModel, type ModelPart, type ModelRef, type MultiModel } from "./models";
export { brushDefAsBrush, brushDefTexCoords, parseBrushDef, parsePatch, brushDefToBrush, patchPoints, setPatchPoints, tessellatePatch, transformOpaque, translateOpaque, type BrushDefFace, type PatchDef, type PatchMesh } from "./q3";
export { convertMapFormat, type ConversionReport } from "./convert";
