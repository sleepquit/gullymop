import { identitySweep, type SweepParams, type SweepTransform } from "../sweep";
import { computed, signal } from "@preact/signals";
import type { Bounds, EntityIndex, GameConfig, MapDoc } from "@gullymop/mapcore";
import type { CheckpointSummary, License, PublicMapSummary, RoomSummary } from "../api";
import type { BuiltScene } from "../meshbuild";
import { emptySelection, type Selection } from "../selection";
import type { ChatMessage, Peer, Session } from "../session";
import type { LayoutCount, PaneKind } from "../views";

/**
 * Application state as signals. Components read `.value` and re-render when
 * it changes; the controller modules write them.
 */

export type Mode = "lobby" | "joining" | "local" | "public" | "room";
export type InspectorTab = "map" | "entity" | "face" | "room";
export type InfoTab = "chat" | "console" | "issues" | "maptext";
export type Level = "info" | "warn" | "error";

export interface LogEntry {
  id: number;
  at: number;
  level: Level;
  text: string;
}

export interface Reviewing {
  info: CheckpointSummary;
  map: MapDoc;
  textures: Record<string, { hash: string; ext: string; bytes: number; by: string; at: number }>;
  /** Yjs state vector when it was saved (base64); missing on old checkpoints. */
  stateVector?: string;
  /** Names behind Yjs client ids ("c" + id). */
  authors: Record<string, string>;
  /** Recent deletions, with who made them. */
  deleted: Array<{ id: string; by: string; at: number }>;
}

const stored = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(`gullymop.${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
};

export const persist = (key: string, value: unknown): void => {
  try {
    localStorage.setItem(`gullymop.${key}`, JSON.stringify(value));
  } catch {
    /* private mode */
  }
};

// ---- where the user is ----------------------------------------------------------
export const mode = signal<Mode>(/#room=[A-Za-z0-9]+/.test(location.hash) ? "joining" : "lobby");
export const session = signal<Session | undefined>(undefined);
/** A public map being looked at (read only), outside any room. */
export const publicView = signal<{ map: PublicMapSummary; doc: MapDoc } | undefined>(undefined);
export const userName = signal<string>(stored<string>("name", ""));

// ---- the map ------------------------------------------------------------------------
export const currentDoc = signal<MapDoc | undefined>(undefined);
export const built = signal<BuiltScene | undefined>(undefined);
export const selection = signal<Selection>(emptySelection());
/**
 * Selected brush faces, as "brushId/faceId". TrenchBroom selects either
 * objects or faces, never both: setting one clears the other.
 */
export const faceSelection = signal<Set<string>>(new Set());

/** The modal tool, as in TrenchBroom's toolbar (null: select, move, draw and extrude). */
export type Tool = "brush" | "clip" | "vertex" | "edge" | "face" | "rotate" | "scale" | "shear" | "sweep";
export const tool = signal<Tool | null>(null);
/** Sweep tool: where the destination cap is, and how the gap is filled. */
export const sweepTransform = signal<SweepTransform>(identitySweep());
export const sweepParams = signal<SweepParams>(stored("sweepParams", { segments: 8, iterations: 1, path: "arc", snapToInteger: true }));
/** Clip tool: placed points and which side to keep. */
export const clipPoints = signal<Array<[number, number, number]>>([]);
export const clipSide = signal<"front" | "back" | "both">("front");
/** Clip tool: in 2D views the clip plane is perpendicular to the view the points were placed in. */
export const clipView = signal<PaneKind | null>(null);
/** Vertex, edge and face tools: selected handles (positions as "x,y,z"). */
export const handleSelection = signal<Set<string>>(new Set());
/** Brush tool: points placed so far. */
export const brushPoints = signal<Array<[number, number, number]>>([]);
/** Rotate and scale tools: the center they work about (null: center of the selection). */
export const toolCenter = signal<[number, number, number] | null>(null);
export const rotateAngle = signal<number>(15);
export const rotateAxis = signal<0 | 1 | 2>(2);
/** Bounds of the most recent selection; new brushes drawn in 2D take their depth from it. */
export const lastSelectionBounds = signal<Bounds | null>(null);
export const hiddenLayers = signal<Set<string>>(new Set());
/** Objects hidden with View › Hide / Isolate (just for you, like layer visibility). */
export const hiddenObjects = signal<Set<string>>(new Set());
/** Layer new brushes and entities go into (TrenchBroom's current layer). */
export const currentLayer = signal<string>("default");
/** `_tb_id` of the open group, if any. */
export const openGroupId = signal<string | null>(null);
export const textureStats = signal({ used: 0, found: 0 });
/** TrenchBroom's "current material": what new brushes get. */
export const currentTexture = signal<string | undefined>(undefined);
export const mapLabel = signal<string>("");

// ---- game resources --------------------------------------------------------------
export const gameConfig = signal<GameConfig | undefined>(undefined);
export const entityDefs = signal<EntityIndex | undefined>(undefined);
export const fgdClassCount = signal(0);
export const localMaps = signal<string[]>([]);
export const selectedMap = signal<string | undefined>(undefined);
export const demoMode = signal(false);
/** Bumped when the local folder or room textures change, so the texture browser refreshes. */
export const textureVersion = signal(0);

// ---- view settings (remembered) ------------------------------------------------
export const grid = signal<number>(stored("grid", 8));
export const snapToGrid = signal<boolean>(stored("snap", true));
export const showGrid = signal<boolean>(stored("showGrid", true));
export const layout = signal<LayoutCount>(stored<LayoutCount>("layout", 4));
export const cycle = signal(0);
export const maximized = signal<PaneKind | null>(null);
export const focusedPane = signal<PaneKind>("3d");
export const showTextures = signal<boolean>(stored("showTextures", true));
export const showFaces = signal<boolean>(stored("showFaces", true));
/** A loaded point file (leak trace) and the point the camera was last moved to. */
export const pointFile = signal<{ name: string; points: [number, number, number][]; index: number } | null>(null);
/** A loaded portal file. */
export const portalFile = signal<{ name: string; polygons: [number, number, number][][] } | null>(null);
export type LinkDisplay = "all" | "selected" | "none";
/** Entity link lines: every link, only those connected to the selection, or none. */
export const linkDisplay = signal<LinkDisplay>(stored("linkDisplay", "selected"));
export const inspectorTab = signal<InspectorTab>("entity");
/** Active tab of the left dock (tabs can be moved to either side). */
export const leftTab = signal<InspectorTab>("map");
export type DockSide = "left" | "right";
export const TAB_IDS: InspectorTab[] = ["map", "entity", "face", "room"];
export const tabSide = signal<Record<InspectorTab, DockSide>>({
  map: "right",
  entity: "right",
  face: "right",
  room: "right",
  ...stored<Partial<Record<InspectorTab, DockSide>>>("tabSide", {}),
});
/** gullymop's own spin: the toolbar is centered unless the user wants TrenchBroom's left alignment. */
export const toolbarAlign = signal<"center" | "left">(stored("toolbarAlign", "center"));
/** Toolbar above the views (TrenchBroom) or below them. */
export const toolbarPos = signal<"top" | "bottom">(stored("toolbarPos", "top"));
/** Info panel (chat, console, issues) below the views (TrenchBroom) or above them. */
export const infoPos = signal<"top" | "bottom">(stored("infoPos", "bottom"));

// ---- mouse and camera preferences --------------------------------------------
export const lookSensitivity = signal<number>(stored("lookSensitivity", 1));
export const invertLook = signal<boolean>(stored("invertLook", false));
export const fov = signal<number>(stored("fov", 90));
export const wheelTowardCursor = signal<boolean>(stored("wheelTowardCursor", false));
/** User key bindings, by action id (overrides the defaults). */
export const keyOverrides = signal<Record<string, string[]>>(stored("keys", {}));
export const infoTab = signal<InfoTab>("console");
export const showInspector = signal<boolean>(stored("showInspector", true));
export const showInfo = signal<boolean>(stored("showInfo", true));
/** View › Walk Mode is on. */
export const walking = signal(false);
/** Your own walk collision settings: entity classes switched on or off, and group name rules. */
export const walkClassRules = signal<Record<string, boolean>>(stored<Record<string, boolean>>("walkClassRules", {}));
export const walkGroupRules = signal<Array<{ pattern: string; collide: boolean }>>(stored<Array<{ pattern: string; collide: boolean }>>("walkGroupRules", []));
/** New chat messages also show over the views for a few seconds. */
export const chatInViews = signal<boolean>(stored("chatInViews", true));
/** Chat messages shown over the views right now. */
export const chatToasts = signal<Array<{ id: string; name: string; text: string; clientId: string }>>([]);
export const showToolbar = signal<boolean>(stored("showToolbar", true));
export const textureLock = signal<boolean>(true);

// ---- messages ------------------------------------------------------------------------
export const log = signal<LogEntry[]>([]);
export const unreadConsole = signal(0);
let logId = 0;
export function logMessage(level: Level, text: string): void {
  log.value = [...log.value.slice(-300), { id: ++logId, at: Date.now(), level, text }];
  if (infoTab.value !== "console" || !showInfo.value) unreadConsole.value++;
}
/** A short notice shown in the status bar (and kept in the console). */
export const notice = signal<{ level: Level; text: string } | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
export function notify(level: Level, text: string): void {
  logMessage(level, text);
  notice.value = { level, text };
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = null), level === "info" ? 4000 : 8000);
}

// ---- room ----------------------------------------------------------------------------
export const roomInfo = signal<RoomSummary | undefined>(undefined);
export const connection = signal<string>("");
export const peers = signal<Peer[]>([]);
export const chat = signal<ChatMessage[]>([]);
export const unreadChat = signal(0);
export const checkpoints = signal<CheckpointSummary[]>([]);
export const reviewing = signal<Reviewing | undefined>(undefined);
/** Bumped whenever a point entity model finishes loading (for previews). */
export const modelVersion = signal(0);
/** In a room: changes were made since anyone last downloaded the map. */
export const undownloaded = signal(false);
export const roomTextures = signal<Array<[string, { hash: string; ext: string; bytes: number; by: string; at: number }]>>([]);
export const isAdmin = signal(false);
/** Objects outside the soft map bounds (shown in Issues). */
export interface OutOfBounds {
  id: string;
  label: string;
  center: [number, number, number];
}
export const outOfBounds = signal<OutOfBounds[]>([]);
/** What was deleted from the room lately (newest last). */
export const recentlyDeleted = signal<import("../session").DeletedItem[]>([]);
/** People whose chat messages you hid (their client ids). */
export const mutedPeople = signal<Set<string>>(new Set(stored<string[]>("mutedPeople", [])));

// ---- lobby -----------------------------------------------------------------------------
export const rooms = signal<RoomSummary[] | null>(null);
export const roomsError = signal<string>("");
export const publicMaps = signal<PublicMapSummary[] | null>(null);
export const lobbyMessage = signal<string>("");
export const pendingFocusRoom = signal<string | undefined>(undefined);
export const serverConfig = signal<{ idleDays: number; maxEditorsLimit: number; allowUnlisted: boolean; licenses: License[] } | undefined>(
  undefined,
);
export const licenses = computed(() => serverConfig.value?.licenses ?? []);
export const idleDays = computed(() => serverConfig.value?.idleDays ?? 7);

// ---- derived ------------------------------------------------------------------------
export const inEditor = computed(() => mode.value !== "lobby");
/** Bumped whenever the shared document changes or the session's state does. */
export const docTick = signal(0);
export const canEdit = computed(() => {
  const s = session.value;
  void connection.value;
  void docTick.value;
  return s !== undefined && s.role === "editor" && s.ready;
});
export const isSpectator = computed(() => session.value?.role === "spectator");

export interface ContextMenuItem {
  label: string;
  run?: () => void;
  disabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  keys?: string;
}
/** A popup menu at a screen position (right click on tabs, the toolbar or a map view). */
export const contextMenu = signal<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

/** UI dialogs. */
export const dialog = signal<null | "shortcuts" | "about" | "preferences" | "replaceTexture" | "report" | "walk">(null);
/** Files dropped (or opened) while in a room: what to offer to do with them. */
export const dropOffer = signal<{
  maps: string[];
  images: number;
  /** Set when the first map is in another format than the room's: what converting it does. */
  conversion?: { from: string; to: string; faces: number; approximated: number };
} | null>(null);
/** The room the Report dialog is about. */
export const reportTarget = signal<{ id: string; name: string } | null>(null);
/** A one-line text prompt (rename layer or group, new layer name). */
export const prompt = signal<{ title: string; label: string; value: string; ok: (v: string) => void } | null>(null);

/** Where the mouse last was over a map view (for paste and the view's context menu). Not reactive. */
export const mouse: { pane: PaneKind | null; x: number; y: number } = { pane: null, x: 0, y: 0 };
