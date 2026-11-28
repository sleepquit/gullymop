import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import type * as Y from "yjs";
import { WebSocket } from "ws";
import type { ConnInfo, Room } from "./rooms";
import { RateLimiter } from "./security";
import { counters } from "./metrics";

/**
 * The y-websocket wire protocol: message type 0 is document sync, type 1 is
 * awareness (presence). Spectators may read and show presence but their
 * document updates are dropped.
 */
const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
/** Custom: chat. Client to server is a plain string; server to client is JSON. */
const MESSAGE_CHAT = 2;
/** Custom: the client is leaving on purpose (no seat hold). */
const MESSAGE_LEAVE = 3;

/** Documents whose listeners are set up (a room gets a new one each time it is loaded). */
const wired = new WeakSet<Y.Doc>();

function send(ws: WebSocket, message: Uint8Array): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(message, (err) => {
    if (err) ws.close();
  });
}

/** At most 15 chat messages per 10 seconds from one address, however many tabs. */
const chatPerAddress = new RateLimiter(15, 10_000);

/** Presence holds a camera, a selection (up to 1,000 ids) and what is being dragged. */
const MAX_PRESENCE_BYTES = 64 * 1024;
const COLOR = /^#[0-9a-fA-F]{3,8}$/;

/**
 * Presence comes from clients, so the server vouches for who they are: the
 * name and client id in it are the ones on the connection's signed ticket, a
 * color must be a plain hex color, and a connection cannot write (or erase)
 * the presence of a Yjs client that another connection owns. Returns the
 * cleaned update, or null if nothing is left of it.
 */
export function sanitizeAwareness(room: Room, ws: WebSocket, info: ConnInfo, update: Uint8Array): Uint8Array | null {
  const owners = new Map<number, WebSocket>();
  for (const [other, c] of room.conns) for (const id of c.awarenessIds) owners.set(id, other);
  const decoder = decoding.createDecoder(update);
  const count = decoding.readVarUint(decoder);
  const kept: Array<{ id: number; clock: number; json: string }> = [];
  for (let i = 0; i < count; i++) {
    const id = decoding.readVarUint(decoder);
    const clock = decoding.readVarUint(decoder);
    let json = decoding.readVarString(decoder);
    const owner = owners.get(id);
    if (owner && owner !== ws) continue;
    if (json.length > MAX_PRESENCE_BYTES) continue;
    if (json !== "null") {
      try {
        const state = JSON.parse(json) as Record<string, unknown> | null;
        if (state && typeof state === "object") {
          const user = (typeof state["user"] === "object" && state["user"] !== null ? state["user"] : {}) as Record<string, unknown>;
          const color = typeof user["color"] === "string" && COLOR.test(user["color"]) ? user["color"] : "#9aa5a3";
          state["user"] = { ...user, name: info.name, clientId: info.clientId, color };
          json = JSON.stringify(state);
        }
      } catch {
        continue;
      }
    }
    kept.push({ id, clock, json });
  }
  if (kept.length === 0) return null;
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, kept.length);
  for (const k of kept) {
    encoding.writeVarUint(enc, k.id);
    encoding.writeVarUint(enc, k.clock);
    encoding.writeVarString(enc, k.json);
  }
  return encoding.toUint8Array(enc);
}

/** Tells everyone in the room it became read only (too big). */
export function broadcastReadOnly(room: Room): void {
  broadcast(room, chatFrame({ t: "readonly", reason: "This room's map reached the size limit, so it is read only now. Download it and start a new room to keep going." }));
}

/** Tells everyone in the room that the recently deleted list changed. */
export function broadcastDeletedChange(room: Room): void {
  broadcast(room, chatFrame({ t: "deleted" }));
}

/** Tells everyone in the room that a chat message was removed. */
export function broadcastChatRemoval(room: Room, id: string): void {
  broadcast(room, chatFrame({ t: "delete", id }));
}

function broadcast(room: Room, message: Uint8Array): void {
  for (const ws of room.conns.keys()) send(ws, message);
}

/** Registers room-wide listeners once per room. */
function wireRoom(room: Room): void {
  if (wired.has(room.doc)) return;
  wired.add(room.doc);

  room.doc.on("update", (update: Uint8Array) => {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_SYNC);
    syncProtocol.writeUpdate(enc, update);
    broadcast(room, encoding.toUint8Array(enc));
  });

  room.awareness.on(
    "update",
    (
      { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown,
    ) => {
      const info = origin instanceof WebSocket ? room.conns.get(origin) : undefined;
      if (info) {
        for (const id of added) info.awarenessIds.add(id);
        for (const id of removed) info.awarenessIds.delete(id);
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(
        enc,
        awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...added, ...updated, ...removed]),
      );
      broadcast(room, encoding.toUint8Array(enc));
    },
  );
}

function chatFrame(payload: unknown): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MESSAGE_CHAT);
  encoding.writeVarString(enc, JSON.stringify(payload));
  return encoding.toUint8Array(enc);
}

function toBytes(data: unknown): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data as Buffer[]));
  return new Uint8Array(data as Buffer);
}

export function attachConnection(room: Room, ws: WebSocket, info: ConnInfo, onActivity: () => void): void {
  wireRoom(room);
  ws.binaryType = "arraybuffer";
  room.conns.set(ws, info);
  room.heldSeats.delete(info.clientId);
  onActivity();

  // Heartbeat so dead connections free their seat.
  let alive = true;
  ws.on("pong", () => (alive = true));
  const ping = setInterval(() => {
    if (!alive) {
      ws.terminate();
      return;
    }
    alive = false;
    ws.ping();
  }, 30_000);
  ping.unref();

  // At most 6 chat messages per 10 seconds per connection.
  const chatTimes: number[] = [];

  ws.on("message", (data) => {
    try {
      const decoder = decoding.createDecoder(toBytes(data));
      const type = decoding.readVarUint(decoder);

      if (type === MESSAGE_SYNC) {
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, MESSAGE_SYNC);
        const syncType = decoding.readVarUint(decoder);
        if (syncType === syncProtocol.messageYjsSyncStep1) {
          syncProtocol.readSyncStep1(decoder, enc, room.doc);
          if (encoding.length(enc) > 1) send(ws, encoding.toUint8Array(enc));
        } else if (info.role === "editor" && !room.meta.full) {
          if (syncType === syncProtocol.messageYjsSyncStep2) syncProtocol.readSyncStep2(decoder, room.doc, ws);
          else if (syncType === syncProtocol.messageYjsUpdate) {
            syncProtocol.readUpdate(decoder, room.doc, ws);
            counters.edits++;
          }
        }
      } else if (type === MESSAGE_CHAT) {
        const text = decoding.readVarString(decoder);
        const now = Date.now();
        while (chatTimes.length && now - chatTimes[0]! > 10_000) chatTimes.shift();
        if (chatTimes.length >= 6) return;
        // And across all of one address's connections.
        if (info.ip && !chatPerAddress.take(info.ip, now)) return;
        chatTimes.push(now);
        const message = room.addChat(info.clientId, info.name, text);
        if (message) counters.chatMessages++;
        if (message) {
          broadcast(room, chatFrame({ t: "msg", message }));
          onActivity();
        }
      } else if (type === MESSAGE_LEAVE) {
        info.leaving = true;
      } else if (type === MESSAGE_AWARENESS) {
        const update = sanitizeAwareness(room, ws, info, decoding.readVarUint8Array(decoder));
        if (update) awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws);
      }
    } catch (e) {
      console.error("Bad message from client:", e);
    }
  });

  ws.on("close", () => {
    clearInterval(ping);
    room.conns.delete(ws);
    if (info.role === "editor" && !info.leaving && ![...room.conns.values()].some((c) => c.clientId === info.clientId)) room.holdSeat(info.clientId);
    // A deleted room has already dropped its document; do not load it again.
    if (room.loaded) awarenessProtocol.removeAwarenessStates(room.awareness, [...info.awarenessIds], null);
    onActivity();
  });

  // Start the handshake: our state vector, then everyone's presence.
  const hello = encoding.createEncoder();
  encoding.writeVarUint(hello, MESSAGE_SYNC);
  syncProtocol.writeSyncStep1(hello, room.doc);
  send(ws, encoding.toUint8Array(hello));

  if (room.meta.chat?.length) send(ws, chatFrame({ t: "history", messages: room.meta.chat }));

  const states = room.awareness.getStates();
  if (states.size > 0) {
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]));
    send(ws, encoding.toUint8Array(enc));
  }
}
