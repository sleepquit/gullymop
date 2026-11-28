import { matches, parseChord, type Chord } from "../keymap";
import { CYCLES, GRID_SIZES, type LayoutCount, type PaneKind } from "../views";
import * as C from "./controller";
import * as E from "./edit";
import * as S from "./store";

/**
 * Every command, with TrenchBroom's default shortcut, in one table. The menu
 * bar, the toolbar, the shortcuts dialog and the keyboard all read from it.
 * The table is the single place to change a binding (and later, to make
 * bindings user-editable).
 */

export interface Action {
  id: string;
  label: string;
  /** Chords as TrenchBroom writes them; the first is shown in menus. */
  keys?: string[];
  run: (pane: PaneKind) => void;
  enabled?: () => boolean;
  checked?: () => boolean;
  /** Shown in tooltips and the shortcuts list. */
  hint?: string;
}

export type MenuItem = string | "-" | { title: string; items: MenuItem[] };

/** Hooks the UI fills in (file pickers live in components). */
export const ui = {
  openFolder: (): void => undefined,
  openFiles: (): void => undefined,
  uploadTextures: (): void => undefined,
  /** Cancels a mouse drag in progress; returns true if there was one. */
  cancelDrag: (): boolean => false,
};

const hasDoc = (): boolean => S.currentDoc.value !== undefined;
const inRoom = (): boolean => S.session.value !== undefined;
const hasSelection = (): boolean => S.selection.value.brushes.size + S.selection.value.entities.size > 0;
const editing = (): boolean => S.canEdit.value;

const NOT_YET: Record<string, string> = {
  brush: "Brush Tool",
  clip: "Clip Tool",
  vertex: "Vertex Tool",
  edge: "Edge Tool",
  face: "Face Tool",
  rotate: "Rotate Tool",
  scale: "Scale Tool",
  shear: "Shear Tool",
  sweep: "Sweep Tool",
};

function notBuilt(what: string): () => void {
  return () => S.notify("info", `${what} is not built yet. It is on the list (see TODO.md).`);
}

function setLayout(n: LayoutCount): void {
  S.layout.value = n;
  S.cycle.value = 0;
  S.maximized.value = null;
  S.persist("layout", n);
}

function cycleView(): void {
  if (S.maximized.value) return;
  const list = CYCLES[S.layout.value];
  if (list.length === 0) {
    S.notify("info", "All four views are already showing. Pick a layout with fewer views (View › Layout) to cycle.");
    return;
  }
  S.cycle.value = (S.cycle.value + 1) % list.length;
}

function toggle(sig: { value: boolean }, key: string): void {
  sig.value = !sig.value;
  S.persist(key, sig.value);
}

const arrow = (key: "up" | "down" | "left" | "right" | "pgup" | "pgdown", duplicate: boolean) => (pane: PaneKind) =>
  E.nudge(E.keyDirection(pane, key), duplicate);

const list: Action[] = [
  // File
  { id: "file.openFolder", label: "Open Game Folder…", run: () => ui.openFolder(), hint: "A folder with GameConfig.cfg, .fgd files and textures" },
  { id: "file.openFiles", label: "Open Map or Files…", keys: ["Ctrl+O"], run: () => ui.openFiles() },
  { id: "file.demo", label: "Open Demo Map", run: () => void C.loadDemo(), enabled: () => !inRoom() },
  { id: "file.download", label: "Download .map", keys: ["Ctrl+S"], run: () => C.exportMap(), enabled: hasDoc },
  {
    id: "file.startRoom",
    label: "Start a Room with This Map",
    run: () => void C.shareLocal(),
    enabled: () => !inRoom() && hasDoc() && S.serverConfig.value !== undefined,
  },
  { id: "file.preferences", label: "Preferences…", keys: ["Ctrl+,"], run: () => (S.dialog.value = "preferences") },
  { id: "file.lobby", label: "Back to Lobby", run: () => C.backToLobby() },

  // Edit
  { id: "edit.undo", label: "Undo", keys: ["Ctrl+Z"], run: () => E.undo(), enabled: editing, hint: "Undoes only your own edits" },
  { id: "edit.redo", label: "Redo", keys: ["Ctrl+Shift+Z", "Ctrl+Y"], run: () => E.redo(), enabled: editing },
  { id: "edit.cut", label: "Cut", keys: ["Ctrl+X"], run: () => void E.copySelection(true), enabled: () => editing() && hasSelection() },
  { id: "edit.copy", label: "Copy", keys: ["Ctrl+C"], run: () => void E.copySelection(), enabled: hasSelection, hint: "Copies as .map text, like TrenchBroom" },
  { id: "edit.paste", label: "Paste", keys: ["Ctrl+V"], run: () => void E.paste(false), enabled: editing, hint: "Pastes where the 3D view is looking" },
  { id: "edit.pasteOriginal", label: "Paste at Original Position", keys: ["Ctrl+Alt+V"], run: () => void E.paste(true), enabled: editing },
  { id: "edit.duplicate", label: "Duplicate", keys: ["Ctrl+D"], run: () => E.duplicateSelection(), enabled: () => editing() && hasSelection() },
  { id: "edit.delete", label: "Delete", keys: ["Delete", "Backspace"], run: () => E.deleteSelection(), enabled: () => editing() && hasSelection() },
  { id: "edit.flipH", label: "Flip Horizontally", keys: ["Ctrl+F"], run: notBuilt("Flipping"), enabled: () => false },
  { id: "edit.flipV", label: "Flip Vertically", keys: ["Ctrl+Alt+F"], run: notBuilt("Flipping"), enabled: () => false },
  {
    id: "edit.textureLock",
    label: "Texture Lock",
    run: () => (S.textureLock.value = !S.textureLock.value),
    checked: () => S.textureLock.value,
    hint: "Keep textures fixed to surfaces when moving",
  },

  // Select
  { id: "select.all", label: "Select All", keys: ["Ctrl+A"], run: () => E.selectAll(), enabled: hasDoc },
  { id: "select.none", label: "Deselect All", keys: ["Ctrl+Shift+A"], run: () => E.deselectAll(), enabled: hasSelection },
  { id: "select.invert", label: "Invert Selection", keys: ["Ctrl+Alt+A"], run: () => E.invertSelection(), enabled: hasDoc },
  { id: "select.siblings", label: "Select Siblings", keys: ["Ctrl+B"], run: () => E.selectSiblings(), enabled: hasSelection },

  // View
  { id: "view.showGrid", label: "Show Grid", keys: ["0"], run: () => E.toggleShowGrid(), checked: () => S.showGrid.value },
  { id: "view.snap", label: "Snap to Grid", keys: ["Alt+0"], run: () => E.toggleSnap(), checked: () => S.snapToGrid.value },
  { id: "view.gridUp", label: "Increase Grid Size", keys: ["+"], run: () => E.changeGrid(1) },
  { id: "view.gridDown", label: "Decrease Grid Size", keys: ["-"], run: () => E.changeGrid(-1) },
  ...GRID_SIZES.map(
    (g): Action => ({
      id: `view.grid.${g}`,
      label: `Set Grid Size ${g}`,
      ...(g >= 1 ? { keys: [String(GRID_SIZES.indexOf(g) - 2)] } : {}),
      run: () => E.setGrid(g),
      checked: () => S.grid.value === g,
    }),
  ),
  { id: "view.focus", label: "Focus on Selection", keys: ["Ctrl+U"], run: () => E.focusSelection(), enabled: hasSelection },
  { id: "view.frameAll", label: "Frame Whole Map", keys: ["Ctrl+Shift+U"], run: () => E.frameAll(), enabled: hasDoc },
  ...([1, 2, 3, 4] as const).map(
    (n): Action => ({
      id: `view.layout.${n}`,
      label: n === 1 ? "One View" : `${["", "", "Two", "Three", "Four"][n]} Views`,
      run: () => setLayout(n),
      checked: () => S.layout.value === n,
    }),
  ),
  { id: "view.cycle", label: "Cycle Map View", keys: ["Space"], run: () => cycleView() },
  {
    id: "view.maximize",
    label: "Maximize Current View",
    keys: ["Ctrl+Space"],
    run: (pane) => (S.maximized.value = S.maximized.value ? null : pane),
    checked: () => S.maximized.value !== null,
  },
  { id: "view.showTextures", label: "Show Textures", run: () => C.setShowTextures(!S.showTextures.value), checked: () => S.showTextures.value },
  { id: "view.showFaces", label: "Show Faces", run: () => C.setShowFaces(!S.showFaces.value), checked: () => S.showFaces.value },
  { id: "view.toolbar", label: "Toggle Toolbar", keys: ["Ctrl+Alt+T"], run: () => toggle(S.showToolbar, "showToolbar"), checked: () => S.showToolbar.value },
  { id: "view.info", label: "Toggle Info Panel", keys: ["Ctrl+4"], run: () => toggle(S.showInfo, "showInfo"), checked: () => S.showInfo.value },
  {
    id: "view.inspector",
    label: "Toggle Inspector",
    keys: ["Ctrl+5"],
    run: () => toggle(S.showInspector, "showInspector"),
    checked: () => S.showInspector.value,
  },
  { id: "view.tab.map", label: "Switch to Map Inspector", keys: ["Ctrl+1"], run: () => showTab("map") },
  { id: "view.tab.entity", label: "Switch to Entity Inspector", keys: ["Ctrl+2"], run: () => showTab("entity") },
  { id: "view.tab.face", label: "Switch to Face Inspector", keys: ["Ctrl+3"], run: () => showTab("face") },
  { id: "view.tab.room", label: "Switch to Room Inspector", keys: ["Ctrl+6"], run: () => showTab("room") },

  // Tools (TrenchBroom's keys; the tools themselves are still to come)
  { id: "tool.brush", label: "Brush Tool", keys: ["B"], run: notBuilt(NOT_YET["brush"]!), enabled: () => false },
  { id: "tool.clip", label: "Clip Tool", keys: ["C"], run: notBuilt(NOT_YET["clip"]!), enabled: () => false },
  { id: "tool.vertex", label: "Vertex Tool", keys: ["V"], run: notBuilt(NOT_YET["vertex"]!), enabled: () => false },
  { id: "tool.edge", label: "Edge Tool", keys: ["E"], run: notBuilt(NOT_YET["edge"]!), enabled: () => false },
  { id: "tool.face", label: "Face Tool", keys: ["F"], run: notBuilt(NOT_YET["face"]!), enabled: () => false },
  { id: "tool.rotate", label: "Rotate Tool", keys: ["R"], run: notBuilt(NOT_YET["rotate"]!), enabled: () => false },
  { id: "tool.scale", label: "Scale Tool", keys: ["T"], run: notBuilt(NOT_YET["scale"]!), enabled: () => false },
  { id: "tool.shear", label: "Shear Tool", keys: ["G"], run: notBuilt(NOT_YET["shear"]!), enabled: () => false },
  { id: "tool.sweep", label: "Sweep Tool", keys: ["Y"], run: notBuilt(NOT_YET["sweep"]!), enabled: () => false },
  { id: "tool.deactivate", label: "Deactivate Current Tool", keys: ["Shift+Esc"], run: () => ui.cancelDrag() },

  // Map view controls (keyboard only, as in TrenchBroom's preferences)
  { id: "map.cancel", label: "Cancel", keys: ["Esc"], run: () => ui.cancelDrag() || E.deselectAll() },
  { id: "map.moveUp", label: "Move Objects Up / Forward", keys: ["Up"], run: arrow("up", false) },
  { id: "map.moveDown", label: "Move Objects Down / Backward", keys: ["Down"], run: arrow("down", false) },
  { id: "map.moveLeft", label: "Move Objects Left", keys: ["Left"], run: arrow("left", false) },
  { id: "map.moveRight", label: "Move Objects Right", keys: ["Right"], run: arrow("right", false) },
  { id: "map.moveBack", label: "Move Objects Backward / Up", keys: ["PgUp"], run: arrow("pgup", false) },
  { id: "map.moveFwd", label: "Move Objects Forward / Down", keys: ["PgDown"], run: arrow("pgdown", false) },
  { id: "map.dupUp", label: "Duplicate and Move Up / Forward", keys: ["Ctrl+Up"], run: arrow("up", true) },
  { id: "map.dupDown", label: "Duplicate and Move Down / Backward", keys: ["Ctrl+Down"], run: arrow("down", true) },
  { id: "map.dupLeft", label: "Duplicate and Move Left", keys: ["Ctrl+Left"], run: arrow("left", true) },
  { id: "map.dupRight", label: "Duplicate and Move Right", keys: ["Ctrl+Right"], run: arrow("right", true) },
  { id: "map.dupBack", label: "Duplicate and Move Backward / Up", keys: ["Ctrl+PgUp"], run: arrow("pgup", true) },
  { id: "map.dupFwd", label: "Duplicate and Move Forward / Down", keys: ["Ctrl+PgDown"], run: arrow("pgdown", true) },
  { id: "map.rotate", label: "Rotate Objects 90°", keys: ["Alt+Up", "Alt+Down", "Alt+Left", "Alt+Right", "Alt+PgUp", "Alt+PgDown"], run: notBuilt("Rotating by 90°") },

  // Room
  { id: "room.copyLink", label: "Copy Room Link", run: () => void C.copyRoomLink(), enabled: inRoom },
  { id: "room.textures", label: "Upload Room Textures…", run: () => ui.uploadTextures(), enabled: () => inRoom() && editing() },
  { id: "room.panel", label: "Show Room Inspector", run: () => showTab("room"), enabled: inRoom },
  { id: "room.chat", label: "Show Chat", run: () => showInfoTab("chat"), enabled: inRoom },
  { id: "room.leave", label: "Leave Room", run: () => C.backToLobby(), enabled: inRoom },

  // Help
  { id: "help.shortcuts", label: "Keyboard Shortcuts", keys: ["F1"], run: () => (S.dialog.value = "shortcuts") },
  { id: "help.about", label: "About Gullymop", run: () => (S.dialog.value = "about") },
];

export const ACTIONS = new Map(list.map((a) => [a.id, a]));

export function action(id: string): Action {
  const a = ACTIONS.get(id);
  if (!a) throw new Error(`Unknown action ${id}`);
  return a;
}

/** Shows a tab in whichever dock it lives in. */
export function showTab(tab: S.InspectorTab): void {
  if (S.tabSide.value[tab] === "left") S.leftTab.value = tab;
  else S.inspectorTab.value = tab;
  if (!S.showInspector.value) toggle(S.showInspector, "showInspector");
}

/** Moves an inspector tab to the other dock and shows it there. */
export function setTabSide(tab: S.InspectorTab, side: S.DockSide): void {
  const next = { ...S.tabSide.value, [tab]: side };
  S.tabSide.value = next;
  S.persist("tabSide", next);
  showTab(tab);
  // Keep the dock it left on a tab that is still there.
  const remaining = S.TAB_IDS.filter((t) => next[t] !== side);
  const other = side === "left" ? S.inspectorTab : S.leftTab;
  if (!remaining.includes(other.value) && remaining[0]) other.value = remaining[0];
}

export function setToolbarAlign(align: "center" | "left"): void {
  S.toolbarAlign.value = align;
  S.persist("toolbarAlign", align);
}

export function showInfoTab(tab: S.InfoTab): void {
  S.infoTab.value = tab;
  if (tab === "chat") S.unreadChat.value = 0;
  if (tab === "console") S.unreadConsole.value = 0;
  if (!S.showInfo.value) toggle(S.showInfo, "showInfo");
}

export const MENUS: Array<{ title: string; items: MenuItem[] }> = [
  {
    title: "File",
    items: ["file.openFolder", "file.openFiles", "file.demo", "-", "file.download", "file.startRoom", "-", "file.preferences", "-", "file.lobby"],
  },
  {
    title: "Edit",
    items: [
      "edit.undo",
      "edit.redo",
      "-",
      "edit.cut",
      "edit.copy",
      "edit.paste",
      "edit.pasteOriginal",
      "edit.duplicate",
      "edit.delete",
      "-",
      "edit.flipH",
      "edit.flipV",
      "-",
      "edit.textureLock",
    ],
  },
  { title: "Select", items: ["select.all", "select.none", "select.invert", "select.siblings"] },
  {
    title: "View",
    items: [
      {
        title: "Grid",
        items: ["view.showGrid", "view.snap", "-", "view.gridUp", "view.gridDown", "-", ...GRID_SIZES.map((g) => `view.grid.${g}`)],
      },
      { title: "Camera", items: ["view.focus", "view.frameAll"] },
      { title: "Layout", items: ["view.layout.1", "view.layout.2", "view.layout.3", "view.layout.4"] },
      "view.cycle",
      "view.maximize",
      "-",
      "view.showTextures",
      "view.showFaces",
      "-",
      "view.tab.map",
      "view.tab.entity",
      "view.tab.face",
      "view.tab.room",
      "-",
      "view.toolbar",
      "view.info",
      "view.inspector",
    ],
  },
  {
    title: "Tools",
    items: [
      "tool.brush",
      "tool.clip",
      "tool.vertex",
      "tool.edge",
      "tool.face",
      "-",
      "tool.rotate",
      "tool.scale",
      "tool.shear",
      "tool.sweep",
      "-",
      "tool.deactivate",
    ],
  },
  { title: "Room", items: ["room.copyLink", "room.panel", "room.chat", "room.textures", "-", "room.leave"] },
  { title: "Help", items: ["help.shortcuts", "help.about"] },
];

// ---- keyboard --------------------------------------------------------------------

/** The keys bound to an action: the user's own, else TrenchBroom's default. */
export function keysFor(a: Action): string[] {
  return S.keyOverrides.value[a.id] ?? a.keys ?? [];
}

let chords: Array<{ chord: Chord; action: Action }> = [];
function rebuildChords(): void {
  chords = [];
  for (const a of list) for (const k of keysFor(a)) chords.push({ chord: parseChord(k), action: a });
}
rebuildChords();

/** Which action already uses a chord (for conflict warnings). */
export function actionUsing(chordText: string, except?: string): Action | undefined {
  const c = parseChord(chordText);
  return list.find(
    (a) => a.id !== except && keysFor(a).some((k) => {
      const o = parseChord(k);
      return o.key === c.key && o.ctrl === c.ctrl && o.shift === c.shift && o.alt === c.alt;
    }),
  );
}

/** Sets an action's keys (null restores the default). A chord taken from another action is removed there. */
export function setKeys(id: string, keys: string[] | null): void {
  const next = { ...S.keyOverrides.value };
  if (keys === null) delete next[id];
  else {
    next[id] = keys;
    for (const k of keys) {
      const other = actionUsing(k, id);
      if (other) next[other.id] = keysFor(other).filter((x) => x !== k);
    }
  }
  S.keyOverrides.value = next;
  S.persist("keys", next);
  rebuildChords();
}

export function resetAllKeys(): void {
  S.keyOverrides.value = {};
  S.persist("keys", {});
  rebuildChords();
}

function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}

/** Finds the action for a key press (exported for tests). */
export function actionForKey(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }): Action | undefined {
  return chords.find((c) => matches(c.chord, e))?.action;
}

export function installKeyboard(): void {
  window.addEventListener("keydown", (e) => {
    if (typing(e.target)) {
      if (e.key === "Escape") (e.target as HTMLElement).blur();
      return;
    }
    if (!S.inEditor.value || S.dialog.value) {
      if (e.key === "Escape") S.dialog.value = null;
      return;
    }
    const a = actionForKey(e);
    if (!a) return;
    e.preventDefault();
    if (a.enabled && !a.enabled()) {
      // Still explain why nothing happened for edits.
      if (a.id.startsWith("tool.") || a.id.startsWith("edit.flip")) a.run(S.focusedPane.value);
      return;
    }
    a.run(S.focusedPane.value);
  });
}
