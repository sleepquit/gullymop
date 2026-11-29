import { batch } from "@preact/signals";
import {
  diffAgainst,
  insertObjects,
  isEmptyDiff,
  restoreAll,
  writersSince,
  setTextureEntry,
  type HistoryDiff,
} from "@gullymop/doc";
import {
  convertMapFormat,
  describeDuplicateKeys,
  flattenEntityDef,
  getProperty,
  modelAttribute,
  resolveModel,
  indexEntities,
  loadFgd,
  parseGameConfig,
  parseMap,
  serializeMap,
  supportedMapFormats,
  type Bounds,
  type EntityDef,
  type MapDoc,
} from "@gullymop/mapcore";
import {
  ApiError,
  adminMe,
  adminPin,
  createRoom,
  deleteChatMessage,
  fetchPublicTexture,
  getPublicMap,
  getRoom,
  getServerConfig,
  listPublicMaps,
  listRooms,
  setPublicMap,
  setPublicThumbnail,
} from "../api";
import { createDemoMap } from "../demo";
import { buildScene, collectTextureNames } from "../meshbuild";
import { emptySelection, expandSelection, outlineFor, pruneSelection, type Selection } from "../selection";
import { Session, type ChatMessage } from "../session";
import { isLeakFile, loadLeakFile } from "./leaks";
import { TextureLibrary } from "../textures";
import { MapViewer, SELECTION_COLOR } from "../viewer";
import { makeZip } from "../zip";
import { ModelLibrary } from "../models";
import { VirtualFs, basename, dirname, entriesFromDataTransfer, expandPaks, joinPath, type VFile } from "../vfs";
import { unionBounds } from "../views";
import * as S from "./store";

/**
 * Everything the editor does that is not drawing UI: loading maps and game
 * folders, rooms and presence, textures, history and public maps. Ported
 * from the old single-file client; state lives in ./store signals.
 */

export const vfs = new VirtualFs();
export const textures = new TextureLibrary();
export const models = new ModelLibrary(vfs, () => textures.quakePalette(), (name) => textures.uploadableFileFor(name));
models.onLoaded = () => {
  S.modelVersion.value++;
  const scene = S.built.value;
  if (!scene) return;
  viewer.setContent(scene, textures, S.hiddenLayers.value, { keepCamera: true });
  viewer.setWireframe(!S.showFaces.value);
  updateHighlights();
};
export const viewer = new MapViewer();
viewer.models = models;

export const errorText = (e: unknown): string => (e instanceof ApiError || e instanceof Error ? e.message : String(e));
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let firstRoomBuild = true;
let runToken = 0;

// ---------------------------------------------------------------------------
// Game folders and local maps
// ---------------------------------------------------------------------------

/**
 * When the game configuration names a worldspawn key listing texture
 * packages (materials.attribute, "wad" for Quake), WAD textures come from
 * the WADs listed there first, as in TrenchBroom.
 */
function applyWadList(doc: MapDoc): void {
  const key = S.gameConfig.value?.materials.attribute;
  const world = doc.entities.find((e) => getProperty(e, "classname") === "worldspawn");
  const value = key && world ? getProperty(world, key) : undefined;
  textures.setWadList(value ? value.split(";").filter((p) => p.trim()) : null);
}

async function refreshResources(): Promise<void> {
  S.gameConfig.value = undefined;
  S.entityDefs.value = undefined;
  S.fgdClassCount.value = 0;
  // The game configuration first: its "materials" section says where textures live.
  const cfgPath = vfs.find(/(^|\/)gameconfig\.cfg$/i)[0];
  if (cfgPath) {
    try {
      S.gameConfig.value = parseGameConfig(await vfs.readText(cfgPath));
      S.logMessage("info", `Game configuration: ${S.gameConfig.value.name} (${cfgPath})`);
    } catch (e) {
      S.logMessage("error", `${cfgPath}: ${errorText(e)}`);
    }
  }
  textures.setMaterialConfig(S.gameConfig.value?.materials);
  textures.setFiles(vfs.entries());
  models.clear();
  thumbs.clear();
  const wads = await textures.indexWads(vfs.entries());
  const shaders = await textures.indexShaders(vfs.entries());
  if (shaders > 0) S.logMessage("info", `Read ${shaders} Quake 3 shader${shaders === 1 ? "" : "s"}.`);
  if (wads.wads > 0) {
    S.logMessage("info", `Loaded ${wads.textures} textures from ${wads.wads} WAD file${wads.wads === 1 ? "" : "s"}.`);
    if (wads.needsPalette) S.logMessage("warn", "Quake WADs need gfx/palette.lmp (from the game's pak0.pak or folder) for their colors; showing them in gray.");
  }
  if (vfs.find(/\.wal$/i).length > 0 && !textures.hasQuake2Palette()) {
    S.logMessage("warn", "Quake 2 .wal textures need pics/colormap.pcx (from the game's pak0.pak) for their colors; showing them in gray.");
  }
  S.textureVersion.value++;

  const fgdPaths: string[] = [];
  if (cfgPath) {
    for (const def of S.gameConfig.value?.entities.definitions ?? []) {
      if (!/\.fgd$/i.test(def)) {
        S.logMessage("warn", `Skipped ${def}: only .fgd entity files are supported so far.`);
        continue;
      }
      const full = joinPath(dirname(cfgPath), def);
      const found = vfs.has(full) ? full : vfs.find(new RegExp(`(^|/)${escapeRegExp(basename(def))}$`, "i"))[0];
      if (found) fgdPaths.push(found);
      else S.logMessage("warn", `Entity file ${def} not found in the loaded files.`);
    }
  }
  if (fgdPaths.length === 0) fgdPaths.push(...vfs.find(/\.fgd$/i));

  const defs: EntityDef[] = [];
  const reader = async (path: string): Promise<string> => {
    if (!vfs.has(path)) {
      S.logMessage("warn", `Included file not found: ${path}`);
      return "";
    }
    return vfs.readText(path);
  };
  for (const path of fgdPaths) {
    try {
      const loaded = (await loadFgd(path, reader)).entities;
      defs.push(...loaded);
      S.logMessage("info", `Loaded ${path} (${loaded.length} entity classes)`);
    } catch (e) {
      S.logMessage("error", `${path}: ${errorText(e)}`);
    }
  }
  S.fgdClassCount.value = defs.filter((d) => d.kind !== "baseclass").length;
  S.entityDefs.value = defs.length > 0 ? indexEntities(defs) : undefined;
  if (textures.imageCount > 0) S.logMessage("info", `${textures.imageCount} texture images available from your folder.`);
}

function parseDefaultColor(text: string | undefined): [number, number, number] | undefined {
  const n = text?.trim().split(/\s+/).map(Number);
  return n && n.length >= 3 && n.slice(0, 3).every(Number.isFinite) ? [n[0]!, n[1]!, n[2]!] : undefined;
}

/** Loads whatever map the current mode shows and rebuilds the view from scratch. */
export async function refreshMap(opts: { keepCamera?: boolean } = {}): Promise<void> {
  const token = ++runToken;
  let doc: MapDoc | undefined;
  const session = S.session.value;
  if (session) {
    doc = session.ready ? session.mapDoc() : undefined;
  } else if (S.publicView.value) {
    doc = S.publicView.value.doc;
  } else if (S.demoMode.value) {
    doc = createDemoMap();
  } else if (S.selectedMap.value) {
    try {
      doc = parseMap(await vfs.readText(S.selectedMap.value));
      const dup = describeDuplicateKeys(doc);
      if (dup) S.logMessage("warn", `${S.selectedMap.value}: ${dup}`);
    } catch (e) {
      S.notify("error", `${S.selectedMap.value}: ${errorText(e)}`);
    }
  }
  if (token !== runToken) return;

  if (!doc) {
    batch(() => {
      S.currentDoc.value = undefined;
      S.built.value = undefined;
    });
    viewer.clear();
    return;
  }

  textures.reset();
  textures.useRealTextures = S.showTextures.value;
  applyWadList(doc);
  const names = collectTextureNames(doc);
  const { found, missing } = await textures.load(names);
  if (token !== runToken) return;

  if (textures.useRealTextures && names.length > 0) {
    if (textures.imageCount === 0 && textures.remoteCount === 0) {
      S.logMessage("info", "No texture images loaded, so faces show their texture name. Open a folder that contains your textures.");
    } else if (missing.length > 0) {
      const sample = missing.slice(0, 5).join(", ");
      S.logMessage("warn", `${missing.length} of ${names.length} textures not found (shown as placeholders): ${sample}${missing.length > 5 ? ", …" : ""}`);
    }
  }
  S.textureStats.value = { used: names.length, found };

  const config = S.gameConfig.value;
  if (config) {
    const supported = supportedMapFormats(config);
    if (supported.length > 0 && !supported.includes(doc.format)) {
      S.logMessage("warn", `This map is ${doc.format} format, but ${config.name} lists ${config.fileFormats.map((f) => f.format).join(", ")}.`);
    }
  }
  applyDoc(doc, opts.keepCamera === true || (session !== undefined && !firstRoomBuild));
  if (session) firstRoomBuild = false;
}

/** How long the stages of the last rebuild took, in ms (for performance checks). */
export const rebuildTimings: Record<string, number> = {};
const timed = <T>(name: string, fn: () => T): T => {
  const t = performance.now();
  const out = fn();
  rebuildTimings[name] = Math.round((performance.now() - t) * 10) / 10;
  return out;
};

function applyDoc(doc: MapDoc, keepCamera: boolean): void {
  const color = parseDefaultColor(S.gameConfig.value?.entities.defaultColor);
  const previous = S.built.value;
  const previousLayers = new Set(previous?.layers.map((l) => l.id) ?? []);
  const entityDefs = S.entityDefs.value;
  const scene = timed("buildScene", () =>
    buildScene({
      doc,
      sizeOf: textures.sizeOf,
      hidden: S.hiddenObjects.value,
      ...(entityDefs ? { entityDefs } : {}),
      ...(color ? { defaultColor: color } : {}),
    }),
  );
  if (!keepCamera && scene.stats.opaquePrimitives > 0) {
    S.logMessage("info", `${scene.stats.opaquePrimitives} Quake 3 patch or brush-primitive object(s): drawn and kept exactly as written; they move, turn, flip and scale with the selection, patch control points are Vertex tool handles, and Edit › Convert Brush Primitives to Brushes opens brushDefs to the other tools.`);
  }
  let hidden = S.hiddenLayers.value;
  if (keepCamera) {
    const add = scene.layers.filter((l) => !previousLayers.has(l.id) && l.hidden).map((l) => l.id);
    if (add.length) hidden = new Set([...hidden, ...add]);
  } else {
    hidden = new Set(scene.layers.filter((l) => l.hidden).map((l) => l.id));
  }
  if (!keepCamera && !S.currentTexture.value) {
    S.currentTexture.value = collectTextureNames(doc).find((n) => !n.startsWith("__") && !/^(clip|skip|trigger|hint)$/i.test(n));
  }
  batch(() => {
    S.currentDoc.value = doc;
    S.built.value = scene;
    S.hiddenLayers.value = hidden;
    const restore = pendingSelection;
    pendingSelection = null;
    S.selection.value = pruneSelection(doc, restore?.objects ?? S.selection.value);
    if (restore) {
      const brushIds = new Set(doc.entities.flatMap((e) => e.primitives.map((p) => p.id)));
      S.faceSelection.value = new Set([...restore.faces].filter((k) => brushIds.has(k.split("/")[0]!)));
    }
  });
  timed("setContent", () => viewer.setContent(scene, textures, hidden, { keepCamera }));
  viewer.setWireframe(!S.showFaces.value);
  timed("highlights", () => updateHighlights());
}

/**
 * Undo and redo bring back the selection that went with the step: every step
 * remembers the selection from just before its first change, and popping it
 * restores that once the view has been rebuilt. (A redo step is recorded while
 * undoing, so it remembers the selection to return to on redo.)
 */
interface SavedSelection {
  objects: Selection;
  faces: Set<string>;
}
let pendingSelection: SavedSelection | null = null;
function trackUndoSelection(session: Session): void {
  let before: SavedSelection | null = null;
  const snapshot = (): SavedSelection => ({
    objects: { entities: new Set(S.selection.value.entities), brushes: new Set(S.selection.value.brushes) },
    faces: new Set(S.faceSelection.value),
  });
  session.doc.on("beforeTransaction", (tr: { local: boolean }) => {
    if (tr.local) before = snapshot();
  });
  session.undo.on("stack-item-added", (e: { stackItem: { meta: Map<string, unknown> } }) => {
    if (before && !e.stackItem.meta.has("selection")) e.stackItem.meta.set("selection", before);
  });
  session.undo.on("stack-item-popped", (e: { stackItem: { meta: Map<string, unknown> } }) => {
    const saved = e.stackItem.meta.get("selection") as SavedSelection | undefined;
    if (saved) pendingSelection = saved;
  });
}

/** After undo or redo: if nothing changed (so no rebuild is coming), restore the selection now. */
export function settleUndoSelection(): void {
  if (!pendingSelection || rebuildQueued || rebuilding) return;
  const doc = S.currentDoc.value;
  const saved = pendingSelection;
  pendingSelection = null;
  if (doc) setSelection(pruneSelection(doc, saved.objects));
}

/** Rebuilds the view from the shared document, at most once per frame, never overlapping. */
let rebuildQueued = false;
let rebuilding = false;
export function queueRebuild(): void {
  if (!S.session.value) return;
  rebuildQueued = true;
  if (rebuilding) return;
  void (async () => {
    rebuilding = true;
    try {
      while (rebuildQueued && S.session.value) {
        rebuildQueued = false;
        const session = S.session.value;
        if (!session.ready) continue;
        const doc = timed("mapDoc", () => session.mapDoc());
        textures.useRealTextures = S.showTextures.value;
        applyWadList(doc);
        const names = collectTextureNames(doc);
        const { found } = await textures.load(names);
        if (S.session.value !== session) break;
        S.textureStats.value = { used: names.length, found: S.textureStats.value.found + found };
        applyDoc(doc, !firstRoomBuild);
        if (firstRoomBuild) {
          firstRoomBuild = false;
          viewer.resendCamera();
        }
        S.docTick.value++;
        updatePeers();
      }
    } finally {
      rebuilding = false;
    }
  })();
}

/** Loads files or folders picked or dropped by the user. */
export async function addEntries(entries: VFile[]): Promise<void> {
  // Point and portal files are drawn over the map rather than added to the game files.
  const leaks = entries.filter((e) => isLeakFile(e.path));
  for (const e of leaks) await loadLeakFile(e.file);
  entries = entries.filter((e) => !isLeakFile(e.path));
  if (entries.length === 0) return;
  entries = await expandPaks(entries);
  const had = new Set(vfs.find(/\.map$/i).map((p) => p.toLowerCase()));
  vfs.add(entries);
  if (!S.session.value) {
    clearPublicView();
    S.demoMode.value = false;
    S.mode.value = "local";
  }
  const maps = vfs.find(/\.map$/i);
  S.localMaps.value = maps;
  const fresh = maps.filter((m) => !had.has(m.toLowerCase()));
  if (!S.session.value) {
    if (fresh.length > 0) S.selectedMap.value = fresh[0];
    else if (!S.selectedMap.value || !maps.includes(S.selectedMap.value)) S.selectedMap.value = maps[0];
  }
  await refreshResources();
  if (S.session.value) {
    // In a room the folder adds textures and game files for you; then offer to share
    // the textures and to do something with a dropped map.
    firstRoomBuild = false;
    textures.reset();
    queueRebuild();
    const images = entries.filter((e) => /\.(png|jpe?g|webp|tga|bmp|wal)$/i.test(e.path)).length + (await countWadTextures(entries));
    const droppedMaps = entries.filter((e) => /\.map$/i.test(e.path)).map((e) => e.path);
    if (S.canEdit.value && (droppedMaps.length > 0 || images > 0)) {
      const conversion = droppedMaps[0] ? await conversionFor(droppedMaps[0]) : undefined;
      S.dropOffer.value = { maps: droppedMaps, images, ...(conversion ? { conversion } : {}) };
    }
  } else {
    await refreshMap();
  }
}

const formatName = (f: string): string => (f === "valve" ? "Valve 220" : "Standard");

/** What replacing the room's map with this file would need: a format conversion, and how exact it is. */
async function conversionFor(path: string): Promise<{ from: string; to: string; faces: number; approximated: number } | undefined> {
  const session = S.session.value;
  if (!session) return undefined;
  try {
    const map = parseMap(await vfs.readText(path));
    const to = session.mapDoc().format;
    if (map.format === to) return undefined;
    const { report } = convertMapFormat(map, to);
    return { from: formatName(map.format), to: formatName(to), faces: report.faces, approximated: report.approximated };
  } catch {
    return undefined; // a broken file is reported when it is used
  }
}

async function countWadTextures(entries: VFile[]): Promise<number> {
  return entries.some((e) => /\.wad$/i.test(e.path)) ? textures.localNames().length : 0;
}

/** Drop offer: upload your textures to the room (only those the map uses, or all of them). */
export async function shareDroppedTextures(all: boolean): Promise<void> {
  S.dropOffer.value = null;
  const doc = S.currentDoc.value;
  const used = doc ? new Set(collectTextureNames(doc).map((n) => n.toLowerCase())) : new Set<string>();
  const files = (await textures.localUploads(all ? undefined : used)).filter((f) => !textures.hasRemote(f.name));
  if (files.length === 0) {
    S.notify("info", all ? "Nothing to upload: those textures are already in the room." : "Nothing to upload: the textures this map uses are already in the room or not in what you dropped.");
    return;
  }
  await uploadTextures(files);
}

/** Drop offer: make the room's map the dropped one (saving a checkpoint first; Ctrl+Z undoes it). */
export async function replaceRoomMap(path: string): Promise<void> {
  S.dropOffer.value = null;
  const session = S.session.value;
  if (!session || !S.canEdit.value) return;
  let map: MapDoc;
  try {
    map = parseMap(await vfs.readText(path));
  } catch (e) {
    S.notify("error", `${basename(path)}: ${errorText(e)}`);
    return;
  }
  const current = session.mapDoc();
  // A map in the other format is converted; faces whose alignment does not carry over are selected afterwards.
  let approximate: string[] = [];
  if (map.format !== current.format) {
    const from = map.format;
    const converted = convertMapFormat(map, current.format);
    map = converted.doc;
    approximate = converted.report.approximatedBrushes;
    S.logMessage(
      approximate.length ? "warn" : "info",
      `Converted ${basename(path)} from ${formatName(from)} to ${formatName(current.format)}` +
        (approximate.length ? `: ${converted.report.approximated} face${converted.report.approximated === 1 ? "" : "s"} on ${approximate.length} brush${approximate.length === 1 ? "" : "es"} could only get a near texture alignment (selected, to check).` : "; textures line up exactly."),
    );
  }
  try {
    await session.createCheckpoint(`Before opening ${basename(path)}`.slice(0, 60));
  } catch (e) {
    S.notify("error", `Could not save a safety checkpoint, so nothing was changed: ${errorText(e)}`);
    return;
  }
  const dup = describeDuplicateKeys(map);
  if (dup) S.logMessage("warn", dup);
  // The room keeps its worldspawn entity (it can't be removed); the file's takes its place.
  const roomWorld = current.entities.find((e) => getProperty(e, "classname") === "worldspawn");
  const fileWorld = map.entities.find((e) => getProperty(e, "classname") === "worldspawn");
  if (roomWorld && fileWorld) fileWorld.id = roomWorld.id;
  restoring((doc) => restoreAll(doc, map));
  void refreshCheckpoints();
  if (approximate.length) setSelection({ entities: new Set(), brushes: new Set(approximate) });
  S.notify("info", `The room now has ${basename(path)}. A checkpoint of the previous map was saved.`);
}

/** Drop offer: start a new room with the dropped map (you leave this one). */
export async function newRoomFromFile(path: string): Promise<void> {
  S.dropOffer.value = null;
  try {
    const text = await vfs.readText(path);
    parseMap(text); // fail early on a broken file
    await startRoom({ name: basename(path).replace(/\.map$/i, ""), mapText: text });
  } catch (e) {
    S.notify("error", `${basename(path)}: ${errorText(e)}`);
  }
}

export async function dropEntries(dt: DataTransfer): Promise<void> {
  await addEntries(await entriesFromDataTransfer(dt));
}

export async function selectLocalMap(path: string): Promise<void> {
  if (S.session.value) return;
  clearPublicView();
  S.selectedMap.value = path;
  S.demoMode.value = false;
  S.mapLabel.value = basename(path);
  await refreshMap();
}

export async function loadDemo(): Promise<void> {
  if (S.session.value) return;
  clearPublicView();
  batch(() => {
    S.mode.value = "local";
    S.demoMode.value = true;
    S.selectedMap.value = undefined;
    S.mapLabel.value = "demo map";
  });
  await refreshMap();
}

export function openViewer(): void {
  S.mode.value = "local";
  if (!S.mapLabel.value) S.mapLabel.value = "no map";
}

export function backToLobby(): void {
  if (S.session.value) leaveRoom();
  clearPublicView();
  batch(() => {
    S.mode.value = "lobby";
    S.demoMode.value = false;
  });
  void refreshMap();
  void refreshRoomList();
}

export function setLayerVisible(layerId: string, visible: boolean): void {
  const next = new Set(S.hiddenLayers.value);
  if (visible) next.delete(layerId);
  else next.add(layerId);
  S.hiddenLayers.value = next;
  viewer.setLayerVisible(layerId, visible);
}

export function setShowTextures(on: boolean): void {
  S.showTextures.value = on;
  S.persist("showTextures", on);
  if (S.session.value) {
    textures.reset();
    queueRebuild();
  } else void refreshMap();
}

export function setShowFaces(on: boolean): void {
  S.showFaces.value = on;
  S.persist("showFaces", on);
  viewer.setWireframe(!on);
}

// ---------------------------------------------------------------------------
// Selection and presence
// ---------------------------------------------------------------------------

export function selectionBounds(selIn: Selection = S.selection.value): Bounds | null {
  const scene = S.built.value;
  const doc = S.currentDoc.value;
  if (!scene || !doc) return null;
  const sel = expandSelection(doc, selIn);
  const list: Array<Bounds | undefined> = [];
  for (const id of sel.brushes) list.push(scene.objectBounds.get(id));
  doc.entities.forEach((e, i) => {
    if (sel.entities.has(e.id)) list.push(scene.entityBounds.get(i));
  });
  return unionBounds(list);
}

/** Other modules (faces, tools) redraw their overlays when the map or selection changes. */
export const highlightHooks: Array<() => void> = [];

export function setSelection(next: Selection): void {
  if (S.faceSelection.value.size > 0 && next.brushes.size + next.entities.size > 0) S.faceSelection.value = new Set();
  S.selection.value = next;
  const b = selectionBounds(next);
  if (b) S.lastSelectionBounds.value = b;
  updateHighlights();
  S.session.value?.setSelection([...next.entities], [...next.brushes]);
}

export function updateHighlights(): void {
  const doc = S.currentDoc.value;
  if (!doc) return;
  viewer.setHighlight("self", outlineFor(doc, S.selection.value, S.entityDefs.value), SELECTION_COLOR, "self");
  const sel = S.selection.value;
  viewer.setDimensions(sel.brushes.size + sel.entities.size > 0 ? selectionBounds(sel) : null);
  for (const hook of highlightHooks) hook();
  updatePeers();
}

const peerHighlightKeys = new Set<string>();
let roomInfoTimer: ReturnType<typeof setTimeout> | undefined;
export function updatePeers(): void {
  const session = S.session.value;
  const list = session?.peers() ?? [];
  if (list.length !== S.peers.value.length) {
    // Someone came or went: refresh the seat counts shortly.
    clearTimeout(roomInfoTimer);
    roomInfoTimer = setTimeout(() => void refreshRoomInfo(), 800);
  }
  S.peers.value = list;
  viewer.setGhosts(
    list
      .filter((p) => p.camera)
      .map((p) => ({ id: p.clientId, name: p.name, color: p.color, position: p.camera!.position, direction: p.camera!.direction })),
  );
  const doc = S.currentDoc.value;
  const live = new Set<string>();
  for (const p of list) {
    const key = `peer:${p.clientId}`;
    live.add(key);
    if (doc && p.selection) {
      const sel: Selection = { entities: new Set(p.selection.entities), brushes: new Set(p.selection.brushes) };
      viewer.setHighlight(key, outlineFor(doc, sel, S.entityDefs.value), p.color);
    } else {
      viewer.setHighlight(key, null, p.color);
    }
  }
  for (const key of peerHighlightKeys) if (!live.has(key)) viewer.setHighlight(key, null, 0);
  peerHighlightKeys.clear();
  for (const key of live) peerHighlightKeys.add(key);
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

const displayName = (): string => S.userName.value.trim() || "Guest";

export function setUserName(name: string): void {
  S.userName.value = name;
  S.persist("name", name.trim());
}

export async function joinRoomById(id: string, password: string | undefined, spectate = false): Promise<void> {
  if (S.session.value) leaveRoom();
  const previousMode = S.mode.value;
  S.mode.value = "joining";
  try {
    const joined = await Session.join(id, { name: displayName(), ...(password ? { password } : {}), spectate });
    clearPublicView();
    firstRoomBuild = true;
    batch(() => {
      S.session.value = joined;
      S.roomInfo.value = joined.room;
      S.mapLabel.value = joined.room.name;
      S.selection.value = emptySelection();
      S.textureStats.value = { used: 0, found: 0 };
      S.demoMode.value = false;
      S.chat.value = [];
      S.unreadChat.value = 0;
      S.reviewing.value = undefined;
      S.checkpoints.value = [];
      S.connection.value = "connecting";
      S.mode.value = "room";
      S.infoTab.value = "chat";
      S.lobbyMessage.value = "";
    });
    S.undownloaded.value = joined.room.undownloaded === true;
    joined.onDoc = () => {
      if (joined.ready && !firstRoomBuild) S.undownloaded.value = true;
      queueRebuild();
    };
    trackUndoSelection(joined);
    joined.onPeers = updatePeers;
    joined.onState = () => {
      S.connection.value = joined.state === "connected" ? (joined.ready ? "connected" : "loading") : joined.state;
      S.docTick.value++;
    };
    joined.onDeletedChanged = () => void refreshDeleted();
    joined.onReadOnly = (reason) => S.notify("warn", reason);
    if (joined.room.full) S.notify("warn", "This room's map reached the size limit, so it is read only. Download it and start a new room to keep going.");
    void refreshDeleted();
    joined.onChatRemoved = (id: string) => {
      S.chat.value = S.chat.value.filter((m) => m.id !== id);
    };
    const joinedAt = Date.now();
    joined.onChat = (fresh: ChatMessage[]) => {
      S.chat.value = [...S.chat.value, ...fresh].slice(-200);
      // Over the views too, unless the chat is already in sight: new messages from others only.
      const chatVisible = S.showInfo.value && S.infoTab.value === "chat";
      if (S.chatInViews.value && !chatVisible) {
        const show = fresh.filter((m) => m.clientId !== joined.user.clientId && m.at >= joinedAt - 2000);
        if (show.length) {
          S.chatToasts.value = [...S.chatToasts.value, ...show.map((m) => ({ id: m.id, name: m.name, text: m.text, clientId: m.clientId }))].slice(-5);
          for (const m of show) {
            setTimeout(() => {
              S.chatToasts.value = S.chatToasts.value.filter((t) => t.id !== m.id);
            }, 9000);
          }
        }
      }
      if (S.infoTab.value !== "chat" || !S.showInfo.value) S.unreadChat.value += fresh.length;
    };
    joined.onTextures = syncRemoteTextures;
    void refreshCheckpoints();
    textures.reset();
    syncRemoteTextures();
    viewer.onCameraChange = (pos, dir) => S.session.value?.setCamera(pos, dir);
    history.replaceState(null, "", `#room=${id}`);
    S.logMessage("info", `Joined room “${joined.room.name}” as ${joined.role === "editor" ? "an editor" : "a spectator"}.`);
    setTimeout(() => void refreshRoomInfo(), 1000);
    updatePeers();
    if (joined.ready) queueRebuild();
  } catch (e) {
    S.mode.value = previousMode === "joining" ? "lobby" : previousMode;
    const text = errorText(e);
    if (e instanceof ApiError && e.status === 401 && !password) {
      S.pendingFocusRoom.value = id;
      S.mode.value = "lobby";
      S.lobbyMessage.value = "That room needs a password. Enter it on the room's card.";
    } else if (S.mode.value === "lobby") {
      S.lobbyMessage.value = text;
    } else {
      S.notify("error", text);
    }
  } finally {
    void refreshRoomList();
  }
}

export function leaveRoom(): void {
  const session = S.session.value;
  if (!session) return;
  session.leave();
  viewer.setHighlight("history", null, 0);
  textures.clearRemote();
  textures.reset();
  viewer.onCameraChange = undefined;
  viewer.setGhosts([]);
  for (const key of ["self", ...peerHighlightKeys]) viewer.setHighlight(key, null, 0);
  peerHighlightKeys.clear();
  batch(() => {
    S.session.value = undefined;
    S.roomInfo.value = undefined;
    S.reviewing.value = undefined;
    S.peers.value = [];
    S.selection.value = emptySelection();
    S.built.value = undefined;
    S.currentDoc.value = undefined;
    S.connection.value = "";
    S.roomTextures.value = [];
    S.mode.value = "lobby";
    S.mapLabel.value = "";
  });
  viewer.clear();
  history.replaceState(null, "", location.pathname + location.search);
}

export async function refreshRoomList(): Promise<void> {
  void refreshPublicList();
  try {
    S.rooms.value = (await listRooms()).rooms;
    S.roomsError.value = "";
  } catch (e) {
    S.roomsError.value = `Could not load rooms: ${errorText(e)}`;
  }
}

export async function refreshPublicList(): Promise<void> {
  try {
    S.publicMaps.value = (await listPublicMaps()).maps;
  } catch {
    S.publicMaps.value = [];
  }
}

export async function viewPublicMap(id: string): Promise<void> {
  try {
    const data = await getPublicMap(id);
    textures.reset();
    textures.setRemote(new Map(Object.entries(data.textures)), (hash) => fetchPublicTexture(id, hash));
    batch(() => {
      S.publicView.value = { map: data.map, doc: data.doc };
      S.demoMode.value = false;
      S.selectedMap.value = undefined;
      S.mode.value = "public";
      S.mapLabel.value = `${data.map.name} (public, read only)`;
      S.lobbyMessage.value = "";
    });
    await refreshMap();
    watchPublicMap(id);
  } catch (e) {
    S.lobbyMessage.value = errorText(e);
    void refreshRoomList();
  }
}

/** While a public map is open, picks up the room's changes every 20 seconds (keeping the camera). */
let publicWatch: ReturnType<typeof setInterval> | undefined;
function watchPublicMap(id: string): void {
  clearInterval(publicWatch);
  publicWatch = setInterval(() => {
    const current = S.publicView.value;
    if (!current || current.map.id !== id || document.hidden) {
      if (!current || current.map.id !== id) clearInterval(publicWatch);
      return;
    }
    void (async () => {
      try {
        const data = await getPublicMap(id);
        if (S.publicView.value?.map.id !== id || data.map.lastActivity === current.map.lastActivity) return;
        textures.setRemote(new Map(Object.entries(data.textures)), (hash) => fetchPublicTexture(id, hash));
        S.publicView.value = { map: data.map, doc: data.doc };
        await refreshMap({ keepCamera: true });
      } catch {
        // Gone or unlisted: keep showing what we have.
      }
    })();
  }, 20_000);
}

export function clearPublicView(): void {
  clearInterval(publicWatch);
  if (!S.publicView.value) return;
  S.publicView.value = undefined;
  textures.clearRemote();
  textures.reset();
}

interface NewRoom {
  name?: string;
  password?: string;
  maxEditors?: number;
  listed?: boolean;
  mapText?: string;
}

/** Creates a room on the server and joins it. */
export async function startRoom(input: NewRoom): Promise<void> {
  const { room, ownerKey } = await createRoom({
    name: input.name?.trim() || `${displayName()}'s room`,
    ...(input.name?.trim() ? {} : { autoNumber: true }),
    ...(input.password ? { password: input.password } : {}),
    ...(input.maxEditors ? { maxEditors: input.maxEditors } : {}),
    ...(input.listed === false ? { listed: false } : {}),
    ...(input.mapText ? { mapText: input.mapText } : {}),
  });
  try {
    localStorage.setItem(`gullymop.owner.${room.id}`, ownerKey);
  } catch {
    /* private mode */
  }
  await joinRoomById(room.id, input.password || undefined);
}

/** "Start a room with this map" from the viewer or a public map. */
export async function shareLocal(): Promise<void> {
  const doc = S.currentDoc.value;
  if (!doc || S.session.value) {
    S.notify("info", "Open a map first, then start a room with it.");
    return;
  }
  try {
    const dup = describeDuplicateKeys(doc);
    if (dup) S.logMessage("warn", dup);
    await startRoom({ mapText: serializeMap(doc) });
  } catch (e) {
    S.notify("error", errorText(e));
  }
}

export async function refreshRoomInfo(): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    session.room = (await getRoom(session.roomId)).room;
    S.roomInfo.value = session.room;
  } catch {
    /* the room may have just been deleted */
  }
}

export async function setPersisted(pinned: boolean): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    session.room = (await adminPin(session.roomId, pinned)).room;
    S.roomInfo.value = session.room;
  } catch (e) {
    S.notify("error", errorText(e));
  }
  void refreshRoomList();
}

export async function copyRoomLink(): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  const url = `${location.origin}${location.pathname}#room=${session.roomId}`;
  try {
    await navigator.clipboard.writeText(url);
    S.notify("info", "Room link copied (the password is not included).");
  } catch {
    S.notify("info", `Room link: ${url}`);
  }
}

function download(name: string, text: string): void {
  const blob = new Blob([text], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const fileSafe = (s: string): string => s.replace(/[^\w.-]+/g, "_") || "map";

/** File › Download .map (Ctrl+S). */
function noteDownloaded(): void {
  S.undownloaded.value = false;
  void S.session.value?.markDownloaded().catch(() => undefined);
}

export function exportMap(): void {
  const session = S.session.value;
  if (session?.ready) {
    download(`${fileSafe(session.room.name)}.map`, serializeMap(session.mapDoc()));
    noteDownloaded();
    return;
  }
  const doc = S.currentDoc.value;
  if (!doc) {
    S.notify("info", "There is no map to download yet.");
    return;
  }
  const local = S.selectedMap.value ? basename(S.selectedMap.value).replace(/\.map$/i, "") : S.publicView.value?.map.name ?? "map";
  download(`${fileSafe(local)}.map`, serializeMap(doc));
}

/**
 * File › Download Bundle: one .zip with the map, the texture images it uses
 * (the room's uploads, else your own files; WAD textures as PNG) and the game
 * configuration and entity definitions you opened.
 */
export async function exportBundle(): Promise<void> {
  const session = S.session.value;
  const doc = session?.ready ? session.mapDoc() : S.publicView.value ? undefined : S.currentDoc.value;
  if (!doc) {
    S.notify("info", S.publicView.value ? "Public maps can be downloaded as a .map when their license allows." : "There is no map to download yet.");
    return;
  }
  const name = fileSafe(session ? session.room.name : S.selectedMap.value ? basename(S.selectedMap.value).replace(/\.map$/i, "") : "map");
  const entries: Array<{ name: string; data: Uint8Array }> = [{ name: `${name}/maps/${name}.map`, data: new TextEncoder().encode(serializeMap(doc)) }];
  let missing = 0;
  for (const tex of collectTextureNames(doc)) {
    if (tex.startsWith("__")) continue;
    const file = await textures.fileForBundle(tex);
    if (!file) {
      missing++;
      continue;
    }
    const ext = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? "png";
    entries.push({ name: `${name}/textures/${tex}.${ext}`, data: new Uint8Array(await file.arrayBuffer()) });
  }
  for (const f of vfs.find(/(^|\/)(gameconfig\.cfg|[^/]+\.(fgd|def|ent))$/i)) {
    entries.push({ name: `${name}/${basename(f)}`, data: new Uint8Array(await vfs.readBuffer(f)) });
  }
  const blob = new Blob([makeZip(entries) as Uint8Array<ArrayBuffer>], { type: "application/zip" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name}.zip`;
  a.click();
  if (session?.ready) noteDownloaded();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  S.logMessage("info", `Bundled the map with ${entries.length - 1} file${entries.length === 2 ? "" : "s"}${missing ? `; ${missing} texture${missing === 1 ? " was" : "s were"} not found` : ""}.`);
}

export function sendChat(text: string): boolean {
  const session = S.session.value;
  if (!session) return false;
  if (session.sendChat(text)) return true;
  S.chat.value = [
    ...S.chat.value,
    { id: `local-${Date.now()}`, at: Date.now(), clientId: "", name: "(offline)", text: "Not sent: reconnecting…" },
  ];
  return false;
}

// ---------------------------------------------------------------------------
// Room textures
// ---------------------------------------------------------------------------

const UPLOAD_EXT = /\.(png|jpe?g|webp|tga)$/i;

function textureNameFor(file: File): string {
  return file.name
    .replace(UPLOAD_EXT, "")
    .replace(/[^A-Za-z0-9_\-./*+{}#~!$]+/g, "_")
    .replace(/^[._/]+|[/]+$/g, "")
    .slice(0, 128);
}

function extFor(file: { name: string }): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return ext === "jpeg" ? "jpg" : ext;
}

/** Uploads images to the room. `name` forces the texture name (used for Replace). */
export async function uploadTextures(files: Array<{ file: File; name?: string }>): Promise<void> {
  const session = S.session.value;
  if (!session || !S.canEdit.value || files.length === 0) return;
  const problems: string[] = [];
  let done = 0;
  for (const { file, name } of files) {
    const target = name ?? textureNameFor(file);
    if (!UPLOAD_EXT.test(file.name)) {
      problems.push(`${file.name}: not a PNG, JPEG, WebP or TGA image`);
      continue;
    }
    if (!target) {
      problems.push(`${file.name}: could not make a texture name from this file name`);
      continue;
    }
    try {
      await session.upload(target, file, extFor(file));
      done++;
    } catch (e) {
      problems.push(`${file.name}: ${errorText(e)}`);
    }
  }
  if (problems.length > 0) S.notify("warn", `${done} uploaded. ${problems.join(" · ")}`);
  else S.notify("info", `Uploaded ${done} texture${done === 1 ? "" : "s"}.`);
}

export function syncRemoteTextures(): void {
  const session = S.session.value;
  if (!session) return;
  const entries = new Map<string, { hash: string; ext: string }>();
  const list = [...session.textureEntries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [name, e] of list) entries.set(name, { hash: e.hash, ext: e.ext });
  textures.setRemote(entries, session.fetchTextureBlob);
  S.roomTextures.value = list;
  S.textureVersion.value++;
  queueRebuild();
}

/** Uploads the textures this map uses from the user's own folder. */
export async function shareMyTextures(): Promise<void> {
  const doc = S.currentDoc.value;
  if (!S.session.value || !doc) return;
  const files: Array<{ file: File; name: string }> = [];
  for (const name of collectTextureNames(doc)) {
    if (textures.hasRemote(name)) continue;
    const file = await textures.uploadableFileFor(name);
    if (file) files.push({ file, name });
  }
  if (files.length === 0) {
    S.notify("info", "Nothing to share: every texture this map uses is already in the room, or not found in your folder.");
    return;
  }
  void uploadTextures(files);
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export async function refreshDeleted(): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    S.recentlyDeleted.value = await session.listDeleted();
  } catch {
    /* keep the old list */
  }
}

/** Puts a deleted brush or entity back where it was (an ordinary edit: Ctrl+Z takes it away again). */
export function restoreDeleted(item: import("../session").DeletedItem): void {
  const session = S.session.value;
  const doc = S.currentDoc.value;
  if (!session || !doc || !S.canEdit.value) return;
  const exists = doc.entities.some((e) => e.id === item.id || e.primitives.some((p) => p.id === item.id));
  if (exists) {
    S.notify("info", "It is already back.");
    return;
  }
  session.undo.stopCapturing();
  if (item.kind === "entity") {
    insertObjects(session.doc, { entities: [item.data as import("@gullymop/mapcore").Entity] });
    setSelection({ entities: new Set([item.id]), brushes: new Set() });
  } else {
    const parent = doc.entities.find((e) => e.id === item.parentId) ?? doc.entities[0]!;
    insertObjects(session.doc, { primitives: [{ entityId: parent.id, primitive: item.data as import("@gullymop/mapcore").Primitive }] });
    setSelection({ entities: new Set(), brushes: new Set([item.id]) });
  }
  session.undo.stopCapturing();
}

export async function refreshCheckpoints(): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    S.checkpoints.value = await session.listCheckpoints();
  } catch {
    /* keep the old list */
  }
}

export async function openReview(id: string): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    const data = await session.getCheckpoint(id);
    S.reviewing.value = {
      info: data.checkpoint,
      map: data.map,
      textures: data.textures,
      ...(data.stateVector ? { stateVector: data.stateVector } : {}),
      authors: data.authors ?? {},
      deleted: data.deleted ?? [],
    };
    showReviewChanges();
  } catch (e) {
    S.notify("error", errorText(e));
  }
}

const thumbs = new Map<string, string | null>();

/**
 * A picture of the model an entity class shows (for the entity browser), or
 * null while it loads or when it has none. Pictures are kept per model.
 */
export function classThumbnail(classname: string, size = 64): string | null {
  void S.modelVersion.value; // redraw when models arrive
  const defs = S.entityDefs.value;
  const def = defs ? flattenEntityDef(defs, classname) : undefined;
  const ref = def ? resolveModel(modelAttribute(def), () => undefined) : null;
  if (!ref) return null;
  const key = `${ref.path.toLowerCase()}|${ref.skin}|${ref.frame}|${size}`;
  const hit = thumbs.get(key);
  if (hit !== undefined) return hit;
  const model = models.get(ref);
  if (!model) return null;
  const url = viewer.renderThumbnail(model.parts, model.bounds, size);
  thumbs.set(key, url);
  return url;
}

export function closeReview(): void {
  S.reviewing.value = undefined;
  viewer.setHighlight("history", null, 0);
}

export function reviewDiff(): HistoryDiff | undefined {
  const r = S.reviewing.value;
  const doc = S.currentDoc.value;
  return r && doc ? diffAgainst(doc, r.map) : undefined;
}

export { isEmptyDiff };

/**
 * Who made the changes since the checkpoint under review: each person with
 * the ids (entities and brushes) whose current state they wrote, or that
 * they deleted. Empty for checkpoints saved before this was recorded.
 */
export function reviewAuthors(diff: HistoryDiff): Array<{ name: string; ids: Set<string> }> {
  const r = S.reviewing.value;
  const session = S.session.value;
  if (!r?.stateVector || !session) return [];
  const sv = Uint8Array.from(atob(r.stateVector), (c) => c.charCodeAt(0));
  const writers = writersSince(session.doc, sv);
  const nameOf = (client: number): string => r.authors[`c${client}`] ?? (client === session.doc.clientID ? S.userName.value || "You" : "Someone");
  const byName = new Map<string, Set<string>>();
  const credit = (name: string, id: string): void => {
    const set = byName.get(name) ?? new Set<string>();
    set.add(id);
    byName.set(name, set);
  };
  const changedIds: string[] = [
    ...diff.added.map((a) => a.id),
    ...diff.changed.flatMap((c) => [...c.addedPrimitiveIds, ...c.changedPrimitives.map((p) => p.id), ...(c.propsChanged ? [c.id] : [])]),
  ];
  for (const id of changedIds) for (const client of writers.get(id) ?? []) credit(nameOf(client), id);
  const deletedBy = new Map(r.deleted.filter((d) => d.at >= r.info.at).map((d) => [d.id, d.by]));
  const removedIds = [...diff.removed.map((e) => e.id), ...diff.changed.flatMap((c) => c.removedPrimitives.map((p) => p.id))];
  for (const id of removedIds) credit(deletedBy.get(id) ?? "Someone", id);
  return [...byName].map(([name, ids]) => ({ name, ids })).sort((a, b) => b.ids.size - a.ids.size || a.name.localeCompare(b.name));
}

/**
 * Timeline overlay: outlines, in amber, how everything that changed since the
 * checkpoint under review used to be (and what was deleted since), without
 * moving the cameras.
 */
export function showReviewChanges(): void {
  const r = S.reviewing.value;
  const diff = reviewDiff();
  if (!r || !diff) return;
  const brushes = new Set<string>();
  const entities = new Set<string>(diff.removed.map((e) => e.id));
  for (const c of diff.changed) for (const p of [...c.removedPrimitives, ...c.changedPrimitives]) brushes.add(p.id);
  viewer.setHighlight("history", brushes.size + entities.size ? outlineFor(r.map, { entities, brushes }, S.entityDefs.value) : null, 0xffc93c);
}

/** Puts back only what one person changed since the checkpoint under review (one undo step). */
export function revertPerson(ids: Set<string>): void {
  const r = S.reviewing.value;
  if (!r) return;
  restoring((doc) => restoreAll(doc, r.map, undefined, (id) => ids.has(id)));
}

function boundsOfSegments(segments: Float32Array): Bounds | null {
  if (segments.length < 3) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < segments.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, segments[i + k]!);
      max[k] = Math.max(max[k]!, segments[i + k]!);
    }
  }
  return { min, max };
}

/** Outlines something in amber and moves the cameras to it. `from` says which copy of the map to draw from. */
export function showHistoryItem(from: MapDoc, sel: Selection): void {
  const segments = outlineFor(from, sel, S.entityDefs.value);
  viewer.setHighlight("history", segments, 0xffc93c);
  const b = boundsOfSegments(segments);
  if (b) viewer.focusOn(b);
}

/** Runs a restore as its own undo step. */
export function restoring(action: (doc: import("yjs").Doc) => void): void {
  const session = S.session.value;
  if (!session || !S.canEdit.value) return;
  session.undo.stopCapturing();
  action(session.doc);
  session.undo.stopCapturing();
}

export async function restoreEverything(): Promise<void> {
  const session = S.session.value;
  const target = S.reviewing.value;
  if (!session || !target || !S.canEdit.value) return;
  try {
    // A safety net, in case this restore was a mistake.
    await session.createCheckpoint(`Before restoring “${target.info.label}”`.slice(0, 60));
  } catch (e) {
    S.notify("error", `Could not save a safety checkpoint, so nothing was restored: ${errorText(e)}`);
    return;
  }
  restoring((doc) => {
    restoreAll(doc, target.map);
    const current = session.textureEntries();
    for (const [name, entry] of Object.entries(target.textures)) {
      if (current.get(name)?.hash !== entry.hash) setTextureEntry(doc, name, entry);
    }
  });
  await refreshCheckpoints();
  S.notify("info", `Restored “${target.info.label}”. A checkpoint of the previous state was saved.`);
}

export async function saveCheckpoint(label: string): Promise<boolean> {
  const session = S.session.value;
  if (!session || !S.canEdit.value) return false;
  try {
    await session.createCheckpoint(label.trim());
    await refreshCheckpoints();
    S.notify("info", label.trim() ? `Saved checkpoint “${label.trim()}”.` : "Saved a checkpoint.");
    return true;
  } catch (e) {
    S.notify("error", errorText(e));
    return false;
  }
}

export async function deleteCheckpoint(id: string): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    await session.deleteCheckpoint(id);
    closeReview();
    await refreshCheckpoints();
  } catch (e) {
    S.notify("error", errorText(e));
  }
}

export function downloadCheckpoint(): void {
  const r = S.reviewing.value;
  if (r) download(`${fileSafe(r.info.label || "checkpoint")}.map`, serializeMap(r.map));
}

// ---------------------------------------------------------------------------
// Public map (owner)
// ---------------------------------------------------------------------------

export const ownerKeyFor = (roomId: string): string | undefined => {
  try {
    return localStorage.getItem(`gullymop.owner.${roomId}`) ?? undefined;
  } catch {
    return undefined;
  }
};

/** Takes a picture of your 3D view for the map's card in Public maps. */
export async function updatePublicPicture(quiet = false): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    // The whole map, without your selection outline.
    const bounds = S.built.value?.bounds ?? undefined;
    viewer.setHighlight("self", new Float32Array(0), SELECTION_COLOR, "self");
    const picture = await viewer.capture3D(480, 270, bounds);
    updateHighlights();
    if (!picture) return;
    await setPublicThumbnail(session.roomId, ownerKeyFor(session.roomId), picture);
    if (!quiet) S.notify("info", "The map's picture now shows your 3D view.");
  } catch (e) {
    S.notify("error", errorText(e));
  }
}

export async function savePublicMap(on: boolean, license: string, author: string, tags: string[] = []): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    session.room = (
      await setPublicMap(session.roomId, ownerKeyFor(session.roomId), {
        enabled: on,
        ...(on ? { license, author: author.trim(), tags } : {}),
      })
    ).room;
    S.roomInfo.value = session.room;
    S.notify("info", on ? "Your map is now listed in Public maps." : "Your map is no longer public.");
    if (on) await updatePublicPicture(true);
  } catch (e) {
    S.notify("error", errorText(e));
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

export async function boot(): Promise<void> {
  try {
    S.serverConfig.value = await getServerConfig();
  } catch {
    /* no server: viewer-only mode */
  }
  adminMe().then(
    () => (S.isAdmin.value = true),
    () => undefined,
  );
  void refreshRoomList();
  setInterval(() => {
    if (S.mode.value === "lobby") void refreshRoomList();
  }, 5000);
  setInterval(() => void refreshRoomInfo(), 30_000);
  setInterval(() => {
    if (S.session.value) void refreshCheckpoints();
  }, 30_000);

  const m = /#room=([A-Za-z0-9]+)/.exec(location.hash);
  if (m) await joinRoomById(m[1]!, undefined);
  else if (S.mode.value === "joining") S.mode.value = "lobby";

  // Pasting a room link into a tab that is already open joins that room.
  window.addEventListener("hashchange", () => {
    const id = /#room=([A-Za-z0-9]+)/.exec(location.hash)?.[1];
    if (id && id !== S.session.value?.roomId) void joinRoomById(id, undefined);
  });
  if (new URLSearchParams(location.search).has("demo")) void loadDemo();
}

/** Whether you may delete chat messages here (the room's owner, or an admin). */
export const canModerate = (): boolean => {
  const session = S.session.value;
  return !!session && (ownerKeyFor(session.roomId) !== undefined || S.isAdmin.value);
};

export async function deleteChat(id: string): Promise<void> {
  const session = S.session.value;
  if (!session) return;
  try {
    await deleteChatMessage(session.roomId, id, ownerKeyFor(session.roomId));
  } catch (e) {
    S.notify("error", (e as Error).message);
  }
}

/** Hides (or shows again) one person's chat messages, just for you. */
export function toggleMute(clientId: string): void {
  const next = new Set(S.mutedPeople.value);
  if (next.has(clientId)) next.delete(clientId);
  else next.add(clientId);
  S.mutedPeople.value = next;
  S.persist("mutedPeople", [...next]);
}
