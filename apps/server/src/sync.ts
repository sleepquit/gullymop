import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import type * as Y from "yjs";
import { WebSocket } from "ws";
import type { ConnInfo, Room } from "./rooms";

/**
 * The y-websocket wire protocol: message type 0 is document sync, type 1 is
 * awareness (presence). Spectators may read and show presence but their
 * document updates are dropped.
 */
const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
/** Custom: chat. Client to server is a plain string; server to client is JSON. */
const MESSAGE_CHAT = 2;

/** Documents whose listeners are set up (a room gets a new one each time it is loaded). */
const wired = new WeakSet<Y.Doc>();

function send(ws: WebSocket, message: Uint8Array): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(message, (err) => {
    if (err) ws.close();
  });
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
        } else if (info.role === "editor") {
          if (syncType === syncProtocol.messageYjsSyncStep2) syncProtocol.readSyncStep2(decoder, room.doc, ws);
          else if (syncType === syncProtocol.messageYjsUpdate) syncProtocol.readUpdate(decoder, room.doc, ws);
        }
      } else if (type === MESSAGE_CHAT) {
        const text = decoding.readVarString(decoder);
        const now = Date.now();
        while (chatTimes.length && now - chatTimes[0]! > 10_000) chatTimes.shift();
        if (chatTimes.length >= 6) return;
        chatTimes.push(now);
        const message = room.addChat(info.clientId, info.name, text);
        if (message) {
          broadcast(room, chatFrame({ t: "msg", message }));
          onActivity();
        }
      } else if (type === MESSAGE_AWARENESS) {
        awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(decoder), ws);
      }
    } catch (e) {
      console.error("Bad message from client:", e);
    }
  });

  ws.on("close", () => {
    clearInterval(ping);
    room.conns.delete(ws);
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
