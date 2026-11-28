import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { WebSocket } from "ws";
import {
  INIT_ORIGIN,
  createStarterMap,
  docFormat,
  initDocFromMap,
  roots,
  TEXTURE_ORIGIN,
  textureManifest,
  toMapDoc,
  type TextureEntry,
} from "@gullymop/doc";
import { parseMap, type MapDoc } from "@gullymop/mapcore";
import { BlobStore, validTextureName } from "./blobs";
import { DELETED_TTL_MS, MAX_DELETED, trackDeletions, type DeletedItem } from "./deletions";

/** Transactions where the server puts bad texture entries right. */
const GUARD_ORIGIN = "texture-guard";
import type { ServerConfig } from "./config";
import { hashPassword, hashToken, newToken, verifyPassword, type Role } from "./security";

export interface ChatMessage {
  id: string;
  at: number;
  clientId: string;
  name: string;
  text: string;
}

/** A saved copy of the map. The data itself lives in a compressed file next to the room. */
export interface CheckpointInfo {
  id: string;
  at: number;
  label: string;
  auto: boolean;
  /** Who saved it ("auto" for automatic ones). */
  by: string;
  /** Size of the stored file. */
  bytes: number;
  /** Fingerprint of the content, to skip identical automatic saves. */
  digest: string;
  /** Texture files this checkpoint needs, so they are kept. */
  hashes: string[];
}

export interface CheckpointData {
  map: MapDoc;
  textures: Record<string, TextureEntry>;
  /** Yjs state vector at the time (base64), to tell which edits came after. */
  stateVector?: string;
}

/** How many Yjs client ids are remembered per room for "who changed this". */
export const MAX_AUTHORS = 1000;

export const MAX_MANUAL_CHECKPOINTS = 30;
export const MAX_AUTO_CHECKPOINTS = 60;
export const AUTO_CHECKPOINT_MS = 10 * 60 * 1000;

export const CHAT_MAX_LENGTH = 500;
export const CHAT_HISTORY = 200;

export interface RoomMeta {
  id: string;
  name: string;
  createdAt: number;
  lastActivity: number;
  maxEditors: number;
  listed: boolean;
  passwordSalt?: string;
  passwordHash?: string;
  ownerKeyHash: string;
  /** Pinned rooms never expire (set by admins; admin tooling comes later). */
  pinned: boolean;
  /** Recent chat, newest last. */
  chat?: ChatMessage[];
  /** Saved copies of the map, oldest first. */
  checkpoints?: CheckpointInfo[];
  /** Set when the owner lists the map in the public maps list. */
  publicMap?: PublicInfo;
  /** Facts about the map, kept so listings need not load the document. */
  stats?: RoomStats;
  /** Set when the saved map grew past the size limit: nobody can edit any more. */
  full?: boolean;
  /** What was deleted lately, newest last (see deletions.ts). */
  recentlyDeleted?: DeletedItem[];
  /** Last change to the map by someone, and the last time someone downloaded it. */
  editedAt?: number;
  downloadedAt?: number;
  /** Display name behind each Yjs client id ("c" + id) that edited the map, oldest first. */
  authors?: Record<string, string>;
}

export interface RoomStats {
  format: string;
  entities: number;
  brushes: number;
  textures: number;
  /** Texture files the map points at, so unused uploads can be collected. */
  textureHashes: string[];
}

/** How long an editor's seat is kept after their connection drops. */
export const SEAT_HOLD_MS = 2 * 60 * 1000;

/** How long a room's document stays in memory after the last person leaves. */
export const UNLOAD_AFTER_MS = 2 * 60 * 1000;

function statsOf(doc: Y.Doc): RoomStats {
  const r = roots(doc);
  const manifest = textureManifest(doc);
  return {
    format: docFormat(doc),
    entities: r.entities.size,
    brushes: r.primitives.size,
    textures: manifest.size,
    textureHashes: [...new Set([...manifest.values()].map((e) => e.hash))],
  };
}

/**
 * Which automatic checkpoints to drop so history thins out with age: all of
 * the last two hours, the newest of each hour for two days, the newest of
 * each day after that, and never more than MAX_AUTO_CHECKPOINTS.
 */
export function thinAutomatic(autos: Array<{ id: string; at: number }>, now: number): string[] {
  const HOUR = 3_600_000;
  const bucket = (at: number): string => {
    const age = now - at;
    if (age < 2 * HOUR) return `keep:${at}`;
    if (age < 48 * HOUR) return `h:${Math.floor(at / HOUR)}`;
    return `d:${Math.floor(at / (24 * HOUR))}`;
  };
  const newest = new Map<string, { id: string; at: number }>();
  for (const c of autos) {
    const b = bucket(c.at);
    const cur = newest.get(b);
    if (!cur || c.at >= cur.at) newest.set(b, c);
  }
  const kept = new Set([...newest.values()].map((c) => c.id));
  const keptSorted = autos.filter((c) => kept.has(c.id)).sort((a, b) => a.at - b.at);
  for (const c of keptSorted.slice(0, Math.max(0, keptSorted.length - MAX_AUTO_CHECKPOINTS))) kept.delete(c.id);
  return autos.filter((c) => !kept.has(c.id)).map((c) => c.id);
}

export interface ConnInfo {
  clientId: string;
  name: string;
  role: Role;
  awarenessIds: Set<number>;
  /** Address the connection came from (for per-address limits). */
  ip?: string;
  /** Said goodbye before closing: no seat hold. */
  leaving?: boolean;
}

export interface RoomSummary {
  id: string;
  name: string;
  hasPassword: boolean;
  maxEditors: number;
  editors: number;
  spectators: number;
  listed: boolean;
  format: string;
  createdAt: number;
  lastActivity: number;
  /** When the room will be deleted if nobody comes back. */
  expiresAt: number | null;
  /** Persisted by an admin: never expires. */
  pinned: boolean;
  /** Present when the map is listed in public maps. */
  publicMap: { license: string; author: string; featured: boolean; tags: string[] } | null;
  /** The map reached the size limit: nobody can edit. */
  full: boolean;
  /** Someone changed the map since anyone last downloaded it. */
  undownloaded: boolean;
}

export class RoomError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * A room's shared document is only held in memory while it is in use: it is
 * read from disk the first time `doc` is touched, and the manager unloads it
 * again once nobody has been connected for a while.
 */
export class Room {
  private _doc: Y.Doc | null = null;
  private _awareness: Awareness | null = null;
  readonly conns = new Map<WebSocket, ConnInfo>();
  /** When the last connection left, while the document is still loaded. */
  emptySince: number | null = null;
  /** Called when the room becomes read only because it got too big. */
  onFull?: () => void;
  /** Called when the recently deleted list changes (to tell connected people). */
  onDeletedChange?: () => void;
  /** Texture files this room may point at: its uploads, its manifest, its checkpoints. */
  readonly knownHashes = new Set<string>();

  constructor(
    public meta: RoomMeta,
    /** Fills a fresh document from disk and wires it up (set by the manager). */
    private loader: (room: Room, doc: Y.Doc) => void = () => {},
  ) {}

  get loaded(): boolean {
    return this._doc !== null;
  }

  get doc(): Y.Doc {
    if (!this._doc) {
      const doc = new Y.Doc();
      this._doc = doc;
      this._awareness = new Awareness(doc);
      this._awareness.setLocalState(null);
      this.emptySince = null;
      this.loader(this, doc);
    }
    return this._doc;
  }

  get awareness(): Awareness {
    void this.doc;
    return this._awareness!;
  }

  /** Drops the in-memory document (save it first). */
  unload(): void {
    this._awareness?.destroy();
    this._doc?.destroy();
    this._awareness = null;
    this._doc = null;
    this.emptySince = null;
  }

  /** Editors who just lost their connection, and until when their seat waits for them. */
  readonly heldSeats = new Map<string, number>();

  /** Keeps a disconnected editor's seat for a while, so a reload or a network blip does not lose it. */
  holdSeat(clientId: string, now = Date.now()): void {
    this.heldSeats.set(clientId, now + SEAT_HOLD_MS);
  }

  /** Distinct people holding an editor seat: connected, or recently disconnected. */
  editorIds(now = Date.now()): Set<string> {
    const ids = new Set<string>();
    for (const c of this.conns.values()) if (c.role === "editor") ids.add(c.clientId);
    for (const [id, until] of this.heldSeats) {
      if (until > now) ids.add(id);
      else this.heldSeats.delete(id);
    }
    return ids;
  }

  spectatorCount(): number {
    const ids = new Set<string>();
    for (const c of this.conns.values()) if (c.role === "spectator") ids.add(c.clientId);
    return ids.size;
  }

  /** Stores a chat message (trimmed, capped history) and returns it, or null if empty. */
  addChat(clientId: string, name: string, text: string): ChatMessage | null {
    const clean = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, CHAT_MAX_LENGTH);
    if (!clean) return null;
    const message: ChatMessage = { id: randomUUID(), at: Date.now(), clientId, name, text: clean };
    const chat = (this.meta.chat ??= []);
    chat.push(message);
    if (chat.length > CHAT_HISTORY) chat.splice(0, chat.length - CHAT_HISTORY);
    return message;
  }

  /** Removes a chat message (owner or admin). Returns false if there was none. */
  removeChat(id: string): boolean {
    const chat = this.meta.chat ?? [];
    const i = chat.findIndex((m) => m.id === id);
    if (i < 0) return false;
    chat.splice(i, 1);
    return true;
  }

  hasFreeSeat(clientId: string): boolean {
    const editors = this.editorIds();
    return editors.has(clientId) || editors.size < this.meta.maxEditors;
  }

  checkPassword(password: string | undefined): boolean {
    const { passwordSalt, passwordHash } = this.meta;
    if (!passwordSalt || !passwordHash) return true;
    return typeof password === "string" && verifyPassword(password, passwordSalt, passwordHash);
  }
}

export interface CreateRoomInput {
  name: string;
  password?: string | undefined;
  maxEditors?: number | undefined;
  listed?: boolean | undefined;
  mapText?: string | undefined;
  /** If the name is taken, add " 2", " 3"... instead of refusing. */
  autoNumber?: boolean | undefined;
}

/** What makes two room names "the same": ignoring case and extra spaces. */
export const nameKey = (name: string): string => name.trim().replace(/\s+/g, " ").toLowerCase();

export interface PublicInfo {
  license: string;
  /** Credit line shown with the map (and in the downloaded file). */
  author: string;
  publishedAt: number;
  /** Picture of the map (an uploaded file's hash), shown in Public maps. */
  thumb?: string;
  /** Chosen by an admin: listed first, with a badge. */
  featured?: boolean;
  /** Short lower-case words the owner picked, for finding maps (at most MAX_TAGS). */
  tags?: string[];
}

export const MAX_TAGS = 5;

/** Owner-supplied tags, tidied: lower case, letters, digits, spaces and dashes, 24 characters, no repeats. */
export function cleanTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== "string") continue;
    const tag = t.toLowerCase().replace(/[^a-z0-9 -]+/g, "").replace(/\s+/g, " ").trim().slice(0, 24);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

export interface PublicMapSummary {
  id: string;
  name: string;
  author: string;
  license: string;
  format: string;
  entities: number;
  brushes: number;
  textures: number;
  hasPassword: boolean;
  editors: number;
  maxEditors: number;
  lastActivity: number;
  expiresAt: number | null;
  pinned: boolean;
  publishedAt: number;
  thumb: string | null;
  featured: boolean;
  tags: string[];
}

export function cleanName(raw: unknown, fallback: string, max = 60): string {
  const text = typeof raw === "string" ? raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "";
  return text || fallback;
}

export class RoomManager {
  private rooms = new Map<string, Room>();
  private saveTimers = new Map<string, NodeJS.Timeout>();
  readonly blobs: BlobStore;
  private closed = false;
  private checkpointTimer: NodeJS.Timeout | undefined;
  private sweeper: NodeJS.Timeout | undefined;

  constructor(private config: ServerConfig) {
    mkdirSync(this.roomsDir, { recursive: true });
    this.blobs = new BlobStore(join(config.dataDir, "blobs"));
    this.loadAll();
    this.sweeper = setInterval(() => this.sweepExpired(), 10 * 60 * 1000);
    this.sweeper.unref();
    this.checkpointTimer = setInterval(() => {
      this.autoCheckpoints();
      this.unloadIdle();
    }, 60 * 1000);
    this.checkpointTimer.unref();
  }

  private get roomsDir(): string {
    return join(this.config.dataDir, "rooms");
  }

  private loadAll(): void {
    for (const file of readdirSync(this.roomsDir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const meta = JSON.parse(readFileSync(join(this.roomsDir, file), "utf8")) as RoomMeta;
        const room = this.newRoom(meta);
        this.rooms.set(meta.id, room);
        // Rooms saved before stats were kept: read the map once to fill them in.
        if (!meta.stats) {
          meta.stats = statsOf(room.doc);
          this.writeAtomic(join(this.roomsDir, `${meta.id}.json`), JSON.stringify(meta));
          room.unload();
        }
      } catch (e) {
        console.error(`Skipping unreadable room file ${file}:`, e);
      }
    }
  }

  /** Called for every room as it is created or read (server wiring). */
  private onRoomLoaded?: (room: Room) => void;

  /** Wires every room, those already read and those to come. */
  setRoomHook(fn: (room: Room) => void): void {
    this.onRoomLoaded = fn;
    for (const room of this.rooms.values()) fn(room);
  }

  private newRoom(meta: RoomMeta): Room {
    const room = new Room(meta, (room, doc) => {
      const statePath = join(this.roomsDir, `${room.meta.id}.ydoc`);
      if (existsSync(statePath)) Y.applyUpdate(doc, readFileSync(statePath), "load");
      this.attach(room, doc);
    });
    this.onRoomLoaded?.(room);
    return room;
  }

  private attach(room: Room, doc: Y.Doc): void {
    // Remember whose edits are whose, for "revert this person's changes".
    doc.on("update", (update: Uint8Array, origin: unknown) => {
      const conn = origin && typeof origin === "object" ? room.conns.get(origin as WebSocket) : undefined;
      if (!conn) return;
      const authors = (room.meta.authors ??= {});
      for (const client of Y.parseUpdateMeta(update).from.keys()) {
        const key = `c${client}`; // not a bare number, so keys keep insertion order
        if (authors[key] === conn.name) continue;
        delete authors[key];
        authors[key] = conn.name;
        const keys = Object.keys(authors);
        if (keys.length > MAX_AUTHORS) delete authors[keys[0]!];
      }
    });
    trackDeletions(
      doc,
      (origin) => (origin && typeof origin === "object" ? (room.conns.get(origin as WebSocket)?.name ?? null) : null),
      (items) => {
        const now = Date.now();
        const list = (room.meta.recentlyDeleted ?? []).filter((d) => now - d.at < DELETED_TTL_MS);
        list.push(...items);
        room.meta.recentlyDeleted = list.slice(-MAX_DELETED);
        room.onDeletedChange?.();
      },
      (ids) => {
        const list = room.meta.recentlyDeleted;
        if (!list?.length) return;
        const back = new Set(ids);
        const next = list.filter((d) => !back.has(d.id));
        if (next.length !== list.length) {
          room.meta.recentlyDeleted = next;
          room.onDeletedChange?.();
        }
      },
    );
    for (const e of textureManifest(doc).values()) room.knownHashes.add(e.hash);
    for (const cp of room.meta.checkpoints ?? []) for (const h of cp.hashes) room.knownHashes.add(h);
    this.guardTextures(room, doc);
    doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin === "load") return;
      room.meta.lastActivity = Date.now();
      if (origin && typeof origin === "object" && room.conns.has(origin as WebSocket)) room.meta.editedAt = room.meta.lastActivity;
      this.scheduleSave(room);
    });
  }

  private scheduleSave(room: Room): void {
    if (this.closed || this.saveTimers.has(room.meta.id)) return;
    const timer = setTimeout(() => {
      this.saveTimers.delete(room.meta.id);
      try {
        this.saveNow(room);
      } catch (e) {
        console.error(`Could not save room ${room.meta.id}:`, e);
      }
    }, 1500);
    timer.unref();
    this.saveTimers.set(room.meta.id, timer);
  }

  /**
   * The texture list lives in the shared document, so editors can write it.
   * Entries that arrive from clients are kept only if they point at a file this
   * room knows about, with its real size; anything else is put back (or removed).
   */
  private guardTextures(room: Room, doc: Y.Doc): void {
    const map = doc.getMap<TextureEntry>("textures");
    map.observe((event, tr) => {
      if (tr.origin === TEXTURE_ORIGIN || tr.origin === "load" || tr.origin === INIT_ORIGIN || tr.origin === GUARD_ORIGIN) return;
      const fixes: Array<[string, TextureEntry | undefined]> = [];
      for (const [name, change] of event.changes.keys) {
        if (change.action === "delete") continue;
        const e = map.get(name);
        const old = change.action === "update" ? (change.oldValue as TextureEntry | undefined) : undefined;
        if (!this.validEntry(room, name, e)) fixes.push([name, old && this.validEntry(room, name, old) ? old : undefined]);
      }
      if (fixes.length === 0) return;
      doc.transact(() => {
        for (const [name, back] of fixes) {
          if (back) map.set(name, back);
          else map.delete(name);
        }
      }, GUARD_ORIGIN);
    });
  }

  private validEntry(room: Room, name: string, e: unknown): boolean {
    if (!validTextureName(name) || typeof e !== "object" || e === null) return false;
    const { hash, ext, bytes, by, at } = e as Record<string, unknown>;
    if (typeof hash !== "string" || typeof ext !== "string" || typeof bytes !== "number" || typeof by !== "string" || typeof at !== "number") return false;
    if (!room.knownHashes.has(hash) || by.length > 64) return false;
    return this.blobs.size(hash, ext) === bytes;
  }

  private writeAtomic(path: string, data: string | Uint8Array): void {
    const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  }

  saveNow(room: Room): void {
    const timer = this.saveTimers.get(room.meta.id);
    if (timer) {
      clearTimeout(timer);
      this.saveTimers.delete(room.meta.id);
    }
    if (!this.rooms.has(room.meta.id)) return;
    // An unloaded room's document is already on disk as it was last saved.
    if (room.loaded) {
      const state = Y.encodeStateAsUpdate(room.doc);
      this.writeAtomic(join(this.roomsDir, `${room.meta.id}.ydoc`), state);
      if (state.length > this.config.maxRoomBytes && !room.meta.full) {
        room.meta.full = true;
        room.onFull?.();
      }
      room.meta.stats = statsOf(room.doc);
    }
    this.writeAtomic(join(this.roomsDir, `${room.meta.id}.json`), JSON.stringify(room.meta));
  }

  get(id: string): Room | undefined {
    return this.rooms.get(id);
  }

  get count(): number {
    return this.rooms.size;
  }

  create(input: CreateRoomInput): { room: Room; ownerKey: string } {
    if (this.rooms.size >= this.config.maxRooms) throw new RoomError(507, "This server has reached its room limit.");

    let map;
    if (input.mapText !== undefined && input.mapText !== "") {
      if (Buffer.byteLength(input.mapText) > this.config.maxMapBytes) {
        throw new RoomError(413, "That map file is too large.");
      }
      try {
        map = parseMap(input.mapText);
      } catch (e) {
        throw new RoomError(400, `Could not read the map: ${(e as Error).message}`);
      }
    } else {
      map = createStarterMap();
    }

    const name = this.availableName(cleanName(input.name, "Untitled room"), input.autoNumber === true);

    const id = randomBytes(5).toString("hex");
    const ownerKey = newToken();
    const now = Date.now();
    const meta: RoomMeta = {
      id,
      name,
      createdAt: now,
      lastActivity: now,
      maxEditors: Math.max(1, Math.min(input.maxEditors ?? 4, this.config.maxEditorsLimit)),
      listed: input.listed ?? true,
      ownerKeyHash: hashToken(ownerKey),
      pinned: false,
    };
    if (input.password) {
      const { salt, hash } = hashPassword(input.password);
      meta.passwordSalt = salt;
      meta.passwordHash = hash;
    }

    const room = this.newRoom(meta);
    this.rooms.set(id, room);
    initDocFromMap(room.doc, map, INIT_ORIGIN);
    this.saveNow(room);
    return { room, ownerKey };
  }

  summary(room: Room): RoomSummary {
    const { meta } = room;
    return {
      id: meta.id,
      name: meta.name,
      hasPassword: Boolean(meta.passwordHash),
      maxEditors: meta.maxEditors,
      editors: room.editorIds().size,
      spectators: room.spectatorCount(),
      listed: meta.listed,
      format: room.loaded || !meta.stats ? docFormat(room.doc) : meta.stats.format,
      createdAt: meta.createdAt,
      lastActivity: meta.lastActivity,
      pinned: meta.pinned,
      full: meta.full === true,
      undownloaded: (meta.editedAt ?? 0) > (meta.downloadedAt ?? 0),
      publicMap: meta.publicMap
        ? { license: meta.publicMap.license, author: meta.publicMap.author, featured: meta.publicMap.featured === true, tags: meta.publicMap.tags ?? [] }
        : null,
      expiresAt: meta.pinned ? null : meta.lastActivity + this.config.idleDays * 86_400_000,
    };
  }

  list(options: { includeUnlisted?: boolean } = {}): RoomSummary[] {
    return [...this.rooms.values()]
      .filter((r) => r.meta.listed || options.includeUnlisted)
      .map((r) => this.summary(r))
      .sort((a, b) => b.lastActivity - a.lastActivity);
  }

  isOwner(room: Room, ownerKey: string | undefined): boolean {
    return typeof ownerKey === "string" && hashToken(ownerKey) === room.meta.ownerKeyHash;
  }

  delete(id: string): boolean {
    const room = this.rooms.get(id);
    if (!room) return false;
    for (const ws of room.conns.keys()) ws.close(4004, "room deleted");
    const timer = this.saveTimers.get(id);
    if (timer) clearTimeout(timer);
    this.saveTimers.delete(id);
    this.rooms.delete(id);
    room.unload();
    for (const ext of ["json", "ydoc"]) rmSync(join(this.roomsDir, `${id}.${ext}`), { force: true });
    for (const cp of room.meta.checkpoints ?? []) rmSync(this.checkpointPath(id, cp.id), { force: true });
    return true;
  }

  /** Deletes empty, unpinned rooms idle for longer than the configured time. */
  sweepExpired(now = Date.now()): string[] {
    const cutoff = this.config.idleDays * 86_400_000;
    const removed: string[] = [];
    for (const room of [...this.rooms.values()]) {
      if (room.meta.pinned || room.conns.size > 0) continue;
      if (now - room.meta.lastActivity > cutoff) {
        this.delete(room.meta.id);
        removed.push(room.meta.id);
      }
    }
    this.collectBlobs(now);
    return removed;
  }

  private checkpointPath(roomId: string, cpId: string): string {
    return join(this.roomsDir, `${roomId}.cp.${cpId}.json.gz`);
  }

  /**
   * Saves a copy of the map now. Automatic saves are skipped when nothing changed
   * since the last checkpoint. Returns null when skipped.
   */
  createCheckpoint(room: Room, opts: { label?: string; auto: boolean; by: string }): CheckpointInfo | null {
    const list = (room.meta.checkpoints ??= []);
    if (!opts.auto && list.filter((c) => !c.auto).length >= MAX_MANUAL_CHECKPOINTS) {
      throw new RoomError(409, `A room can hold ${MAX_MANUAL_CHECKPOINTS} saved checkpoints. Delete one first.`);
    }
    const map = toMapDoc(room.doc);
    const textures = Object.fromEntries(textureManifest(room.doc));
    const digest = createHash("sha256").update(JSON.stringify({ map, textures })).digest("hex");
    const stateVector = Buffer.from(Y.encodeStateVector(room.doc)).toString("base64");
    const json = JSON.stringify({ map, textures, stateVector } satisfies CheckpointData);
    if (opts.auto && list.at(-1)?.digest === digest) return null;

    const gz = gzipSync(json);
    const id = randomBytes(6).toString("hex");
    this.writeAtomic(this.checkpointPath(room.meta.id, id), gz);
    const info: CheckpointInfo = {
      id,
      at: Date.now(),
      label: cleanName(opts.label, opts.auto ? "Automatic" : "Checkpoint", 60),
      auto: opts.auto,
      by: opts.by,
      bytes: gz.length,
      digest,
      hashes: [...new Set(Object.values(textures).map((t) => t.hash))],
    };
    list.push(info);

    // Thin out the automatic ones as they age.
    for (const old of thinAutomatic(list.filter((c) => c.auto), info.at)) this.removeCheckpoint(room, old);
    this.scheduleSave(room);
    return info;
  }

  readCheckpoint(room: Room, cpId: string): CheckpointData | null {
    if (!room.meta.checkpoints?.some((c) => c.id === cpId)) return null;
    const path = this.checkpointPath(room.meta.id, cpId);
    if (!existsSync(path)) return null;
    return JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as CheckpointData;
  }

  removeCheckpoint(room: Room, cpId: string): boolean {
    const list = room.meta.checkpoints;
    const index = list?.findIndex((c) => c.id === cpId) ?? -1;
    if (!list || index < 0) return false;
    list.splice(index, 1);
    rmSync(this.checkpointPath(room.meta.id, cpId), { force: true });
    this.scheduleSave(room);
    return true;
  }

  /**
   * Saves automatic checkpoints: when something changed and the last checkpoint is
   * ten minutes old, or when everyone has left and the room has been quiet for two minutes.
   */
  autoCheckpoints(now = Date.now()): string[] {
    const made: string[] = [];
    for (const room of this.rooms.values()) {
      // Unloaded rooms got their checkpoint when they were unloaded.
      if (!room.loaded) continue;
      const last = room.meta.checkpoints?.at(-1);
      const since = now - (last?.at ?? room.meta.createdAt);
      const quiet = room.conns.size === 0 && now - room.meta.lastActivity >= 2 * 60 * 1000;
      if (room.meta.lastActivity <= (last?.at ?? 0)) continue;
      if (since < AUTO_CHECKPOINT_MS && !quiet) continue;
      try {
        if (this.createCheckpoint(room, { auto: true, by: "auto" })) made.push(room.meta.id);
      } catch (e) {
        console.error(`Automatic checkpoint failed for room ${room.meta.id}:`, e);
      }
    }
    return made;
  }

  /**
   * Saves and drops the documents of rooms nobody has been connected to for
   * UNLOAD_AFTER_MS, after taking the automatic checkpoint a quiet room gets.
   */
  unloadIdle(now = Date.now()): string[] {
    const unloaded: string[] = [];
    for (const room of this.rooms.values()) {
      if (!room.loaded) continue;
      if (room.conns.size > 0) {
        room.emptySince = null;
        continue;
      }
      room.emptySince ??= now;
      if (now - room.emptySince < UNLOAD_AFTER_MS) continue;
      try {
        const last = room.meta.checkpoints?.at(-1);
        if (room.meta.lastActivity > (last?.at ?? 0)) this.createCheckpoint(room, { auto: true, by: "auto" });
      } catch (e) {
        console.error(`Automatic checkpoint failed for room ${room.meta.id}:`, e);
      }
      try {
        this.saveNow(room);
      } catch (e) {
        console.error(`Could not save room ${room.meta.id}; keeping it loaded:`, e);
        continue;
      }
      room.unload();
      unloaded.push(room.meta.id);
    }
    return unloaded;
  }

  /** How many rooms have their document in memory. */
  get loadedCount(): number {
    let n = 0;
    for (const room of this.rooms.values()) if (room.loaded) n++;
    return n;
  }

  /** Every texture file some room still points at. */
  referencedHashes(): Set<string> {
    const hashes = new Set<string>();
    for (const room of this.rooms.values()) {
      if (room.loaded || !room.meta.stats) for (const entry of textureManifest(room.doc).values()) hashes.add(entry.hash);
      else for (const h of room.meta.stats.textureHashes) hashes.add(h);
      for (const cp of room.meta.checkpoints ?? []) for (const h of cp.hashes) hashes.add(h);
      if (room.meta.publicMap?.thumb) hashes.add(room.meta.publicMap.thumb);
    }
    return hashes;
  }

  /** Deletes uploaded files no room uses any more (and that are at least an hour old). */
  collectBlobs(now = Date.now(), minAgeMs = 3_600_000): number {
    return this.blobs.collect(this.referencedHashes(), minAgeMs, now);
  }

  nameTaken(name: string): boolean {
    const key = nameKey(name);
    return [...this.rooms.values()].some((r) => nameKey(r.meta.name) === key);
  }

  /** The name to use: itself if free; otherwise numbered (when allowed) or a 409 error. */
  private availableName(name: string, autoNumber: boolean): string {
    if (!this.nameTaken(name)) return name;
    if (!autoNumber) throw new RoomError(409, `A room called “${name}” already exists. Pick a different name.`);
    for (let n = 2; n < 1000; n++) {
      const candidate = `${name.slice(0, 55)} ${n}`;
      if (!this.nameTaken(candidate)) return candidate;
    }
    throw new RoomError(409, "Could not find a free name for this room.");
  }

  /** Lists or unlists the room's map in public maps. */
  setPublic(room: Room, info: { license: string; author: string; tags?: string[] } | null): void {
    if (info) {
      const old = room.meta.publicMap;
      room.meta.publicMap = {
        license: info.license,
        author: info.author,
        publishedAt: old?.publishedAt ?? Date.now(),
        ...(old?.thumb ? { thumb: old.thumb } : {}),
        ...(old?.featured ? { featured: true } : {}),
        ...(info.tags?.length ? { tags: info.tags } : {}),
      };
    } else {
      delete room.meta.publicMap;
    }
    this.saveNow(room);
  }

  publicSummary(room: Room): PublicMapSummary | null {
    const pub = room.meta.publicMap;
    if (!pub) return null;
    const stats = room.loaded || !room.meta.stats ? statsOf(room.doc) : room.meta.stats;
    return {
      id: room.meta.id,
      name: room.meta.name,
      author: pub.author,
      license: pub.license,
      format: stats.format,
      entities: stats.entities,
      brushes: stats.brushes,
      textures: stats.textures,
      hasPassword: Boolean(room.meta.passwordHash),
      editors: room.editorIds().size,
      maxEditors: room.meta.maxEditors,
      lastActivity: room.meta.lastActivity,
      expiresAt: room.meta.pinned ? null : room.meta.lastActivity + this.config.idleDays * 86_400_000,
      pinned: room.meta.pinned,
      publishedAt: pub.publishedAt,
      thumb: pub.thumb ?? null,
      featured: pub.featured === true,
      tags: pub.tags ?? [],
    };
  }

  /** Admin: feature a public map (listed first) or stop featuring it. */
  setFeatured(room: Room, featured: boolean): void {
    if (!room.meta.publicMap) throw new RoomError(409, "Only public maps can be featured.");
    if (featured) room.meta.publicMap.featured = true;
    else delete room.meta.publicMap.featured;
    this.saveNow(room);
  }

  listPublic(): PublicMapSummary[] {
    return [...this.rooms.values()]
      .map((r) => this.publicSummary(r))
      .filter((p): p is PublicMapSummary => p !== null)
      .sort((a, b) => Number(b.featured) - Number(a.featured) || b.lastActivity - a.lastActivity);
  }

  /** Sets the public map's picture (the room must be public). */
  setThumbnail(room: Room, hash: string): void {
    if (!room.meta.publicMap) throw new RoomError(409, "Make the map public first.");
    room.meta.publicMap.thumb = hash;
    this.saveNow(room);
  }

  /** Admin: keep a room forever (or let it expire again). */
  setPinned(room: Room, pinned: boolean): void {
    room.meta.pinned = pinned;
    this.saveNow(room);
  }

  /** Someone downloaded the map: the work so far is safe on their computer. */
  markDownloaded(room: Room): void {
    room.meta.downloadedAt = Date.now();
    this.scheduleSave(room);
  }

  touch(room: Room): void {
    room.meta.lastActivity = Date.now();
    this.scheduleSave(room);
  }

  shutdown(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    if (this.checkpointTimer) clearInterval(this.checkpointTimer);
    for (const room of this.rooms.values()) {
      if (room.loaded) this.saveNow(room);
    }
    // From here on nothing is written (closing connections would otherwise schedule new saves).
    this.closed = true;
    for (const timer of this.saveTimers.values()) clearTimeout(timer);
    this.saveTimers.clear();
    for (const room of this.rooms.values()) {
      for (const ws of room.conns.keys()) ws.close(1001, "server shutting down");
    }
  }
}
