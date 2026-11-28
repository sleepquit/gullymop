import "./style.css";
import {
  indexEntities,
  loadFgd,
  parseGameConfig,
  parseMap,
  supportedMapFormats,
  type EntityDef,
  type EntityIndex,
  type GameConfig,
  type MapDoc,
} from "@gullymop/mapcore";
import { createDemoMap } from "./demo";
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

  if (demoMode) {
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
    if (textures.imageCount === 0) {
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

  currentDoc = doc;
  built = buildScene({
    doc,
    sizeOf: textures.sizeOf,
    ...(entityDefs ? { entityDefs } : {}),
    ...(parseDefaultColor(config?.entities.defaultColor)
      ? { defaultColor: parseDefaultColor(config?.entities.defaultColor)! }
      : {}),
  });
  if (built.stats.opaquePrimitives > 0) {
    mapMessages.push({
      level: "info",
      text: `${built.stats.opaquePrimitives} patch or brush-primitive object(s) are kept in the file but not drawn yet.`,
    });
  }
  hiddenLayers = new Set(built.layers.filter((l) => l.hidden).map((l) => l.id));
  viewer.setContent(built, textures, hiddenLayers);
  viewer.setWireframe($<HTMLInputElement>("opt-wire").checked);
  setupCutSlider();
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
  if (demoMode) {
    const o = document.createElement("option");
    o.textContent = "(demo map)";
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
  demoMode = true;
  selectedMap = undefined;
  await refreshMap();
}
$("demo").addEventListener("click", () => void loadDemo());

$<HTMLSelectElement>("map-select").addEventListener("change", async (e) => {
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

// Hooks for automated checks and the browser console.
Object.assign(window, { __gullymop: { viewer, loadDemo, addEntries, getBuilt: () => built } });

render();
if (new URLSearchParams(location.search).has("demo")) void loadDemo();
