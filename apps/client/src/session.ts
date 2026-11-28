import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import {
  MapDocReader,
  createUndoManager,
  isInitialized,
  observeTextures,
  textureManifest,
  type TextureEntry,
} from "@gullymop/doc";
import type { Entity, MapDoc, Primitive } from "@gullymop/mapcore";
import { authed, fetchTexture, joinRoom, uploadTexture, type CheckpointSummary, type RoomSummary, type UploadedTexture } from "./api";

/** What each person shares with everyone else through Yjs awareness. */
export interface PresenceState {
  user: { name: string; color: string; clientId: string };
  camera?: { position: [number, number, number]; direction: [number, number, number] };
  selection?: { entities: string[]; brushes: string[] };
  /** Ids of what this person is dragging right now (a soft claim). */
  busy?: string[];
}

export interface DeletedItem {
  id: string;
  kind: "brush" | "entity";
  label: string;
  parentId?: string;
  by: string;
  at: number;
  data: Primitive | Entity;
}

export interface Peer {
  awarenessId: number;
  clientId: string;
  name: string;
  color: string;
  camera?: PresenceState["camera"];
  selection?: PresenceState["selection"];
  busy?: string[];
}

/**
 * Collaborator colors. None is red, orange or amber, so nobody's outline can
 * be mistaken for your own selection (red, as in TrenchBroom) or a history
 * highlight (amber).
 */
const COLORS = ["#4dabf7", "#51cf66", "#b197fc", "#22b8cf", "#a9e34b", "#748ffc", "#63e6be", "#e599f7"];

export function colorFor(clientId: string): string {
  let h = 0;
  for (let i = 0; i < clientId.length; i++) h = (h * 31 + clientId.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length]!;
}

/** One id per browser tab, so two tabs of the same browser count as two people. */
export function tabClientId(): string {
  try {
    let id = sessionStorage.getItem("gullymop.clientId");
    if (!id) {
      id = crypto.randomUUID().replace(/-/g, "");
      sessionStorage.setItem("gullymop.clientId", id);
    }
    return id;
  } catch {
    return crypto.randomUUID().replace(/-/g, "");
  }
}

export interface ChatMessage {
  id: string;
  at: number;
  clientId: string;
  name: string;
  text: string;
}

const MESSAGE_CHAT = 2;
/** Custom: "I am leaving on purpose" (the server then frees the seat at once). */
const MESSAGE_LEAVE = 3;

export type ConnectionState = "connecting" | "connected" | "disconnected";

export class Session {
  readonly doc = new Y.Doc();
  private reader: MapDocReader;
  /** The room became read only (it got too big). */
  onReadOnly?: (reason: string) => void;
  /** The room's recently deleted list changed. */
  onDeletedChanged?: () => void;
  /** A message the owner or an admin removed. */
  onChatRemoved?: (id: string) => void;
  readonly undo: Y.UndoManager;
  /** Becomes "spectator" if the room turns read only while you are in it. */
  role: "editor" | "spectator";
  room: RoomSummary;
  state: ConnectionState = "connecting";
  synced = false;

  onDoc: (() => void) | undefined;
  onPeers: (() => void) | undefined;
  onState: (() => void) | undefined;
  onChat: ((fresh: ChatMessage[]) => void) | undefined;
  onTextures: (() => void) | undefined;
  chat: ChatMessage[] = [];

  private provider: WebsocketProvider;
  private presence: PresenceState;

  private constructor(
    readonly roomId: string,
    private ticket: string,
    role: "editor" | "spectator",
    room: RoomSummary,
    user: PresenceState["user"],
  ) {
    this.role = role;
    this.room = room;
    this.presence = { user };
    this.undo = createUndoManager(this.doc);
    this.reader = new MapDocReader(this.doc);

    const base = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
    this.provider = new WebsocketProvider(base, roomId, this.doc, { params: { ticket } });
    this.provider.awareness.setLocalState(this.presence);

    this.provider.on("status", (e: { status: ConnectionState }) => {
      this.state = e.status;
      this.onState?.();
    });
    this.provider.on("sync", (synced: boolean) => {
      this.synced = synced;
      this.onDoc?.();
      this.onState?.();
    });
    this.provider.messageHandlers[MESSAGE_CHAT] = (_enc, decoder) => {
      const data = JSON.parse(decoding.readVarString(decoder)) as
        | { t: "history"; messages: ChatMessage[] }
        | { t: "msg"; message: ChatMessage }
        | { t: "delete"; id: string }
        | { t: "deleted" }
        | { t: "readonly"; reason: string };
      if (data.t === "readonly") {
        this.role = "spectator";
        this.onReadOnly?.(data.reason);
        this.onState?.();
        return;
      }
      if (data.t === "deleted") {
        this.onDeletedChanged?.();
        return;
      }
      if (data.t === "delete") {
        this.chat = this.chat.filter((m) => m.id !== data.id);
        this.onChatRemoved?.(data.id);
        return;
      }
      const fresh = data.t === "history" ? data.messages : [data.message];
      const known = new Set(this.chat.map((m) => m.id));
      const added = fresh.filter((m) => !known.has(m.id));
      this.chat = [...this.chat, ...added].slice(-200);
      if (added.length > 0) this.onChat?.(added);
    };
    this.provider.awareness.on("change", () => this.onPeers?.());
    this.doc.on("update", () => this.onDoc?.());
    observeTextures(this.doc, () => this.onTextures?.());
  }

  static async join(
    roomId: string,
    input: { name: string; password?: string; spectate?: boolean },
  ): Promise<Session> {
    const clientId = tabClientId();
    const result = await joinRoom(roomId, { clientId, ...input });
    return new Session(roomId, result.ticket, result.role, result.room, {
      name: input.name || "Guest",
      color: colorFor(clientId),
      clientId,
    });
  }

  get ready(): boolean {
    return this.synced && isInitialized(this.doc);
  }

  /** The map as plain objects; primitives that did not change are reused (and frozen). */
  mapDoc(): MapDoc {
    return this.reader.read();
  }

  get user(): PresenceState["user"] {
    return this.presence.user;
  }

  setCamera(position: [number, number, number], direction: [number, number, number]): void {
    this.presence = { ...this.presence, camera: { position, direction } };
    this.provider.awareness.setLocalState(this.presence);
  }

  /** Tells others what you are dragging (null when you let go). */
  setBusy(ids: string[] | null): void {
    const { busy: _old, ...rest } = this.presence;
    this.presence = ids && ids.length ? { ...rest, busy: ids.slice(0, 200) } : rest;
    this.provider.awareness.setLocalState(this.presence);
  }

  setSelection(entities: string[], brushes: string[]): void {
    // Others see up to 1,000 selected things (presence stays small).
    this.presence = { ...this.presence, selection: { entities: entities.slice(0, 1000), brushes: brushes.slice(0, Math.max(0, 1000 - entities.length)) } };
    this.provider.awareness.setLocalState(this.presence);
  }

  peers(): Peer[] {
    const out: Peer[] = [];
    const seen = new Set<string>();
    for (const [awarenessId, raw] of this.provider.awareness.getStates()) {
      const s = raw as Partial<PresenceState>;
      if (awarenessId === this.doc.clientID || !s.user) continue;
      if (s.user.clientId === this.presence.user.clientId) continue;
      if (seen.has(s.user.clientId)) continue;
      seen.add(s.user.clientId);
      out.push({
        awarenessId,
        clientId: s.user.clientId,
        name: s.user.name,
        color: s.user.color,
        ...(s.camera ? { camera: s.camera } : {}),
        ...(s.selection ? { selection: s.selection } : {}),
        ...(Array.isArray(s.busy) ? { busy: s.busy } : {}),
      });
    }
    return out;
  }

  /** The room's shared textures, by name. */
  textureEntries(): Map<string, TextureEntry> {
    return textureManifest(this.doc);
  }

  fetchTextureBlob = (hash: string): Promise<Blob> => fetchTexture(this.roomId, this.ticket, hash);

  upload(name: string, file: Blob, ext: string): Promise<UploadedTexture> {
    return uploadTexture(this.roomId, this.ticket, name, file, ext);
  }

  /** What was deleted from the room lately (newest last). */
  async listDeleted(): Promise<DeletedItem[]> {
    return (await authed<{ items: DeletedItem[] }>("GET", `/api/rooms/${this.roomId}/deleted`, this.ticket)).items;
  }

  async listCheckpoints(): Promise<CheckpointSummary[]> {
    return (await authed<{ checkpoints: CheckpointSummary[] }>("GET", `/api/rooms/${this.roomId}/checkpoints`, this.ticket)).checkpoints;
  }

  /** Tells the server the map was downloaded (so expiry warnings can tell). */
  async markDownloaded(): Promise<void> {
    await authed("POST", `/api/rooms/${this.roomId}/downloaded`, this.ticket, {});
  }

  async createCheckpoint(label: string): Promise<CheckpointSummary | null> {
    return (
      await authed<{ checkpoint: CheckpointSummary | null }>("POST", `/api/rooms/${this.roomId}/checkpoints`, this.ticket, { label })
    ).checkpoint;
  }

  getCheckpoint(id: string): Promise<{
    checkpoint: CheckpointSummary;
    map: MapDoc;
    textures: Record<string, TextureEntry>;
    stateVector?: string;
    authors?: Record<string, string>;
    deleted?: Array<{ id: string; by: string; at: number }>;
  }> {
    return authed("GET", `/api/rooms/${this.roomId}/checkpoints/${id}`, this.ticket);
  }

  async deleteCheckpoint(id: string): Promise<void> {
    await authed("DELETE", `/api/rooms/${this.roomId}/checkpoints/${id}`, this.ticket);
  }

  /** Sends a chat line. Returns false if the connection is down. */
  sendChat(text: string): boolean {
    const ws = this.provider.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_CHAT);
    encoding.writeVarString(enc, text);
    ws.send(encoding.toUint8Array(enc));
    return true;
  }

  leave(): void {
    const ws = this.provider.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_LEAVE);
      ws.send(encoding.toUint8Array(enc));
    }
    this.provider.awareness.setLocalState(null);
    this.provider.destroy();
    this.undo.destroy();
    this.reader.destroy();
    this.doc.destroy();
  }
}
