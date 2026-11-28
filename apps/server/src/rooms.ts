import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { WebSocket } from "ws";
import { INIT_ORIGIN, createStarterMap, initDocFromMap, textureManifest, toMapDoc } from "@gullymop/doc";
import { parseMap } from "@gullymop/mapcore";
import { BlobStore } from "./blobs";
import type { ServerConfig } from "./config";
import { hashPassword, hashToken, newToken, verifyPassword, type Role } from "./security";

export interface ChatMessage {
  id: string;
  at: number;
  clientId: string;
  name: string;
  text: string;
}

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
}

export interface ConnInfo {
  clientId: string;
  name: string;
  role: Role;
  awarenessIds: Set<number>;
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
}

export class RoomError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class Room {
  readonly doc = new Y.Doc();
  readonly awareness = new Awareness(this.doc);
  readonly conns = new Map<WebSocket, ConnInfo>();

  constructor(public meta: RoomMeta) {
    this.awareness.setLocalState(null);
  }

  /** Distinct people currently holding an editor seat. */
  editorIds(): Set<string> {
    const ids = new Set<string>();
    for (const c of this.conns.values()) if (c.role === "editor") ids.add(c.clientId);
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
  private sweeper: NodeJS.Timeout | undefined;

  constructor(private config: ServerConfig) {
    mkdirSync(this.roomsDir, { recursive: true });
    this.blobs = new BlobStore(join(config.dataDir, "blobs"));
    this.loadAll();
    this.sweeper = setInterval(() => this.sweepExpired(), 10 * 60 * 1000);
    this.sweeper.unref();
  }

  private get roomsDir(): string {
    return join(this.config.dataDir, "rooms");
  }

  private loadAll(): void {
    for (const file of readdirSync(this.roomsDir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const meta = JSON.parse(readFileSync(join(this.roomsDir, file), "utf8")) as RoomMeta;
        const room = new Room(meta);
        const statePath = join(this.roomsDir, `${meta.id}.ydoc`);
        if (existsSync(statePath)) Y.applyUpdate(room.doc, readFileSync(statePath), "load");
        this.attach(room);
        this.rooms.set(meta.id, room);
      } catch (e) {
        console.error(`Skipping unreadable room file ${file}:`, e);
      }
    }
  }

  private attach(room: Room): void {
    room.doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin === "load") return;
      room.meta.lastActivity = Date.now();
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
    this.writeAtomic(join(this.roomsDir, `${room.meta.id}.ydoc`), Y.encodeStateAsUpdate(room.doc));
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

    const id = randomBytes(5).toString("hex");
    const ownerKey = newToken();
    const now = Date.now();
    const meta: RoomMeta = {
      id,
      name: cleanName(input.name, "Untitled room"),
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

    const room = new Room(meta);
    initDocFromMap(room.doc, map, INIT_ORIGIN);
    this.attach(room);
    this.rooms.set(id, room);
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
      format: toMapDoc(room.doc).format,
      createdAt: meta.createdAt,
      lastActivity: meta.lastActivity,
      expiresAt: meta.pinned ? null : meta.lastActivity + this.config.idleDays * 86_400_000,
    };
  }

  list(): RoomSummary[] {
    return [...this.rooms.values()]
      .filter((r) => r.meta.listed)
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
    room.doc.destroy();
    for (const ext of ["json", "ydoc"]) rmSync(join(this.roomsDir, `${id}.${ext}`), { force: true });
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

  /** Every texture file some room still points at. */
  referencedHashes(): Set<string> {
    const hashes = new Set<string>();
    for (const room of this.rooms.values()) {
      for (const entry of textureManifest(room.doc).values()) hashes.add(entry.hash);
    }
    return hashes;
  }

  /** Deletes uploaded files no room uses any more (and that are at least an hour old). */
  collectBlobs(now = Date.now(), minAgeMs = 3_600_000): number {
    return this.blobs.collect(this.referencedHashes(), minAgeMs, now);
  }

  touch(room: Room): void {
    room.meta.lastActivity = Date.now();
    this.scheduleSave(room);
  }

  shutdown(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    for (const room of this.rooms.values()) {
      this.saveNow(room);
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
