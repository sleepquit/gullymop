import { matches, parseChord, type Chord } from "../keymap";
import * as W from "./walk";
import { claimForKeys } from "./claims";
import { CYCLES, GRID_SIZES, type LayoutCount, type PaneKind } from "../views";
import * as C from "./controller";
import * as E from "./edit";
import * as F from "./faces";
import "./groupbounds";
import "./mapbounds";
import * as L from "./links";
import * as Lk from "./leaks";
import * as O from "./organize";
import * as Sh from "./shape";
import * as S from "./store";
import * as T from "./tools";
import * as SW from "./sweeptool";
import * as Lg from "./linked";
import * as Bm from "./bookmarks";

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

/** The 90° turn keys turn the selection, or the sweep tool's cap by 15°. */
function turn(pane: PaneKind, kind: "roll" | "yaw" | "pitch", clockwise: boolean): void {
  if (S.tool.value !== "sweep") return claimForKeys() ? Sh.rotate90(pane, kind, clockwise) : undefined;
  SW.turnCap(kind === "yaw" ? 2 : kind === "roll" ? Sh.viewAxis(pane) : Sh.rightAxis(pane), clockwise);
}

/** Arrow and page keys: move textures when faces are selected, else move (or duplicate and move) objects. */
const arrow = (key: "up" | "down" | "left" | "right" | "pgup" | "pgdown", duplicate: boolean) => (pane: PaneKind) => {
  if (S.tool.value === "sweep") return SW.nudgeCap(E.keyDirection(pane, key));
  if (F.hasFaceSelection()) {
    const mod = duplicate ? "fine" : "normal";
    if (key === "pgup" || key === "pgdown") F.rotateFaces(key === "pgdown", mod, pane);
    else F.nudgeFaces(key, mod, pane);
    return;
  }
  // Duplicating makes copies, which nobody else holds.
  if (!duplicate && !claimForKeys()) return;
  E.nudge(E.keyDirection(pane, key), duplicate);
};
const coarse = (key: "up" | "down" | "left" | "right" | "pgup" | "pgdown") => (pane: PaneKind) => {
  if (!F.hasFaceSelection()) return;
  if (key === "pgup" || key === "pgdown") F.rotateFaces(key === "pgdown", "coarse", pane);
  else F.nudgeFaces(key, "coarse", pane);
};

const list: Action[] = [
  // File
  { id: "file.openFolder", label: "Open Game Folder…", run: () => ui.openFolder(), hint: "A folder with GameConfig.cfg, .fgd files and textures" },
  { id: "file.openFiles", label: "Open Map or Files…", keys: ["Ctrl+O"], run: () => ui.openFiles() },
  { id: "file.demo", label: "Open Demo Map", run: () => void C.loadDemo(), enabled: () => !inRoom() },
  { id: "file.download", label: "Download .map", keys: ["Ctrl+S"], run: () => C.exportMap(), enabled: hasDoc },
  { id: "file.bundle", label: "Download Bundle (.zip)", run: () => void C.exportBundle(), enabled: hasDoc, hint: "The map with its textures and game files, in one .zip" },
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
  { id: "edit.linkedDuplicate", label: "Create Linked Duplicate", keys: ["Ctrl+Shift+D"], run: () => Lg.createLinkedDuplicate(), enabled: () => editing() && hasSelection(), hint: "Copies the selected group; editing either changes both" },
  { id: "edit.selectLinked", label: "Select Linked Groups", run: () => Lg.selectLinkedGroups(), enabled: hasSelection },
  { id: "edit.convertBrushDef", label: "Convert Brush Primitives to Brushes", run: () => Sh.convertBrushPrimitives(), enabled: () => editing() && hasSelection(), hint: "Quake 3 brushDef brushes become ordinary brushes the vertex, clip and CSG tools can change" },
  { id: "edit.extractLinked", label: "Extract Linked Groups", run: () => Lg.extractLinkedGroups(), enabled: () => editing() && S.openGroupId.value !== null },
  { id: "edit.separateLinked", label: "Separate Linked Groups", run: () => Lg.separateLinkedGroups(), enabled: () => editing() && hasSelection() },
  { id: "edit.delete", label: "Delete", keys: ["Delete", "Backspace"], run: () => E.deleteSelection(), enabled: () => editing() && hasSelection() },
  {
    id: "edit.flipH",
    label: "Flip Horizontally",
    keys: ["Ctrl+F"],
    run: (pane) => (F.hasFaceSelection() ? F.flipFaces(true) : claimForKeys() && Sh.flipSelection(pane, false)),
    enabled: () => editing() && (hasSelection() || F.hasFaceSelection()),
    hint: "Mirrors along the view's horizontal axis; with faces selected, flips their textures",
  },
  {
    id: "edit.flipV",
    label: "Flip Vertically",
    keys: ["Ctrl+Alt+F"],
    run: (pane) => (F.hasFaceSelection() ? F.flipFaces(false) : claimForKeys() && Sh.flipSelection(pane, true)),
    enabled: () => editing() && (hasSelection() || F.hasFaceSelection()),
  },
  { id: "csg.merge", label: "Convex Merge", keys: ["Ctrl+J"], run: () => Sh.csgMerge(), enabled: () => editing() && hasSelection() },
  { id: "csg.subtract", label: "Subtract", keys: ["Ctrl+K"], run: () => Sh.csgSubtract(), enabled: () => editing() && hasSelection(), hint: "Cuts the selected brushes out of every visible brush they touch" },
  { id: "csg.hollow", label: "Hollow", keys: ["Ctrl+Shift+K"], run: () => Sh.csgHollow(), enabled: () => editing() && hasSelection(), hint: "Walls one grid step thick" },
  { id: "csg.intersect", label: "Intersect", keys: ["Ctrl+L"], run: () => Sh.csgIntersect(), enabled: () => editing() && hasSelection() },
  { id: "tex.reset", label: "Reset Texture Alignment", keys: ["Shift+R"], run: () => F.resetFaces(false), enabled: () => editing() && (hasSelection() || F.hasFaceSelection()) },
  { id: "tex.resetFace", label: "Reset Texture Alignment to Face", keys: ["Alt+Shift+R"], run: () => F.resetFaces(true), enabled: () => editing() && (hasSelection() || F.hasFaceSelection()) },
  { id: "tex.fit", label: "Fit Texture", run: () => F.fitFaces(), enabled: () => editing() && (hasSelection() || F.hasFaceSelection()) },
  { id: "edit.group", label: "Group", keys: ["Ctrl+G"], run: () => O.groupSelection(), enabled: () => editing() && hasSelection() },
  { id: "edit.ungroup", label: "Ungroup", keys: ["Ctrl+Shift+G"], run: () => O.ungroupSelection(), enabled: () => editing() && hasSelection() },
  { id: "edit.renameGroup", label: "Rename Group…", keys: ["Ctrl+Alt+G"], run: () => O.renameGroup(), enabled: () => editing() && hasSelection() },
  { id: "edit.closeGroup", label: "Close Group", run: () => O.closeGroups(), enabled: () => S.openGroupId.value !== null },
  { id: "edit.replaceTexture", label: "Replace Texture…", run: () => (S.dialog.value = "replaceTexture"), enabled: () => editing() },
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
  { id: "select.touching", label: "Select Touching", keys: ["Alt+T", "Ctrl+T"], run: (p) => O.selectByBrushes("touching", p), enabled: hasSelection, hint: "Uses the selected brushes as a volume, then removes them" },
  { id: "select.inside", label: "Select Inside", keys: ["Ctrl+E"], run: (p) => O.selectByBrushes("inside", p), enabled: hasSelection },
  { id: "select.tall", label: "Select Tall", keys: ["Ctrl+Shift+E"], run: (p) => O.selectByBrushes("tall", p), enabled: hasSelection, hint: "In a 2D view: everything inside the selection's outline, at any depth" },

  // View
  { id: "file.loadLeak", label: "Load Point or Portal File…", run: () => ui.openFiles(), enabled: hasDoc, hint: ".pts or .lin (leak trace), .prt (portals)" },
  { id: "file.unloadPoints", label: "Unload Point File", run: () => Lk.unloadPointFile(), enabled: () => S.pointFile.value !== null },
  { id: "file.unloadPortals", label: "Unload Portal File", run: () => Lk.unloadPortalFile(), enabled: () => S.portalFile.value !== null },
  { id: "view.pointNext", label: "Move Camera to Next Point", keys: ["Ctrl+Alt+."], run: () => Lk.stepPoint(1), enabled: () => S.pointFile.value !== null },
  { id: "view.pointPrev", label: "Move Camera to Previous Point", keys: ["Ctrl+Alt+,"], run: () => Lk.stepPoint(-1), enabled: () => S.pointFile.value !== null },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((n): Action[] => [
    { id: `view.bookmark.go.${n}`, label: `Go to Bookmark ${n}`, keys: [`Shift+${n}`], run: () => Bm.goToBookmark(n), enabled: () => Bm.hasBookmark(n) },
    { id: `view.bookmark.save.${n}`, label: `Save Bookmark ${n}`, keys: [`Ctrl+Shift+${n}`], run: () => Bm.saveBookmark(n), enabled: hasDoc },
  ]),
  { id: "view.moveCamera", label: "Move Camera To…", run: () => E.promptMoveCamera() },
  { id: "select.lines", label: "Select by Line Number…", run: () => E.promptSelectLines() },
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
  { id: "view.cycle", label: "Cycle Map View", keys: ["Space"], run: () => (S.walking.value ? undefined : cycleView()) },
  { id: "view.walk", label: "Walk Mode", keys: ["Alt+W"], run: () => W.toggleWalk(), checked: () => S.walking.value, enabled: () => S.currentDoc.value !== undefined, hint: "Walk the map in the 3D view, with gravity and collision" },
  { id: "view.walkSettings", label: "Walk Settings…", run: () => (S.dialog.value = "walk"), enabled: () => S.currentDoc.value !== undefined },
  {
    id: "view.maximize",
    label: "Maximize Current View",
    keys: ["Ctrl+Space"],
    run: (pane) => (S.maximized.value = S.maximized.value ? null : pane),
    checked: () => S.maximized.value !== null,
  },
  { id: "view.isolate", label: "Isolate", keys: ["Ctrl+I"], run: () => O.isolateSelection(), enabled: hasSelection, hint: "Hides everything else, for you only" },
  { id: "view.hide", label: "Hide", keys: ["Ctrl+Alt+I"], run: () => O.hideSelection(), enabled: hasSelection, hint: "For you only; others still see it" },
  { id: "view.showAll", label: "Show All", keys: ["Ctrl+Shift+I"], run: () => O.showAll(), enabled: () => S.hiddenObjects.value.size > 0 },
  { id: "view.showTextures", label: "Show Textures", run: () => C.setShowTextures(!S.showTextures.value), checked: () => S.showTextures.value },
  ...(["all", "selected", "none"] as const).map(
    (m): Action => ({
      id: `view.links.${m}`,
      label: { all: "Show All Links", selected: "Show Links of Selection", none: "Hide Links" }[m],
      run: () => L.setLinkDisplay(m),
      checked: () => S.linkDisplay.value === m,
    }),
  ),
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

  // Tools (TrenchBroom's keys)
  { id: "tool.brush", label: "Brush Tool", keys: ["B"], run: () => T.toggleTool("brush"), enabled: editing, checked: () => S.tool.value === "brush", hint: "Click to place points, Enter builds their convex hull" },
  { id: "tool.clip", label: "Clip Tool", keys: ["C"], run: () => T.toggleTool("clip"), enabled: editing, checked: () => S.tool.value === "clip", hint: "Two points in a 2D view or three on faces in 3D; Enter clips, Ctrl+Enter switches the side kept" },
  { id: "tool.vertex", label: "Vertex Tool", keys: ["V"], run: () => T.toggleTool("vertex"), enabled: editing, checked: () => S.tool.value === "vertex" },
  { id: "tool.edge", label: "Edge Tool", keys: ["E"], run: () => T.toggleTool("edge"), enabled: editing, checked: () => S.tool.value === "edge" },
  { id: "tool.face", label: "Face Tool", keys: ["F"], run: () => T.toggleTool("face"), enabled: editing, checked: () => S.tool.value === "face" },
  { id: "tool.rotate", label: "Rotate Tool", keys: ["R"], run: () => T.toggleTool("rotate"), enabled: editing, checked: () => S.tool.value === "rotate", hint: "Drag in a 2D view to turn about the center; drag the center to move it" },
  { id: "tool.scale", label: "Scale Tool", keys: ["T"], run: () => T.toggleTool("scale"), enabled: editing, checked: () => S.tool.value === "scale", hint: "Drag the box handles: in 3D a side handle scales along its axis, an edge or corner handle in the plane facing you" },
  { id: "tool.shear", label: "Shear Tool", keys: ["G"], run: () => T.toggleTool("shear"), enabled: editing, checked: () => S.tool.value === "shear", hint: "Drag the middle of a box edge in a 2D view" },
  { id: "tool.sweep", label: "Sweep Tool", keys: ["Y"], run: () => T.toggleTool("sweep"), enabled: editing, checked: () => S.tool.value === "sweep", hint: "Shift + click faces first; drag or use the arrow keys to place the yellow cap, Enter fills the gap" },
  { id: "tool.deactivate", label: "Deactivate Current Tool", keys: ["Shift+Esc"], run: () => T.setTool(null), enabled: () => S.tool.value !== null },
  { id: "tool.perform", label: "Perform Clip / Create Brush", keys: ["Return"], run: () => void T.toolKey("enter"), enabled: () => S.tool.value === "clip" || S.tool.value === "brush" },
  { id: "tool.clipSide", label: "Toggle Clip Side", keys: ["Ctrl+Return"], run: () => void T.toolKey("toggle"), enabled: () => S.tool.value === "clip" },

  // Map view controls (keyboard only, as in TrenchBroom's preferences)
  { id: "map.cancel", label: "Cancel", keys: ["Esc"], run: () => ui.cancelDrag() || T.toolKey("cancel") || E.deselectAll() },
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
  { id: "map.dupBack", label: "Duplicate and Move Backward / Up", keys: ["Ctrl+Alt+PgUp", "Ctrl+PgUp"], run: arrow("pgup", true) },
  { id: "map.dupFwd", label: "Duplicate and Move Forward / Down", keys: ["Ctrl+Alt+PgDown", "Ctrl+PgDown"], run: arrow("pgdown", true) },
  { id: "map.texUp", label: "Move Textures Up (Coarse)", keys: ["Shift+Up"], run: coarse("up") },
  { id: "map.texDown", label: "Move Textures Down (Coarse)", keys: ["Shift+Down"], run: coarse("down") },
  { id: "map.texLeft", label: "Move Textures Left (Coarse)", keys: ["Shift+Left"], run: coarse("left") },
  { id: "map.texRight", label: "Move Textures Right (Coarse)", keys: ["Shift+Right"], run: coarse("right") },
  { id: "map.texCCW", label: "Rotate Textures Counter-clockwise (Coarse)", keys: ["Shift+PgUp"], run: coarse("pgup") },
  { id: "map.texCW", label: "Rotate Textures Clockwise (Coarse)", keys: ["Shift+PgDown"], run: coarse("pgdown") },
  { id: "map.rollCW", label: "Roll Objects Clockwise", keys: ["Alt+Up"], run: (p) => turn(p, "roll", true), enabled: () => editing() && (hasSelection() || S.tool.value === "sweep") },
  { id: "map.rollCCW", label: "Roll Objects Counter-clockwise", keys: ["Alt+Down"], run: (p) => turn(p, "roll", false), enabled: () => editing() && (hasSelection() || S.tool.value === "sweep") },
  { id: "map.yawCW", label: "Yaw Objects Clockwise", keys: ["Alt+Left"], run: (p) => turn(p, "yaw", true), enabled: () => editing() && (hasSelection() || S.tool.value === "sweep") },
  { id: "map.yawCCW", label: "Yaw Objects Counter-clockwise", keys: ["Alt+Right"], run: (p) => turn(p, "yaw", false), enabled: () => editing() && (hasSelection() || S.tool.value === "sweep") },
  { id: "map.pitchCW", label: "Pitch Objects Clockwise", keys: ["Alt+PgUp"], run: (p) => turn(p, "pitch", true), enabled: () => editing() && (hasSelection() || S.tool.value === "sweep") },
  { id: "map.pitchCCW", label: "Pitch Objects Counter-clockwise", keys: ["Alt+PgDown"], run: (p) => turn(p, "pitch", false), enabled: () => editing() && (hasSelection() || S.tool.value === "sweep") },

  // Room
  { id: "room.copyLink", label: "Copy Room Link", run: () => void C.copyRoomLink(), enabled: inRoom },
  { id: "room.textures", label: "Upload Room Textures…", run: () => ui.uploadTextures(), enabled: () => inRoom() && editing() },
  { id: "room.panel", label: "Show Room Inspector", run: () => showTab("room"), enabled: inRoom },
  { id: "room.chat", label: "Show Chat", run: () => showInfoTab("chat"), enabled: inRoom },
  { id: "view.mapText", label: "Show Map Text", keys: ["Ctrl+Shift+F"], run: () => {
    showInfoTab("maptext");
    setTimeout(() => document.getElementById("maptext-find")?.focus(), 50);
  }, hint: "The map as .map text, read only, with find" },
  { id: "room.leave", label: "Leave Room", run: () => C.backToLobby(), enabled: inRoom },

  // Help
  { id: "help.shortcuts", label: "Keyboard Shortcuts", keys: ["F1"], run: () => (S.dialog.value = "shortcuts") },
  { id: "help.about", label: "About gullymop", run: () => (S.dialog.value = "about") },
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

export function setToolbarPos(pos: "top" | "bottom"): void {
  S.toolbarPos.value = pos;
  S.persist("toolbarPos", pos);
}

export function setInfoPos(pos: "top" | "bottom"): void {
  S.infoPos.value = pos;
  S.persist("infoPos", pos);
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
    items: ["file.openFolder", "file.openFiles", "file.demo", "-", "file.download", "file.bundle", "file.startRoom", "-", "file.loadLeak", "file.unloadPoints", "file.unloadPortals", "-", "file.preferences", "-", "file.lobby"],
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
      "edit.linkedDuplicate",
      "edit.selectLinked",
      "edit.separateLinked",
      "edit.extractLinked",
      "edit.convertBrushDef",
      "edit.delete",
      "-",
      "edit.flipH",
      "edit.flipV",
      { title: "CSG", items: ["csg.merge", "csg.subtract", "csg.hollow", "csg.intersect"] },
      { title: "Texture", items: ["tex.reset", "tex.resetFace", "tex.fit", "-", "edit.replaceTexture"] },
      "-",
      "edit.group",
      "edit.ungroup",
      "edit.renameGroup",
      "edit.closeGroup",
      "-",
      "edit.textureLock",
    ],
  },
  { title: "Select", items: ["select.all", "select.none", "select.invert", "select.siblings", "-", "select.touching", "select.inside", "select.tall", "-", "select.lines"] },
  {
    title: "View",
    items: [
      {
        title: "Grid",
        items: ["view.showGrid", "view.snap", "-", "view.gridUp", "view.gridDown", "-", ...GRID_SIZES.map((g) => `view.grid.${g}`)],
      },
      { title: "Camera", items: ["view.focus", "view.frameAll", "view.moveCamera", "-", "view.pointNext", "view.pointPrev"] },
      {
        title: "Camera Bookmarks",
        items: [...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `view.bookmark.go.${n}`), "-", ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `view.bookmark.save.${n}`)],
      },
      { title: "Layout", items: ["view.layout.1", "view.layout.2", "view.layout.3", "view.layout.4"] },
      "view.cycle",
      "view.maximize",
      "-",
      "view.isolate",
      "view.hide",
      "view.showAll",
      "-",
      "view.showTextures",
      "view.showFaces",
      { title: "Entity Links", items: ["view.links.all", "view.links.selected", "view.links.none"] },
      "-",
      "view.tab.map",
      "view.tab.entity",
      "view.tab.face",
      "view.tab.room",
      "-",
      "view.toolbar",
      "view.info",
      "view.mapText",
      "-",
      "view.walk",
      "view.walkSettings",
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
      "tool.perform",
      "tool.clipSide",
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
    if (!S.inEditor.value || S.dialog.value || S.prompt.value) {
      if (e.key === "Escape") {
        S.dialog.value = null;
        S.prompt.value = null;
      }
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

/** TrenchBroom's map view context menu: what can be done with the selection, right here. */
export function mapContextItems(): S.ContextMenuItem[] {
  const item = (id: string, label?: string): S.ContextMenuItem => {
    const a = action(id);
    const k = keysFor(a)[0];
    return { label: label ?? a.label, ...(k ? { keys: k } : {}), disabled: a.enabled ? !a.enabled() : false, run: () => a.run(S.focusedPane.value) };
  };
  const sep: S.ContextMenuItem = { separator: true, label: "" };
  const layers = S.built.value?.layers ?? [];
  const items: S.ContextMenuItem[] = [
    item("edit.paste", "Paste Here"),
    item("edit.duplicate"),
    item("edit.delete"),
    sep,
    item("edit.group"),
    item("edit.ungroup"),
    item("edit.renameGroup"),
  ];
  if (S.openGroupId.value) items.push(item("edit.closeGroup"));
  if (layers.length > 1) {
    items.push(sep);
    for (const l of layers) {
      items.push({ label: `Move to Layer “${l.name}”`, disabled: !editing() || !hasSelection(), run: () => O.moveSelectionToLayer(l.id) });
    }
  }
  items.push(
    sep,
    item("view.hide"),
    item("view.isolate"),
    item("view.showAll"),
    sep,
    item("csg.merge"),
    item("csg.subtract"),
    item("csg.hollow"),
    item("csg.intersect"),
    sep,
    item("select.siblings"),
    item("view.focus"),
    { label: "Place an Entity…", disabled: !editing(), run: () => showTab("entity") },
  );
  return items;
}
