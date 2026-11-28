import "./style.css";
import {
  addBrush,
  deleteBrushes,
  deleteEntities,
  moveBrushes,
  moveEntities,
  diffAgainst,
  isEmptyDiff,
  restoreAll,
  restoreEntities,
  restorePrimitives,
  restoreProperties,
  setProperty,
  setTextureEntry,
  setTexture,
  type HistoryDiff,
} from "@gullymop/doc";
import {
  createBoxBrush,
  getProperty,
  indexEntities,
  loadFgd,
  parseGameConfig,
  parseMap,
  serializeMap,
  supportedMapFormats,
  type EntityDef,
  type EntityIndex,
  type GameConfig,
  type MapDoc,
  type Vec3,
} from "@gullymop/mapcore";
import {
  ApiError,
  adminMe,
  adminPin,
  createRoom,
  fetchPublicTexture,
  getPublicMap,
  getRoom,
  getServerConfig,
  listPublicMaps,
  listRooms,
  setPublicMap,
  type CheckpointSummary,
  type License,
  type PublicMapSummary,
  type RoomSummary,
} from "./api";
import { createDemoMap } from "./demo";
import {
  emptySelection,
  isEmpty,
  movableIds,
  outlineFor,
  pruneSelection,
  selectionTarget,
  type Selection,
} from "./selection";
import { Session, colorFor, type ChatMessage } from "./session";
import { buildScene, collectTextureNames, type BuiltScene } from "./meshbuild";
import { TextureLibrary } from "./textures";
import { MapViewer } from "./viewer";
import {
  VirtualFs,
  basename,
  dirname,
  entriesFromDataTransfer,
  entriesFromFileList,
  joinPath,
  type VFile,
} from "./vfs";

type Level = "info" | "warn" | "error";
interface Msg {
  level: Level;
  text: string;
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const vfs = new VirtualFs();
const textures = new TextureLibrary();
const viewer = new MapViewer($("viewport"));

let config: GameConfig | undefined;
let entityDefs: EntityIndex | undefined;
let fgdClassCount = 0;
let resourceMessages: Msg[] = [];
let mapMessages: Msg[] = [];
let selectedMap: string | undefined;
let demoMode = false;
let currentDoc: MapDoc | undefined;
let built: BuiltScene | undefined;
let textureStats = { used: 0, found: 0 };
let hiddenLayers = new Set<string>();
let runToken = 0;
let session: Session | undefined;
let selection: Selection = emptySelection();
let idleDays = 7;
let isAdmin = false;
/** Looking at a map on this computer, outside any room. */
let localMode = false;
/** A room link in the address is being joined, so the lobby should not flash up. */
let bootJoin = /#room=[A-Za-z0-9]+/.test(location.hash);
let pendingFocusRoom: string | undefined;
let licenses: License[] = [];
/** A public map being looked at (read only), outside any room. */
let publicView: { map: PublicMapSummary; doc: MapDoc } | undefined;
let rebuildQueued = false;
let rebuilding = false;
let firstRoomBuild = true;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

async function refreshResources(): Promise<void> {
  resourceMessages = [];
  config = undefined;
  entityDefs = undefined;
  fgdClassCount = 0;
  textures.setFiles(vfs.entries());

  const cfgPath = vfs.find(/(^|\/)gameconfig\.cfg$/i)[0];
  const fgdPaths: string[] = [];
  if (cfgPath) {
    try {
      config = parseGameConfig(await vfs.readText(cfgPath));
    } catch (e) {
      resourceMessages.push({ level: "error", text: `${cfgPath}: ${errorText(e)}` });
    }
    for (const def of config?.entities.definitions ?? []) {
      if (!/\.fgd$/i.test(def)) {
        resourceMessages.push({ level: "warn", text: `Skipped ${def}: only .fgd entity files are supported so far.` });
        continue;
      }
      const full = joinPath(dirname(cfgPath), def);
      const found = vfs.has(full)
        ? full
        : vfs.find(new RegExp(`(^|/)${escapeRegExp(basename(def))}$`, "i"))[0];
      if (found) fgdPaths.push(found);
      else resourceMessages.push({ level: "warn", text: `Entity file ${def} not found in the loaded files.` });
    }
  }
  if (fgdPaths.length === 0) fgdPaths.push(...vfs.find(/\.fgd$/i));

  const defs: EntityDef[] = [];
  const reader = async (path: string): Promise<string> => {
    if (!vfs.has(path)) {
      resourceMessages.push({ level: "warn", text: `Included file not found: ${path}` });
      return "";
    }
    return vfs.readText(path);
  };
  for (const path of fgdPaths) {
    try {
      defs.push(...(await loadFgd(path, reader)).entities);
    } catch (e) {
      resourceMessages.push({ level: "error", text: `${path}: ${errorText(e)}` });
    }
  }
  fgdClassCount = defs.length;
  entityDefs = defs.length > 0 ? indexEntities(defs) : undefined;
}

function parseDefaultColor(text: string | undefined): [number, number, number] | undefined {
  const n = text?.trim().split(/\s+/).map(Number);
  return n && n.length >= 3 && n.slice(0, 3).every(Number.isFinite) ? [n[0]!, n[1]!, n[2]!] : undefined;
}

async function refreshMap(): Promise<void> {
  const token = ++runToken;
  mapMessages = [];
  let doc: MapDoc | undefined;

  if (session) {
    doc = session.ready ? session.mapDoc() : undefined;
  } else if (publicView) {
    doc = publicView.doc;
  } else if (demoMode) {
    doc = createDemoMap();
  } else if (selectedMap) {
    try {
      doc = parseMap(await vfs.readText(selectedMap));
    } catch (e) {
      mapMessages.push({ level: "error", text: `${selectedMap}: ${errorText(e)}` });
    }
  }
  if (token !== runToken) return;

  if (!doc) {
    currentDoc = undefined;
    built = undefined;
    viewer.clear();
    render();
    return;
  }

  textures.reset();
  textures.useRealTextures = $<HTMLInputElement>("opt-textures").checked;
  const names = collectTextureNames(doc);
  const { found, missing } = await textures.load(names);
  if (token !== runToken) return;

  if (textures.useRealTextures && names.length > 0) {
    if (textures.imageCount === 0 && textures.remoteCount === 0) {
      mapMessages.push({
        level: "info",
        text: "No texture images loaded, so faces show their texture name. Open a folder that contains your textures.",
      });
    } else if (missing.length > 0) {
      const sample = missing.slice(0, 5).join(", ");
      mapMessages.push({
        level: "warn",
        text: `${missing.length} of ${names.length} textures not found (shown as placeholders): ${sample}${missing.length > 5 ? ", …" : ""}`,
      });
    }
  }
  textureStats = { used: names.length, found };

  if (config) {
    const supported = supportedMapFormats(config);
    if (supported.length > 0 && !supported.includes(doc.format)) {
      mapMessages.push({
        level: "warn",
        text: `This map is ${doc.format} format, but ${config.name} lists ${config.fileFormats.map((f) => f.format).join(", ")}.`,
      });
    }
  }

  applyDoc(doc, session !== undefined && !firstRoomBuild);
  if (session) firstRoomBuild = false;
}

function applyDoc(doc: MapDoc, keepCamera: boolean): void {
  currentDoc = doc;
  const color = parseDefaultColor(config?.entities.defaultColor);
  const previousLayers = new Set(built?.layers.map((l) => l.id) ?? []);
  built = buildScene({
    doc,
    sizeOf: textures.sizeOf,
    ...(entityDefs ? { entityDefs } : {}),
    ...(color ? { defaultColor: color } : {}),
  });
  if (!keepCamera && built.stats.opaquePrimitives > 0) {
    mapMessages.push({
      level: "info",
      text: `${built.stats.opaquePrimitives} patch or brush-primitive object(s) are kept in the file but not drawn yet.`,
    });
  }
  if (keepCamera) {
    for (const l of built.layers) if (!previousLayers.has(l.id) && l.hidden) hiddenLayers.add(l.id);
  } else {
    hiddenLayers = new Set(built.layers.filter((l) => l.hidden).map((l) => l.id));
  }
  viewer.setContent(built, textures, hiddenLayers, { keepCamera });
  viewer.setWireframe($<HTMLInputElement>("opt-wire").checked);
  if (!keepCamera) setupCutSlider();
  selection = pruneSelection(doc, selection);
  updateHighlights();
  render();
}

/** The slider runs from the map's lowest to highest point; the top means "show all". */
function setupCutSlider(): void {
  const slider = $<HTMLInputElement>("cut");
  const bounds = built?.bounds;
  if (!bounds) {
    slider.disabled = true;
    viewer.setCutHeight(null);
    $("cut-label").textContent = "";
    return;
  }
  slider.disabled = false;
  slider.min = String(Math.floor(bounds.min[2]));
  slider.max = String(Math.ceil(bounds.max[2]));
  slider.step = "1";
  slider.value = slider.max;
  applyCut();
}

function applyCut(): void {
  const slider = $<HTMLInputElement>("cut");
  const z = Number(slider.value);
  const all = z >= Number(slider.max);
  viewer.setCutHeight(all ? null : z);
  $("cut-label").textContent = all ? "showing everything" : `hiding everything above z = ${z}`;
}

async function addEntries(entries: VFile[]): Promise<void> {
  if (entries.length === 0) return;
  const had = new Set(vfs.find(/\.map$/i).map((p) => p.toLowerCase()));
  vfs.add(entries);
  demoMode = false;
  if (!session) {
    clearPublicView();
    localMode = true;
    updateView();
  }
  const maps = vfs.find(/\.map$/i);
  const fresh = maps.filter((m) => !had.has(m.toLowerCase()));
  if (fresh.length > 0) selectedMap = fresh[0];
  else if (!selectedMap || !maps.includes(selectedMap)) selectedMap = maps[0];
  await refreshResources();
  await refreshMap();
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

function li(className: string, ...children: Array<string | Node>): HTMLLIElement {
  const item = document.createElement("li");
  if (className) item.className = className;
  item.append(...children);
  return item;
}

function span(className: string, text: string): HTMLSpanElement {
  const s = document.createElement("span");
  s.className = className;
  s.textContent = text;
  return s;
}

const entityFocusCounters = new Map<string, number>();

function render(): void {
  // Messages
  const messages = $("messages");
  messages.replaceChildren(
    ...[...resourceMessages, ...mapMessages].map((m) => {
      const d = document.createElement("div");
      d.className = `msg ${m.level}`;
      d.textContent = m.text;
      return d;
    }),
  );

  // Map picker
  const select = $<HTMLSelectElement>("map-select");
  const maps = vfs.find(/\.map$/i);
  select.replaceChildren(
    ...maps.map((m) => {
      const o = document.createElement("option");
      o.value = m;
      o.textContent = m;
      o.selected = m === selectedMap;
      return o;
    }),
  );
  select.disabled = maps.length === 0;
  if (demoMode || session || publicView) {
    const o = document.createElement("option");
    o.textContent = session ? `(room: ${session.room.name})` : publicView ? `(public: ${publicView.map.name})` : "(demo map)";
    select.replaceChildren(o);
  }

  $("empty").classList.toggle("hidden", built !== undefined);

  // Info
  const info = $("info");
  info.replaceChildren();
  const row = (label: string, value: string): void => {
    info.append(span("", label), Object.assign(document.createElement("b"), { textContent: value }));
  };
  if (built && currentDoc) {
    const s = built.stats;
    row("Format", currentDoc.format === "valve" ? "Valve 220" : "Standard");
    row("Entities", String(s.entities));
    row("Brushes", `${s.brushes}${s.invalidBrushes ? ` (${s.invalidBrushes} invalid)` : ""}`);
    row("Faces", String(s.faces));
    row("Triangles", String(s.triangles));
    row("Textures", `${textureStats.found} of ${textureStats.used} found`);
  }
  if (config) row("Game", config.name);
  if (fgdClassCount > 0) row("Entity classes", String(fgdClassCount));

  // Layers
  const layers = $("layers");
  layers.replaceChildren();
  for (const layer of built?.layers ?? []) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !hiddenLayers.has(layer.id);
    box.addEventListener("change", () => {
      if (box.checked) hiddenLayers.delete(layer.id);
      else hiddenLayers.add(layer.id);
      viewer.setLayerVisible(layer.id, box.checked);
    });
    const label = document.createElement("label");
    label.append(box, " ", span("name", layer.name));
    if (layer.locked) label.append(" ", span("sub", "locked"));
    layers.append(li("", label));
  }

  // Problems
  const problems = $("problems");
  problems.replaceChildren();
  $("problem-count").textContent = built ? `(${built.problems.length})` : "";
  if (built && built.problems.length === 0) {
    problems.append(li("empty", "No problems found"));
  }
  for (const p of built?.problems ?? []) {
    const item = li(
      `bad${p.center ? " clickable" : ""}`,
      span("name", `${p.classname} #${p.entityIndex}, brush ${p.primitiveIndex}`),
      span("sub", p.codes.join(", ")),
    );
    item.title = p.messages.join("\n");
    if (p.center) {
      const center = p.center;
      item.addEventListener("click", () => viewer.focusOn(center));
    }
    problems.append(item);
  }

  // Entities
  const entities = $("entities");
  entities.replaceChildren();
  if (built && currentDoc) {
    const byClass = new Map<string, number[]>();
    currentDoc.entities.forEach((e, i) => {
      const type = e.properties.find(([k]) => k === "_tb_type")?.[1];
      if (type === "_tb_layer" || type === "_tb_group") return;
      const name = e.properties.find(([k]) => k === "classname")?.[1] ?? "(no classname)";
      const list = byClass.get(name) ?? [];
      list.push(i);
      byClass.set(name, list);
    });
    for (const [name, indices] of [...byClass].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
      const item = li("clickable", span("name", name), span("sub", `×${indices.length}`));
      item.addEventListener("click", () => {
        const n = entityFocusCounters.get(name) ?? 0;
        entityFocusCounters.set(name, n + 1);
        const bounds = built?.entityBounds.get(indices[n % indices.length]!);
        if (bounds) viewer.focusOn(bounds);
      });
      entities.append(item);
    }
  }
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------

$("open-folder").addEventListener("click", () => $<HTMLInputElement>("folder-input").click());
$("open-files").addEventListener("click", () => $<HTMLInputElement>("files-input").click());
for (const id of ["folder-input", "files-input"]) {
  const input = $<HTMLInputElement>(id);
  input.addEventListener("change", async () => {
    if (input.files) await addEntries(entriesFromFileList(input.files));
    input.value = "";
  });
}

async function loadDemo(): Promise<void> {
  if (!session) {
    clearPublicView();
    localMode = true;
    updateView();
  }
  demoMode = true;
  selectedMap = undefined;
  await refreshMap();
}
$("demo").addEventListener("click", () => void loadDemo());

$<HTMLSelectElement>("map-select").addEventListener("change", async (e) => {
  if (!session) clearPublicView();
  selectedMap = (e.target as HTMLSelectElement).value;
  demoMode = false;
  await refreshMap();
});
$("opt-textures").addEventListener("change", () => void refreshMap());
$("opt-wire").addEventListener("change", (e) => viewer.setWireframe((e.target as HTMLInputElement).checked));
$("cut").addEventListener("input", applyCut);
$("frame").addEventListener("click", () => viewer.frameBounds(built?.bounds ?? null));

let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  e.preventDefault();
  dragDepth++;
  document.body.classList.add("dragging");
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) document.body.classList.remove("dragging");
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove("dragging");
  if (e.dataTransfer) await addEntries(await entriesFromDataTransfer(e.dataTransfer));
});


// ---------------------------------------------------------------------------
// Rooms and editing
// ---------------------------------------------------------------------------

const GRID = 8;
const nameInput = $<HTMLInputElement>("user-name");
nameInput.value = localStorage.getItem("gullymop.name") ?? "";
nameInput.addEventListener("change", () => localStorage.setItem("gullymop.name", nameInput.value.trim()));
const displayName = (): string => nameInput.value.trim() || "Guest";

function canEdit(): boolean {
  return session !== undefined && session.role === "editor" && session.ready;
}

/** Rebuilds the view from the shared document, at most once per frame, never overlapping. */
function queueRebuild(): void {
  if (!session) return;
  rebuildQueued = true;
  if (rebuilding) return;
  void (async () => {
    rebuilding = true;
    try {
      while (rebuildQueued && session) {
        rebuildQueued = false;
        if (!session.ready) continue;
        const doc = session.mapDoc();
        textures.useRealTextures = $<HTMLInputElement>("opt-textures").checked;
        const names = collectTextureNames(doc);
        const { found } = await textures.load(names);
        if (!session) break;
        textureStats = { used: names.length, found: textureStats.found + found };
        applyDoc(doc, !firstRoomBuild);
        if (firstRoomBuild) {
          firstRoomBuild = false;
          viewer.resendCamera();
        }
        updatePeers();
        renderInspector();
        if (reviewing) renderReview();
      }
    } finally {
      rebuilding = false;
    }
  })();
}

function setSelection(next: Selection): void {
  selection = next;
  updateHighlights();
  session?.setSelection([...selection.entities], [...selection.brushes]);
  renderInspector();
}

function updateHighlights(): void {
  if (!currentDoc) return;
  const segments = outlineFor(currentDoc, selection, entityDefs);
  viewer.setHighlight("self", segments, 0xffffff);
  updatePeers();
}

const peerHighlightKeys = new Set<string>();
function updatePeers(): void {
  const peers = session?.peers() ?? [];
  viewer.setGhosts(
    peers
      .filter((p) => p.camera)
      .map((p) => ({
        id: p.clientId,
        name: p.name,
        color: p.color,
        position: p.camera!.position,
        direction: p.camera!.direction,
      })),
  );
  const live = new Set<string>();
  for (const p of peers) {
    const key = `peer:${p.clientId}`;
    live.add(key);
    if (currentDoc && p.selection) {
      const sel: Selection = {
        entities: new Set(p.selection.entities),
        brushes: new Set(p.selection.brushes),
      };
      viewer.setHighlight(key, outlineFor(currentDoc, sel, entityDefs), p.color);
    } else {
      viewer.setHighlight(key, null, p.color);
    }
  }
  for (const key of peerHighlightKeys) if (!live.has(key)) viewer.setHighlight(key, null, 0);
  peerHighlightKeys.clear();
  for (const key of live) peerHighlightKeys.add(key);

  const list = $("peers");
  const me = session?.user;
  const rows: HTMLLIElement[] = [];
  if (me && session) {
    rows.push(peerRow(me.color, `${me.name} (you)`, session.role === "spectator" ? "watching" : ""));
  }
  for (const p of peers) rows.push(peerRow(p.color, p.name, ""));
  list.replaceChildren(...rows);
}

function peerRow(color: string, name: string, note: string): HTMLLIElement {
  const dot = span("peer-dot", "");
  dot.style.background = color;
  const item = li("", dot, span("name", name));
  if (note) item.append(" ", span("sub", note));
  return item;
}

function appendChat(messages: ChatMessage[]): void {
  const log = $("chat-log");
  const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 24;
  for (const m of messages) {
    const who = span("who", m.name);
    who.style.color = colorFor(m.clientId);
    const item = li("", who, document.createTextNode(m.text));
    item.title = new Date(m.at).toLocaleTimeString();
    log.append(item);
  }
  while (log.childElementCount > 200) log.firstElementChild?.remove();
  if (stick) log.scrollTop = log.scrollHeight;
}

$("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>("chat-input");
  const text = input.value.trim();
  if (!text || !session) return;
  if (session.sendChat(text)) input.value = "";
  else appendChat([{ id: `local-${Date.now()}`, at: Date.now(), clientId: "", name: "(offline)", text: "Not sent: reconnecting…" }]);
});

function renderRoomStatus(): void {
  const inRoom = session !== undefined;
  $("inroom").classList.toggle("hidden", !inRoom);
  updateView();
  if (!session) return;
  const state =
    session.state === "connected" ? (session.ready ? "connected" : "loading…") : session.state === "connecting" ? "connecting…" : "offline — reconnecting";
  $("room-title").textContent = `${session.room.name}  ·  ${session.role === "editor" ? "editing" : "spectating"}`;
  $("room-status").textContent = state;
  $("expiry-note").textContent = session.room.pinned
    ? "This room is persisted and will not expire. You can still download the .map any time."
    : `Rooms are temporary and expire after ${idleDays} days without activity. Download the .map often and take your latest version when you leave.`;
  $("persist-row").classList.toggle("hidden", !isAdmin);
  $<HTMLInputElement>("persist").checked = session.room.pinned;
  for (const id of ["add-box", "undo", "redo", "delete-sel"]) {
    ($(id) as HTMLButtonElement).disabled = !canEdit();
  }
  renderTextureList();
  renderCheckpointList();
  renderPublicPanel();
}

async function joinRoomById(id: string, password: string | undefined, spectate = false): Promise<void> {
  if (session) leaveRoom();
  try {
    const joined = await Session.join(id, { name: displayName(), ...(password ? { password } : {}), spectate });
    session = joined;
    firstRoomBuild = true;
    selection = emptySelection();
    textureStats = { used: 0, found: 0 };
    demoMode = false;
    joined.onDoc = queueRebuild;
    joined.onPeers = updatePeers;
    joined.onState = renderRoomStatus;
    $("chat-log").replaceChildren();
    joined.onChat = appendChat;
    joined.onTextures = syncRemoteTextures;
    reviewing = undefined;
    checkpoints = [];
    renderCheckpointList();
    $("cp-review").classList.add("hidden");
    void refreshCheckpoints();
    textures.reset();
    syncRemoteTextures();
    viewer.onCameraChange = (pos, dir) => session?.setCamera(pos, dir);
    history.replaceState(null, "", `#room=${id}`);
    renderRoomStatus();
    updatePeers();
    if (joined.ready) queueRebuild();
    render();
  } catch (e) {
    const text = e instanceof ApiError ? e.message : errorText(e);
    if (e instanceof ApiError && e.status === 401 && !password) {
      pendingFocusRoom = id;
      showLobbyMessage("That room needs a password. Enter it on the room's card below.");
    } else {
      showLobbyMessage(text);
    }
  } finally {
    bootJoin = false;
    updateView();
    void refreshRoomList();
  }
}

function showLobbyMessage(text: string): void {
  const box = $("lobby-msg");
  box.textContent = text;
  box.classList.toggle("hidden", text === "");
  if (lobbyVisible()) return;
  mapMessages = [{ level: "error", text }];
  render();
}

function lobbyVisible(): boolean {
  return !session && !localMode && !bootJoin;
}

let lobbyTimer: ReturnType<typeof setInterval> | undefined;

/** Shows the lobby page, or the editor, depending on where the user is. */
function updateView(): void {
  const lobby = lobbyVisible();
  $("lobby-page").classList.toggle("hidden", !lobby);
  $("back-lobby").classList.toggle("hidden", !(localMode && !session));
  const canShareLocal = localMode && !session && (!publicView || licenseOf(publicView.map.license)?.download === true);
  $("local-share").classList.toggle("hidden", !canShareLocal);
  $("local-share-hint").textContent = publicView
    ? "Want to build on this map? Start your own room with a copy of it."
    : "You are looking at a map on your own computer. Nobody else can see it.";
  if (lobby && !lobbyTimer) {
    lobbyTimer = setInterval(() => void refreshRoomList(), 5000);
  } else if (!lobby && lobbyTimer) {
    clearInterval(lobbyTimer);
    lobbyTimer = undefined;
  }
}

function leaveRoom(): void {
  if (!session) return;
  session.leave();
  session = undefined;
  reviewing = undefined;
  viewer.setHighlight("history", null, 0);
  textures.clearRemote();
  textures.reset();
  viewer.onCameraChange = undefined;
  viewer.setGhosts([]);
  for (const key of ["self", ...peerHighlightKeys]) viewer.setHighlight(key, null, 0);
  peerHighlightKeys.clear();
  selection = emptySelection();
  built = undefined;
  currentDoc = undefined;
  viewer.clear();
  history.replaceState(null, "", location.pathname + location.search);
  localMode = false;
  showLobbyMessage("");
  renderRoomStatus();
  renderInspector();
  void refreshMap();
}

async function refreshRoomList(): Promise<void> {
  const list = $("room-list");
  // Do not rebuild the cards while someone is typing a password into one.
  if (list.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
  void refreshPublicList();
  try {
    const { rooms } = await listRooms();
    list.replaceChildren(
      ...(rooms.length === 0
        ? [li("room-empty", "No open rooms yet. Create the first one!")]
        : rooms.map(roomCard)),
    );
    if (pendingFocusRoom && lobbyVisible()) {
      const input = list.querySelector<HTMLInputElement>(`li[data-room="${pendingFocusRoom}"] input`);
      input?.focus();
      pendingFocusRoom = undefined;
    }
  } catch (e) {
    list.replaceChildren(li("room-empty", `Could not load rooms: ${errorText(e)}`));
  }
}

const licenseOf = (id: string): License | undefined => licenses.find((l) => l.id === id);

async function refreshPublicList(): Promise<void> {
  const list = $("public-list");
  try {
    const { maps } = await listPublicMaps();
    list.replaceChildren(
      ...(maps.length === 0 ? [li("room-empty", "No public maps yet.")] : maps.map(publicCard)),
    );
  } catch {
    list.replaceChildren(li("room-empty", "Could not load public maps."));
  }
}

function publicCard(m: PublicMapSummary): HTMLLIElement {
  const license = licenseOf(m.license);
  const card = li("room-card");
  card.dataset["public"] = m.id;
  const head = document.createElement("div");
  head.className = "top";
  head.append(span("title", m.name), span("badge", license?.label ?? m.license));
  const meta = [
    m.author ? `by ${m.author}` : "",
    m.format === "valve" ? "Valve 220" : "Standard",
    `${m.brushes} brushes, ${m.entities} entities${m.textures ? `, ${m.textures} textures` : ""}`,
    `active ${timeAgo(m.lastActivity)}`,
    m.expiresAt === null ? "never expires" : daysFrom(m.expiresAt),
  ].filter(Boolean);
  const actions = document.createElement("div");
  actions.className = "actions";
  const view = Object.assign(document.createElement("button"), { textContent: "View", className: "primary small" });
  view.title = "Look around the map right now, read only";
  view.addEventListener("click", () => void viewPublicMap(m.id));
  actions.append(view);
  if (license?.download) {
    const dl = Object.assign(document.createElement("a"), {
      href: `/api/public/${m.id}/download`,
      textContent: "Download .map",
      className: "button small",
    });
    dl.setAttribute("download", "");
    actions.append(dl);
  }
  const join = Object.assign(document.createElement("button"), { textContent: "Join room", className: "small" });
  join.title = m.hasPassword ? "This room needs a password; find it in Open rooms above" : "Join the room that is building this map";
  join.disabled = m.hasPassword;
  join.addEventListener("click", () => void joinRoomById(m.id, undefined));
  actions.append(join);
  card.append(head, span("meta", meta.join(" · ")), actions);
  return card;
}

async function viewPublicMap(id: string): Promise<void> {
  try {
    const data = await getPublicMap(id);
    publicView = { map: data.map, doc: data.doc };
    demoMode = false;
    selectedMap = undefined;
    localMode = true;
    textures.reset();
    textures.setRemote(new Map(Object.entries(data.textures)), (hash) => fetchPublicTexture(id, hash));
    showLobbyMessage("");
    updateView();
    renderPublicBanner();
    await refreshMap();
  } catch (e) {
    showLobbyMessage(e instanceof ApiError ? e.message : errorText(e));
    void refreshRoomList();
  }
}

function clearPublicView(): void {
  if (!publicView) return;
  publicView = undefined;
  textures.clearRemote();
  textures.reset();
  renderPublicBanner();
}

function renderPublicBanner(): void {
  const box = $("public-banner");
  if (!publicView) {
    box.classList.add("hidden");
    box.replaceChildren();
    return;
  }
  const { map } = publicView;
  const license = licenseOf(map.license);
  const title = span("t", `${map.name}${map.author ? ` · by ${map.author}` : ""}`);
  const licenseLine = document.createElement("div");
  licenseLine.className = "hint";
  if (license?.url) {
    licenseLine.append("License: ", Object.assign(document.createElement("a"), { href: license.url, textContent: license.label, target: "_blank", rel: "noopener" }));
  } else {
    licenseLine.textContent = `License: ${license?.label ?? map.license}`;
  }
  const note = span("hint", "A snapshot of a public map, read only. It will not update; go back and view it again to refresh.");
  box.replaceChildren(title, licenseLine, note);
  if (license?.download) {
    const dl = Object.assign(document.createElement("a"), {
      href: `/api/public/${map.id}/download`,
      textContent: "Download .map",
      className: "button small",
    });
    dl.setAttribute("download", "");
    box.append(dl);
  }
  box.classList.remove("hidden");
}

const daysFrom = (ms: number): string => {
  const days = Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000));
  return days <= 1 ? "expires within a day" : `expires in ${days} days`;
};

function roomCard(room: RoomSummary): HTMLLIElement {
  const full = room.editors >= room.maxEditors;
  const badges = [room.pinned ? "📌 persisted" : "", room.hasPassword ? "🔒 password" : ""].filter(Boolean);
  const meta = [
    `${room.editors}/${room.maxEditors} editing${room.spectators ? ` · ${room.spectators} watching` : ""}`,
    room.format === "valve" ? "Valve 220" : "Standard",
    `active ${timeAgo(room.lastActivity)}`,
    room.expiresAt === null ? "never expires" : daysFrom(room.expiresAt),
  ];
  const top = li("room-card");
  top.dataset["room"] = room.id;
  const head = document.createElement("div");
  head.className = "top";
  head.append(span("title", room.name), ...badges.map((b) => span("badge", b)));
  const info = span("meta", meta.join(" · "));

  const actions = document.createElement("div");
  actions.className = "actions";
  const password = Object.assign(document.createElement("input"), {
    type: "password",
    placeholder: "Password",
    autocomplete: "off",
  });
  const join = (spectate: boolean): void => void joinRoomById(room.id, password.value || undefined, spectate);
  password.addEventListener("keydown", (e) => {
    if (e.key === "Enter") join(full);
  });
  const main = Object.assign(document.createElement("button"), {
    textContent: full ? "Join as spectator" : "Join",
    className: "primary small",
  });
  main.addEventListener("click", () => join(full));
  const watch = Object.assign(document.createElement("button"), {
    textContent: "Watch",
    className: "small",
    title: "Look around without taking an editor seat",
  });
  watch.addEventListener("click", () => join(true));
  if (room.hasPassword) actions.append(password);
  actions.append(main);
  if (!full) actions.append(watch);

  top.append(head, info, actions);
  return top;
}

async function refreshRoomInfo(): Promise<void> {
  if (!session) return;
  try {
    session.room = (await getRoom(session.roomId)).room;
    renderRoomStatus();
  } catch {
    /* the room may have just been deleted */
  }
}
setInterval(() => void refreshRoomInfo(), 30_000);

$("persist").addEventListener("change", async (e) => {
  if (!session) return;
  const box = e.target as HTMLInputElement;
  try {
    session.room = (await adminPin(session.roomId, box.checked)).room;
  } catch (err) {
    notify("error", err instanceof ApiError ? err.message : errorText(err));
  }
  renderRoomStatus();
  void refreshRoomList();
});

$("rooms-refresh").addEventListener("click", () => void refreshRoomList());
$("room-start").addEventListener("change", (e) => {
  $("room-map-file").classList.toggle("hidden", (e.target as HTMLSelectElement).value !== "file");
});

interface NewRoom {
  name?: string;
  password?: string;
  maxEditors?: number;
  listed?: boolean;
  mapText?: string;
}

/** Creates a room on the server and joins it. */
async function startRoom(input: NewRoom): Promise<void> {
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

$("room-create").addEventListener("click", async () => {
  const button = $<HTMLButtonElement>("room-create");
  button.disabled = true;
  showLobbyMessage("");
  try {
    const max = Number($<HTMLInputElement>("room-max").value);
    let mapText: string | undefined;
    if ($<HTMLSelectElement>("room-start").value === "file") {
      const file = $<HTMLInputElement>("room-map-file").files?.[0];
      if (!file) throw new Error("Choose a .map file to start from, or pick the blank starter map.");
      mapText = await file.text();
    }
    await startRoom({
      name: $<HTMLInputElement>("room-name").value,
      password: $<HTMLInputElement>("room-password").value,
      ...(Number.isFinite(max) && max > 0 ? { maxEditors: max } : {}),
      ...(!$<HTMLInputElement>("room-listed").checked && !$("listed-row").classList.contains("hidden") ? { listed: false } : {}),
      ...(mapText ? { mapText } : {}),
    });
  } catch (e) {
    showLobbyMessage(e instanceof ApiError ? e.message : errorText(e));
  } finally {
    button.disabled = false;
  }
});

$("share-local").addEventListener("click", async () => {
  if (!currentDoc || session) {
    notify("info", "Open a map first, then start a room with it.");
    return;
  }
  const button = $<HTMLButtonElement>("share-local");
  button.disabled = true;
  try {
    await startRoom({ mapText: serializeMap(currentDoc) });
  } catch (e) {
    notify("error", e instanceof ApiError ? e.message : errorText(e));
  } finally {
    button.disabled = false;
  }
});

$("open-viewer").addEventListener("click", () => {
  localMode = true;
  updateView();
});
$("back-lobby").addEventListener("click", () => {
  clearPublicView();
  localMode = false;
  void refreshMap();
  updateView();
  void refreshRoomList();
});

$("leave").addEventListener("click", () => {
  leaveRoom();
  void refreshRoomList();
});
$("copy-link").addEventListener("click", async () => {
  if (!session) return;
  const url = `${location.origin}${location.pathname}#room=${session.roomId}`;
  try {
    await navigator.clipboard.writeText(url);
    $("room-status").textContent = "link copied (the password is not included)";
  } catch {
    $("room-status").textContent = url;
  }
});
$("export-map").addEventListener("click", () => {
  if (!session?.ready) return;
  const blob = new Blob([serializeMap(session.mapDoc())], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${session.room.name.replace(/[^\w.-]+/g, "_") || "map"}.map`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

// ---- editing -----------------------------------------------------------------

function snapStep(e: KeyboardEvent): number {
  return e.altKey ? 1 : e.ctrlKey || e.metaKey ? GRID * 8 : GRID;
}

/** Arrow keys move along whichever world axis is closest to the camera's view. */
function cameraRelative(key: string): [number, number, number] | null {
  const [fx, fy] = viewer.horizontalForward();
  const axis = (x: number, y: number): [number, number, number] =>
    Math.abs(x) >= Math.abs(y) ? [Math.sign(x), 0, 0] : [0, Math.sign(y), 0];
  switch (key) {
    case "ArrowUp":
      return axis(fx, fy);
    case "ArrowDown":
      return axis(-fx, -fy);
    case "ArrowRight":
      return axis(fy, -fx);
    case "ArrowLeft":
      return axis(-fy, fx);
    case "PageUp":
      return [0, 0, 1];
    case "PageDown":
      return [0, 0, -1];
    default:
      return null;
  }
}

function nudge(dir: [number, number, number], step: number): void {
  if (!session || !canEdit() || !currentDoc) return;
  const { entityIds, brushIds } = movableIds(currentDoc, selection);
  const delta: [number, number, number] = [dir[0] * step, dir[1] * step, dir[2] * step];
  if (entityIds.length) moveEntities(session.doc, entityIds, delta);
  if (brushIds.length) moveBrushes(session.doc, brushIds, delta);
}

function addBox(): void {
  if (!session || !canEdit() || !currentDoc) return;
  const world = currentDoc.entities[0];
  if (!world) return;
  const t = viewer.controls.target;
  const snap = (v: number): number => Math.round(v / GRID) * GRID;
  const size = 64;
  const min: [number, number, number] = [snap(t.x - size / 2), snap(t.y - size / 2), snap(t.z)];
  const max: [number, number, number] = [min[0] + size, min[1] + size, min[2] + size];
  const names = collectTextureNames(currentDoc).filter((n) => !n.startsWith("__") && n !== "clip" && n !== "skip");
  const brush = createBoxBrush(min, max, names[0] ?? "__TB_empty", { format: currentDoc.format });
  addBrush(session.doc, world.id, brush);
  setSelection({ entities: new Set(), brushes: new Set([brush.id]) });
}

function deleteSelection(): void {
  if (!session || !canEdit() || !currentDoc) return;
  const { entityIds, brushIds } = movableIds(currentDoc, selection);
  if (brushIds.length) deleteBrushes(session.doc, brushIds);
  if (entityIds.length) deleteEntities(session.doc, entityIds);
  setSelection(emptySelection());
}

$("add-box").addEventListener("click", addBox);
$("delete-sel").addEventListener("click", deleteSelection);
$("undo").addEventListener("click", () => session?.undo.undo());
$("redo").addEventListener("click", () => session?.undo.redo());

window.addEventListener("keydown", (e) => {
  const t = e.target as HTMLElement | null;
  if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
  if (!session) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) session.undo.redo();
    else session.undo.undo();
    return;
  }
  if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    session.undo.redo();
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    deleteSelection();
    return;
  }
  if (e.key === "Escape") {
    setSelection(emptySelection());
    return;
  }
  const dir = cameraRelative(e.key);
  if (dir && !isEmpty(selection)) {
    e.preventDefault();
    nudge(dir, snapStep(e));
  }
});

// Click selects; dragging a selected thing moves it on the grid.
{
  const el = viewer.renderer.domElement;
  const stage = el.parentElement!;
  interface Drag {
    plane: { normal: [number, number, number]; point: [number, number, number] };
    start: [number, number, number];
    applied: [number, number, number];
    moved: boolean;
  }
  let down: { x: number; y: number; button: number; shift: boolean } | null = null;
  let drag: Drag | null = null;

  const isSelected = (hit: { entityId: string; brushId?: string | undefined }): boolean => {
    if (!currentDoc) return false;
    const t = selectionTarget(currentDoc, hit);
    return t.kind === "brush" ? selection.brushes.has(t.id) : selection.entities.has(t.id);
  };

  const snap = (v: number, step: number): number => Math.round(v / step) * step;

  // Capture phase on the parent so we run before the orbit controls see the press.
  stage.addEventListener(
    "pointerdown",
    (e) => {
      down = { x: e.clientX, y: e.clientY, button: e.button, shift: e.shiftKey };
      drag = null;
      if (e.button !== 0 || e.shiftKey || !canEdit() || !currentDoc) return;
      const hit = viewer.pick(e.clientX, e.clientY);
      if (!hit?.point) return;
      if (!isSelected(hit)) {
        const target = selectionTarget(currentDoc, hit);
        setSelection(
          target.kind === "brush"
            ? { entities: new Set(), brushes: new Set([target.id]) }
            : { entities: new Set([target.id]), brushes: new Set() },
        );
      }
      // Horizontal plane through the hit; hold Alt to slide up and down instead.
      const vertical = e.altKey;
      const [fx, fy] = viewer.horizontalForward();
      drag = {
        plane: { normal: vertical ? [-fx, -fy, 0] : [0, 0, 1], point: hit.point },
        start: hit.point,
        applied: [0, 0, 0],
        moved: false,
      };
      viewer.controls.enabled = false;
    },
    true,
  );

  window.addEventListener("pointermove", (e) => {
    if (!drag || !session || !currentDoc || (e.buttons & 1) === 0) return;
    const p = viewer.pointOnPlane(e.clientX, e.clientY, drag.plane.normal, drag.plane.point);
    if (!p) return;
    const step = e.ctrlKey || e.metaKey ? GRID * 8 : e.shiftKey ? 1 : GRID;
    const vertical = drag.plane.normal[2] === 0;
    const raw: [number, number, number] = [p[0] - drag.start[0], p[1] - drag.start[1], p[2] - drag.start[2]];
    const target: [number, number, number] = vertical
      ? [0, 0, snap(raw[2], step)]
      : [snap(raw[0], step), snap(raw[1], step), 0];
    const delta: [number, number, number] = [
      target[0] - drag.applied[0],
      target[1] - drag.applied[1],
      target[2] - drag.applied[2],
    ];
    if (delta[0] === 0 && delta[1] === 0 && delta[2] === 0) return;
    if (!drag.moved) {
      // The whole drag becomes one undo step.
      session.undo.stopCapturing();
      session.undo.captureTimeout = 3_600_000;
      drag.moved = true;
    }
    drag.applied = target;
    const { entityIds, brushIds } = movableIds(currentDoc, selection);
    if (entityIds.length) moveEntities(session.doc, entityIds, delta);
    if (brushIds.length) moveBrushes(session.doc, brushIds, delta);
  });

  const endDrag = (): void => {
    if (!drag) return;
    if (drag.moved && session) {
      session.undo.stopCapturing();
      session.undo.captureTimeout = 400;
    }
    viewer.controls.enabled = true;
    // A drag that moved something must not also count as a click.
    if (drag.moved) down = null;
    drag = null;
  };
  window.addEventListener("pointerup", endDrag, true);
  window.addEventListener("pointercancel", endDrag, true);

  el.addEventListener("pointerup", (e) => {
    const d = down;
    down = null;
    if (!d || d.button !== 0 || !currentDoc || !session) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
    const hit = viewer.pick(e.clientX, e.clientY);
    const next = e.shiftKey
      ? { entities: new Set(selection.entities), brushes: new Set(selection.brushes) }
      : emptySelection();
    if (hit) {
      const target = selectionTarget(currentDoc, hit);
      const set = target.kind === "brush" ? next.brushes : next.entities;
      if (e.shiftKey && set.has(target.id)) set.delete(target.id);
      else set.add(target.id);
    }
    setSelection(next);
  });
}


// ---- room textures ---------------------------------------------------------------

const UPLOAD_EXT = /\.(png|jpe?g|webp|tga)$/i;

function notify(level: Level, text: string): void {
  mapMessages = [{ level, text }];
  render();
}

function textureNameFor(file: File): string {
  return file.name
    .replace(UPLOAD_EXT, "")
    .replace(/[^A-Za-z0-9_\-./]+/g, "_")
    .replace(/^[._/]+|[/]+$/g, "")
    .slice(0, 128);
}

function extFor(file: { name: string }): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? "";
  return ext === "jpeg" ? "jpg" : ext;
}

/** Uploads images to the room. `name` forces the texture name (used for Replace). */
async function uploadTextures(files: Array<{ file: File; name?: string }>): Promise<void> {
  if (!session || !canEdit() || files.length === 0) return;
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
      problems.push(`${file.name}: ${e instanceof ApiError ? e.message : errorText(e)}`);
    }
  }
  if (problems.length > 0) notify("warn", `${done} uploaded. ${problems.join(" · ")}`);
  else notify("info", `Uploaded ${done} texture${done === 1 ? "" : "s"}.`);
}

function syncRemoteTextures(): void {
  if (!session) return;
  const entries = new Map<string, { hash: string; ext: string }>();
  for (const [name, e] of session.textureEntries()) entries.set(name, { hash: e.hash, ext: e.ext });
  textures.setRemote(entries, session.fetchTextureBlob);
  renderTextureList();
  queueRebuild();
}

function renderTextureList(): void {
  const list = $("tex-list");
  const entries = session ? [...session.textureEntries()].sort((a, b) => a[0].localeCompare(b[0])) : [];
  $("tex-count").textContent = entries.length > 0 ? `(${entries.length})` : "";
  const editable = canEdit();
  ($("tex-upload") as HTMLButtonElement).disabled = !editable;
  ($("tex-share") as HTMLButtonElement).disabled = !editable;
  if (entries.length === 0) {
    list.replaceChildren(li("empty", "No uploaded textures yet"));
    return;
  }
  list.replaceChildren(
    ...entries.map(([name, e]) => {
      const apply = Object.assign(document.createElement("button"), { textContent: "Apply", className: "small" });
      apply.title = "Put this texture on every face of the selected brushes";
      apply.disabled = !editable;
      apply.addEventListener("click", () => applyTexture(name));
      const replace = Object.assign(document.createElement("button"), { textContent: "Replace", className: "small" });
      replace.title = "Upload a new image for this texture";
      replace.disabled = !editable;
      replace.addEventListener("click", () => {
        replaceTarget = name;
        $<HTMLInputElement>("tex-replace-input").click();
      });
      const item = li("", span("name", name), " ", span("sub", `${e.bytes < 1024 ? `${e.bytes} B` : `${Math.round(e.bytes / 1024)} KB`} · ${e.by}`), " ", apply, replace);
      item.title = name;
      return item;
    }),
  );
}

function applyTexture(name: string): void {
  if (!session || !canEdit() || !currentDoc) return;
  const ids = new Set(selection.brushes);
  for (const e of currentDoc.entities) {
    if (!selection.entities.has(e.id)) continue;
    for (const p of e.primitives) if (p.kind === "brush") ids.add(p.id);
  }
  if (ids.size === 0) {
    notify("info", "Select a brush first, then press Apply.");
    return;
  }
  session.undo.stopCapturing();
  for (const id of ids) setTexture(session.doc, id, name);
  session.undo.stopCapturing();
}

let replaceTarget: string | undefined;

$("tex-upload").addEventListener("click", () => $<HTMLInputElement>("tex-input").click());
$<HTMLInputElement>("tex-input").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  const files = [...(input.files ?? [])].map((file) => ({ file }));
  input.value = "";
  void uploadTextures(files);
});
$<HTMLInputElement>("tex-replace-input").addEventListener("change", (e) => {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  const name = replaceTarget;
  input.value = "";
  if (file && name) void uploadTextures([{ file, name }]);
});
$("tex-share").addEventListener("click", () => {
  if (!session || !currentDoc) return;
  const files: Array<{ file: File; name: string }> = [];
  for (const name of collectTextureNames(currentDoc)) {
    if (textures.hasRemote(name)) continue;
    const file = textures.localFileFor(name);
    if (file) files.push({ file, name });
  }
  if (files.length === 0) {
    notify("info", "Nothing to share: every texture this map uses is already in the room, or not found in your folder.");
    return;
  }
  void uploadTextures(files);
});


// ---- history -----------------------------------------------------------------------

interface Reviewing {
  info: CheckpointSummary;
  map: MapDoc;
  textures: Record<string, { hash: string; ext: string; bytes: number; by: string; at: number }>;
}
let reviewing: Reviewing | undefined;
let checkpoints: CheckpointSummary[] = [];
let confirmRestore = false;
let confirmTimer: ReturnType<typeof setTimeout> | undefined;

function timeAgo(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

const brushes = (n: number): string => `${n} brush${n === 1 ? "" : "es"}`;

async function refreshCheckpoints(): Promise<void> {
  if (!session) return;
  try {
    checkpoints = await session.listCheckpoints();
  } catch {
    return;
  }
  renderCheckpointList();
}

function renderCheckpointList(): void {
  $("cp-count").textContent = checkpoints.length > 0 ? `(${checkpoints.length})` : "";
  ($("cp-save") as HTMLButtonElement).disabled = !canEdit();
  const list = $("cp-list");
  if (checkpoints.length === 0) {
    list.replaceChildren(li("empty", "No checkpoints yet"));
    return;
  }
  list.replaceChildren(
    ...checkpoints.map((cp) => {
      const item = li(
        `clickable${reviewing?.info.id === cp.id ? " selected" : ""}`,
        span("name", cp.label),
        span("sub", `${timeAgo(cp.at)} · ${cp.auto ? "auto" : cp.by}`),
      );
      item.addEventListener("click", () => void openReview(cp.id));
      return item;
    }),
  );
}

async function openReview(id: string): Promise<void> {
  if (!session) return;
  try {
    const data = await session.getCheckpoint(id);
    reviewing = { info: data.checkpoint, map: data.map, textures: data.textures };
    confirmRestore = false;
    renderCheckpointList();
    renderReview();
  } catch (e) {
    notify("error", e instanceof ApiError ? e.message : errorText(e));
  }
}

function closeReview(): void {
  reviewing = undefined;
  viewer.setHighlight("history", null, 0);
  $("cp-review").classList.add("hidden");
  renderCheckpointList();
}

function boundsOf(segments: Float32Array): { min: Vec3; max: Vec3 } | null {
  if (segments.length < 3) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < segments.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, segments[i + k]!);
      max[k] = Math.max(max[k]!, segments[i + k]!);
    }
  }
  return { min, max };
}

/** Outlines something in amber and moves the camera to it. `from` says which copy of the map to draw from. */
function showHistoryItem(from: MapDoc, sel: Selection): void {
  const segments = outlineFor(from, sel, entityDefs);
  viewer.setHighlight("history", segments, 0xffc93c);
  const b = boundsOf(segments);
  if (b) viewer.focusOn(b);
}

function actionButton(label: string, title: string, onClick: () => void, className = "small"): HTMLButtonElement {
  const b = Object.assign(document.createElement("button"), { textContent: label, title, className });
  b.disabled = !canEdit() && label !== "Show";
  b.addEventListener("click", onClick);
  return b;
}

/** Runs a restore as its own undo step. */
function restoring(action: () => void): void {
  if (!session || !canEdit()) return;
  session.undo.stopCapturing();
  action();
  session.undo.stopCapturing();
}

function renderReview(): void {
  const box = $("cp-review");
  if (!reviewing || !currentDoc || !session) {
    box.classList.add("hidden");
    return;
  }
  const old = reviewing.map;
  const diff: HistoryDiff = diffAgainst(currentDoc, old);
  const items: HTMLLIElement[] = [];
  const oldEntity = (id: string) => old.entities.find((e) => e.id === id);
  const label = (cls: string): string => cls || "entity";

  for (const e of diff.removed) {
    const item = li("", span("name", `${label(getProperty(e, "classname") ?? "")} was deleted`));
    item.append(
      actionButton("Show", "Outline where it was", () => showHistoryItem(old, { entities: new Set([e.id]), brushes: new Set() })),
      actionButton("Restore", "Bring it back", () => restoring(() => restoreEntities(session!.doc, [e]))),
    );
    items.push(item);
  }
  for (const c of diff.changed) {
    const before = oldEntity(c.id);
    const name = label(c.classname);
    const brushSel = (ids: string[]): Selection => ({ entities: new Set(), brushes: new Set(ids) });
    if (c.removedPrimitives.length > 0) {
      const ids = c.removedPrimitives.map((p) => p.id);
      const item = li("", span("name", `${name}: ${brushes(ids.length)} deleted`));
      item.append(
        actionButton("Show", "Outline where they were", () => showHistoryItem(old, brushSel(ids))),
        actionButton("Restore", "Bring them back", () => restoring(() => restorePrimitives(session!.doc, c.id, c.removedPrimitives))),
      );
      items.push(item);
    }
    if (c.changedPrimitives.length > 0) {
      const ids = c.changedPrimitives.map((p) => p.id);
      const item = li("", span("name", `${name}: ${brushes(ids.length)} changed`));
      item.append(
        actionButton("Show", "Outline how they were", () => showHistoryItem(old, brushSel(ids))),
        actionButton("Revert", "Put them back the way they were", () =>
          restoring(() => restorePrimitives(session!.doc, c.id, c.changedPrimitives)),
        ),
      );
      items.push(item);
    }
    if (c.propsChanged && before) {
      const item = li("", span("name", `${name}: properties changed`));
      item.append(
        actionButton("Revert", "Put the properties back", () => restoring(() => restoreProperties(session!.doc, before))),
      );
      items.push(item);
    }
    if (c.addedPrimitiveIds.length > 0) {
      const item = li("", span("name", `${name}: ${brushes(c.addedPrimitiveIds.length)} added since`));
      item.append(
        actionButton("Show", "Select them", () =>
          setSelection({ entities: new Set(), brushes: new Set(c.addedPrimitiveIds) }),
        ),
      );
      items.push(item);
    }
  }
  for (const a of diff.added) {
    const item = li("", span("name", `${label(a.classname)} added since`));
    item.append(actionButton("Show", "Select it", () => setSelection({ entities: new Set([a.id]), brushes: new Set() })));
    items.push(item);
  }

  const head = document.createElement("div");
  head.className = "head";
  head.textContent = `“${reviewing.info.label}” · ${timeAgo(reviewing.info.at)} · ${reviewing.info.auto ? "automatic" : reviewing.info.by}`;

  const list = document.createElement("ul");
  list.className = "list";
  list.append(...(items.length > 0 ? items : [li("empty", "The map is identical to this checkpoint")]));

  const restoreAllButton = actionButton(
    confirmRestore ? "Click again to confirm" : "Restore all",
    "Make the whole map match this checkpoint, including removing things added since. Saves a checkpoint first.",
    () => {
      if (!confirmRestore) {
        confirmRestore = true;
        clearTimeout(confirmTimer);
        confirmTimer = setTimeout(() => {
          confirmRestore = false;
          renderReview();
        }, 4000);
        renderReview();
        return;
      }
      confirmRestore = false;
      void restoreEverything();
    },
    confirmRestore ? "danger" : "",
  );
  restoreAllButton.disabled = !canEdit() || isEmptyDiff(diff);

  const download = actionButton("Download .map", "Save this checkpoint as a .map file", () => {
    if (!reviewing) return;
    const blob = new Blob([serializeMap(reviewing.map)], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${(reviewing.info.label || "checkpoint").replace(/[^\w.-]+/g, "_")}.map`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
  download.disabled = false;

  const remove = actionButton("Delete", "Delete this checkpoint", () => {
    const id = reviewing?.info.id;
    if (!id || !session) return;
    void session.deleteCheckpoint(id).then(() => {
      closeReview();
      return refreshCheckpoints();
    });
  });
  const close = actionButton("Close", "Stop reviewing", closeReview);
  close.disabled = false;

  const buttons = document.createElement("div");
  buttons.className = "buttons";
  buttons.append(restoreAllButton, download, remove, close);

  box.replaceChildren(head, list, buttons);
  box.classList.remove("hidden");
}

async function restoreEverything(): Promise<void> {
  if (!session || !reviewing || !canEdit()) return;
  const target = reviewing;
  try {
    // A safety net, in case this restore was a mistake.
    await session.createCheckpoint(`Before restoring “${target.info.label}”`.slice(0, 60));
  } catch (e) {
    notify("error", `Could not save a safety checkpoint, so nothing was restored: ${errorText(e)}`);
    return;
  }
  restoring(() => {
    restoreAll(session!.doc, target.map);
    const current = session!.textureEntries();
    for (const [name, entry] of Object.entries(target.textures)) {
      if (current.get(name)?.hash !== entry.hash) setTextureEntry(session!.doc, name, entry);
    }
  });
  await refreshCheckpoints();
  notify("info", `Restored “${target.info.label}”. A checkpoint of the previous state was saved.`);
}

$("cp-save").addEventListener("click", async () => {
  if (!session || !canEdit()) return;
  const input = $<HTMLInputElement>("cp-label");
  try {
    await session.createCheckpoint(input.value.trim());
    input.value = "";
    await refreshCheckpoints();
  } catch (e) {
    notify("error", e instanceof ApiError ? e.message : errorText(e));
  }
});
setInterval(() => {
  if (session) void refreshCheckpoints();
}, 30_000);


// ---- public map (owner) ------------------------------------------------------------

const ownerKeyFor = (roomId: string): string | undefined => {
  try {
    return localStorage.getItem(`gullymop.owner.${roomId}`) ?? undefined;
  } catch {
    return undefined;
  }
};

let publicPanelFor: string | undefined;

function renderPublicPanel(force = false): void {
  const panel = $("public-panel");
  const note = $("public-note");
  if (!session) {
    panel.classList.add("hidden");
    note.classList.add("hidden");
    publicPanelFor = undefined;
    return;
  }
  const mayChange = ownerKeyFor(session.roomId) !== undefined || isAdmin;
  panel.classList.toggle("hidden", !mayChange);
  const pub = session.room.publicMap;
  const license = pub ? licenseOf(pub.license) : undefined;
  note.classList.toggle("hidden", mayChange || !pub);
  note.textContent = pub ? `This map is listed in Public maps${license ? ` (${license.label})` : ""}.` : "";
  if (mayChange && (force || publicPanelFor !== session.roomId)) {
    publicPanelFor = session.roomId;
    $<HTMLInputElement>("public-on").checked = pub !== null;
    $<HTMLSelectElement>("public-license").value = pub?.license ?? "view-only";
    $<HTMLInputElement>("public-author").value = pub?.author ?? session.user.name;
  }
}

$("public-save").addEventListener("click", async () => {
  if (!session) return;
  const on = $<HTMLInputElement>("public-on").checked;
  try {
    session.room = (
      await setPublicMap(session.roomId, ownerKeyFor(session.roomId), {
        enabled: on,
        ...(on
          ? { license: $<HTMLSelectElement>("public-license").value, author: $<HTMLInputElement>("public-author").value.trim() }
          : {}),
      })
    ).room;
    renderPublicPanel(true);
    notify("info", on ? "Your map is now listed in Public maps." : "Your map is no longer public.");
  } catch (e) {
    notify("error", e instanceof ApiError ? e.message : errorText(e));
  }
});

// ---- property inspector ---------------------------------------------------------

function renderInspector(): void {
  const box = $("inspector");
  if (box.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return;
  box.replaceChildren();
  if (!session || !currentDoc || selection.entities.size !== 1 || selection.brushes.size !== 0) return;
  const id = [...selection.entities][0]!;
  const entity = currentDoc.entities.find((e) => e.id === id);
  if (!entity) return;
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = getProperty(entity, "classname") ?? "entity";
  box.append(title);
  for (const [key, value] of entity.properties) {
    if (key === "classname" || key.startsWith("_tb_")) continue;
    const label = document.createElement("label");
    label.textContent = key;
    label.title = key;
    const input = document.createElement("input");
    input.type = "text";
    input.value = value;
    input.disabled = !canEdit();
    input.dataset["key"] = key;
    input.addEventListener("change", () => {
      if (session && canEdit()) setProperty(session.doc, id, key, input.value);
    });
    box.append(label, input);
  }
}

// Entity properties from the FGD are not listed yet; only keys already on the entity.

void (async () => {
  try {
    const cfg = await getServerConfig();
    idleDays = cfg.idleDays;
    licenses = cfg.licenses;
    $<HTMLSelectElement>("public-license").replaceChildren(
      ...licenses.map((l) => Object.assign(document.createElement("option"), { value: l.id, textContent: l.label })),
    );
    $("lobby-days").textContent = `${cfg.idleDays} day${cfg.idleDays === 1 ? "" : "s"}`;
    $("listed-row").classList.toggle("hidden", !cfg.allowUnlisted);
  } catch {
    /* no server: viewer-only mode */
  }
  adminMe().then(
    () => {
      isAdmin = true;
      renderRoomStatus();
    },
    () => undefined,
  );
  void refreshRoomList();
  const m = /#room=([A-Za-z0-9]+)/.exec(location.hash);
  if (m) await joinRoomById(m[1]!, undefined);
  bootJoin = false;
  updateView();
})();

// Pasting a room link into a tab that is already open joins that room.
window.addEventListener("hashchange", () => {
  const id = /#room=([A-Za-z0-9]+)/.exec(location.hash)?.[1];
  if (id && id !== session?.roomId) {
    bootJoin = true;
    updateView();
    void joinRoomById(id, undefined);
  }
});

// Hooks for automated checks and the browser console.
Object.assign(window, {
  __gullymop: { viewer, loadDemo, addEntries, getBuilt: () => built, getSession: () => session, getSelection: () => selection, textures },
});

updateView();
render();
if (new URLSearchParams(location.search).has("demo")) void loadDemo();
