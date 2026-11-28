export {
  INIT_ORIGIN,
  LOCAL_ORIGIN,
  docFormat,
  initDocFromMap,
  isInitialized,
  roots,
  toMapDoc,
  type Geometry,
  type Roots,
} from "./model";
export {
  addBrush,
  addEntity,
  createUndoManager,
  deleteBrushes,
  deleteEntities,
  entityOfBrush,
  insertObjects,
  replaceBrushes,
  setFaces,
  swapBrushes,
  type FaceChange,
  moveBrushes,
  moveEntities,
  removeProperty,
  setProperty,
  setTexture,
  type OpOptions,
} from "./ops";
export { createStarterMap } from "./starter";
export {
  TEXTURE_ORIGIN,
  observeTextures,
  removeTextureEntry,
  setTextureEntry,
  textureManifest,
  type TextureEntry,
} from "./textures";
export {
  diffAgainst,
  isEmptyDiff,
  restoreAll,
  restoreEntities,
  restorePrimitives,
  restoreProperties,
  type EntityChange,
  type HistoryDiff,
} from "./history";
