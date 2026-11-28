import * as Y from "yjs";

/**
 * The room's shared texture list: texture name -> uploaded image. Names are the
 * strings used on brush faces. Replacing a texture is just pointing its name at
 * a new hash, which every editor sees at once.
 */
export interface TextureEntry {
  /** SHA-256 of the file, lowercase hex. */
  hash: string;
  /** "png", "jpg", "webp" or "tga". */
  ext: string;
  bytes: number;
  /** Display name of the uploader. */
  by: string;
  at: number;
}

export const TEXTURE_ORIGIN = "textures";

const textureMap = (doc: Y.Doc): Y.Map<TextureEntry> => doc.getMap<TextureEntry>("textures");

export function textureManifest(doc: Y.Doc): Map<string, TextureEntry> {
  return new Map(textureMap(doc).entries());
}

export function setTextureEntry(doc: Y.Doc, name: string, entry: TextureEntry, origin: unknown = TEXTURE_ORIGIN): void {
  doc.transact(() => textureMap(doc).set(name, { ...entry }), origin);
}

export function removeTextureEntry(doc: Y.Doc, name: string, origin: unknown = TEXTURE_ORIGIN): void {
  doc.transact(() => textureMap(doc).delete(name), origin);
}

/** Calls `listener` whenever the texture list changes. Returns an unsubscribe function. */
export function observeTextures(doc: Y.Doc, listener: () => void): () => void {
  const map = textureMap(doc);
  map.observe(listener);
  return () => map.unobserve(listener);
}
