import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { WebSocket } from "ws";
import { WebsocketProvider } from "y-websocket";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { classname, getProperty, parseMap, serializeMap } from "@gullymop/mapcore";
import { deleteBrushes, deleteEntities, insertObjects, setProperty, toMapDoc, writersSince } from "@gullymop/doc";
import { loadConfig } from "../src/config";
import { startServer, type RunningServer } from "../src/server";

const fixture = (name: string): string =>
  readFileSync(join(__dirname, "..", "..", "..", "packages", "mapcore", "test", "fixtures", name), "utf8");

let dir: string;
let server: RunningServer;
const providers: WebsocketProvider[] = [];

const startIn = (dataDir: string): Promise<RunningServer> =>
  startServer(loadConfig({}, { port: 0, host: "127.0.0.1", dataDir, clientDist: undefined }));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "gullymop-test-"));
  server = await startIn(dir);
});

afterEach(async () => {
  for (const p of providers.splice(0)) p.destroy();
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const url = (path: string): string => `http://127.0.0.1:${server.port}${path}`;

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(url(path), {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

let roomCounter = 0;
async function createRoom(input: Record<string, unknown> = {}) {
  const res = await api("POST", "/api/rooms", { name: `Test room ${++roomCounter}`, ...input });
  expect(res.status).toBe(201);
  return res.body as { room: { id: string }; ownerKey: string };
}

async function waitFor(cond: () => boolean, ms = 5000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 15));
  }
}

interface Client {
  status: 200;
  doc: Y.Doc;
  provider: WebsocketProvider;
  role: string;
}
interface Refused {
  status: number;
  error: string;
}

async function joinRoom(
  roomId: string,
  opts: { name?: string; password?: string; clientId?: string; spectate?: boolean } = {},
): Promise<Client | Refused> {
  const clientId = opts.clientId ?? `client-${Math.random().toString(36).slice(2, 12)}`;
  const res = await api("POST", `/api/rooms/${roomId}/join`, { name: "Tester", ...opts, clientId });
  if (res.status !== 200) return { status: res.status, error: res.body.error as string };
  const doc = new Y.Doc();
  const provider = new WebsocketProvider(`ws://127.0.0.1:${server.port}/ws`, roomId, doc, {
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    params: { ticket: res.body.ticket },
    disableBc: true,
  });
  providers.push(provider);
  await waitFor(() => provider.synced);
  return { status: 200, doc, provider, role: res.body.role as string };
}

async function connected(roomId: string, opts: Parameters<typeof joinRoom>[1] = {}): Promise<Client> {
  const c = await joinRoom(roomId, opts);
  if (!("doc" in c)) throw new Error(`join failed: ${JSON.stringify(c)}`);
  return c;
}

describe("room API", () => {
  it("creates a starter room, lists it, and hides password hashes", async () => {
    const { room } = await createRoom({ name: "  Hello  ", password: "pw" });
    const list = await api("GET", "/api/rooms");
    expect(list.body.rooms).toHaveLength(1);
    expect(list.body.rooms[0]).toMatchObject({
      id: room.id,
      name: "Hello",
      hasPassword: true,
      maxEditors: 4,
      editors: 0,
      format: "valve",
    });
    expect(JSON.stringify(list.body)).not.toMatch(/hash|salt|ownerKey/i);
  });

  it("can keep a room unlisted", async () => {
    await createRoom({ listed: false });
    expect((await api("GET", "/api/rooms")).body.rooms).toEqual([]);
  });

  it("seeds a room from an uploaded map, byte for byte", async () => {
    const text = fixture("valve-layers.map");
    const { room } = await createRoom({ mapText: text });
    const c = await connected(room.id);
    expect(serializeMap(toMapDoc(c.doc))).toBe(text);
  });

  it("rejects a broken map with a readable error", async () => {
    const res = await api("POST", "/api/rooms", { name: "x", mapText: '{ "classname" "worldspawn"' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Could not read the map/);
  });

  it("clamps the editor limit to the server maximum", async () => {
    const { room } = await createRoom({ maxEditors: 999 });
    expect((await api("GET", `/api/rooms/${room.id}`)).body.room.maxEditors).toBe(8);
  });

  it("only the owner can delete a room", async () => {
    const { room, ownerKey } = await createRoom();
    expect((await api("DELETE", `/api/rooms/${room.id}`, undefined, { "X-Owner-Key": "nope" })).status).toBe(403);
    expect((await api("DELETE", `/api/rooms/${room.id}`, undefined, { "X-Owner-Key": ownerKey })).status).toBe(200);
    expect((await api("GET", `/api/rooms/${room.id}`)).status).toBe(404);
  });

  it("rate limits room creation", async () => {
    const limited = await startServer(
      loadConfig({}, { port: 0, host: "127.0.0.1", dataDir: join(dir, "limited"), clientDist: undefined, createsPerHour: 2 }),
    );
    try {
      const post = () =>
        fetch(`http://127.0.0.1:${limited.port}/api/rooms`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: `r${Math.random()}` }),
        }).then((r) => r.status);
      expect([await post(), await post(), await post()]).toEqual([201, 201, 429]);
    } finally {
      await limited.close();
    }
  });
});

describe("passwords and tickets", () => {
  it("requires the right password to join", async () => {
    const { room } = await createRoom({ password: "secret" });
    expect(await joinRoom(room.id)).toMatchObject({ status: 401 });
    expect(await joinRoom(room.id, { password: "wrong" })).toMatchObject({ status: 401 });
    expect(await joinRoom(room.id, { password: "secret" })).toMatchObject({ status: 200, role: "editor" });
  });

  it("refuses a WebSocket without a valid ticket", async () => {
    const { room } = await createRoom();
    const outcome = await new Promise<string>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${room.id}?ticket=forged.ticket`);
      ws.on("open", () => resolve("open"));
      ws.on("error", () => resolve("refused"));
      ws.on("unexpected-response", () => resolve("refused"));
    });
    expect(outcome).toBe("refused");
  });
});

describe("live collaboration", () => {
  it("shares edits between two clients in both directions", async () => {
    const { room } = await createRoom({ mapText: fixture("standard-basic.map") });
    const a = await connected(room.id);
    const b = await connected(room.id);
    const lightId = toMapDoc(a.doc).entities[1]!.id;

    setProperty(a.doc, lightId, "light", "777");
    await waitFor(() => getProperty(toMapDoc(b.doc).entities[1]!, "light") === "777");

    setProperty(b.doc, lightId, "angle", "90");
    await waitFor(() => getProperty(toMapDoc(a.doc).entities[1]!, "angle") === "90");

    // Both edits are in place on both sides.
    expect(toMapDoc(a.doc)).toEqual(toMapDoc(b.doc));
  });

  it("a late joiner receives the current state", async () => {
    const { room } = await createRoom({ mapText: fixture("standard-basic.map") });
    const a = await connected(room.id);
    setProperty(a.doc, toMapDoc(a.doc).entities[1]!.id, "light", "123");
    await waitFor(() => server.manager.get(room.id)!.doc.getMap("entities").size > 0);
    await new Promise((r) => setTimeout(r, 100));
    const late = await connected(room.id);
    await waitFor(() => getProperty(toMapDoc(late.doc).entities[1]!, "light") === "123");
  });

  it("shares presence between clients and clears it on disconnect", async () => {
    const { room } = await createRoom();
    const a = await connected(room.id, { name: "Ana" });
    const b = await connected(room.id);
    a.provider.awareness.setLocalStateField("user", { name: "anything" });
    await waitFor(() => [...b.provider.awareness.getStates().values()].some((s) => (s as any).user?.name === "Ana"));

    a.provider.destroy();
    await waitFor(() => ![...b.provider.awareness.getStates().values()].some((s) => (s as any).user?.name === "Ana"));
  });

  it("counts editors and spectators in the room list", async () => {
    const { room } = await createRoom({ maxEditors: 1 });
    await connected(room.id);
    await connected(room.id, { spectate: true });
    await waitFor(() => {
      const s = server.manager.summary(server.manager.get(room.id)!);
      return s.editors === 1 && s.spectators === 1;
    });
  });
});

describe("recently deleted", () => {
  const list = async (roomId: string, name = "Look") => {
    const j = await api("POST", `/api/rooms/${roomId}/join`, { name, clientId: `look-${Math.random().toString(36).slice(2, 10)}` });
    const res = await fetch(url(`/api/rooms/${roomId}/deleted`), { headers: { Authorization: `Bearer ${j.body.ticket}` } });
    return ((await res.json()) as any).items as any[];
  };

  it("remembers what was deleted, by whom, and forgets it once it is back", async () => {
    const { room } = await createRoom({ mapText: fixture("valve-layers.map") });
    const a = await connected(room.id, { name: "Ann" });
    const map = toMapDoc(a.doc);
    const brush = map.entities[0]!.primitives[0]!;
    deleteBrushes(a.doc, [brush.id]);
    await waitFor(() => !server.manager.get(room.id)!.doc.getMap("primitives").has(brush.id));
    const items = await list(room.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: brush.id, kind: "brush", by: "Ann", parentId: map.entities[0]!.id });
    expect(items[0].data.faces).toHaveLength(brush.kind === "brush" ? brush.faces.length : 0);

    // Putting it back (same id) takes it off the list.
    insertObjects(a.doc, { primitives: [{ entityId: map.entities[0]!.id, primitive: items[0].data }] });
    await waitFor(() => server.manager.get(room.id)!.doc.getMap("primitives").has(brush.id));
    expect(await list(room.id)).toEqual([]);
  });

  it("lists a deleted entity once, with its brushes", async () => {
    const { room } = await createRoom({ mapText: fixture("valve-layers.map") });
    const a = await connected(room.id, { name: "Ann" });
    const group = toMapDoc(a.doc).entities[3]!; // a group holding a brush
    deleteEntities(a.doc, [group.id]);
    await waitFor(() => !server.manager.get(room.id)!.doc.getMap("entities").has(group.id));
    const items = await list(room.id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: group.id, kind: "entity" });
    expect(items[0].data.primitives).toHaveLength(group.primitives.length);
  });
});

describe("limits", () => {
  const restartWith = async (overrides: Record<string, unknown>) => {
    await server.close();
    server = await startServer(loadConfig({}, { port: 0, host: "127.0.0.1", dataDir: dir, clientDist: undefined, ...overrides } as any));
  };

  it("makes a room read only once its map passes the size limit", async () => {
    await restartWith({ maxRoomBytes: 3000 });
    const { room } = await createRoom({ mapText: fixture("valve-layers.map") });
    const live = server.manager.get(room.id)!;
    server.manager.saveNow(live);
    expect(live.meta.full).toBe(true);
    const a = await connected(room.id);
    expect(a.role).toBe("spectator");
    expect((await api("GET", `/api/rooms/${room.id}`)).body.room.full).toBe(true);
  });

  it("serves Prometheus metrics only with the token", async () => {
    expect((await fetch(url("/metrics"))).status).toBe(404); // off by default
    await restartWith({ metricsToken: "s3cret" });
    const { room } = await createRoom();
    await connected(room.id);
    expect((await fetch(url("/metrics"))).status).toBe(401);
    const res = await fetch(url("/metrics"), { headers: { Authorization: "Bearer s3cret" } });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toMatch(/^gullymop_rooms 1$/m);
    expect(text).toMatch(/^gullymop_editors 1$/m);
    expect(text).toMatch(/^gullymop_joins_total \d+$/m);
  });

  it("refuses names with blocked words", async () => {
    await restartWith({ blockedWords: ["badword"] });
    expect((await api("POST", "/api/rooms", { name: "My BadWord room" })).status).toBe(400);
    const { room } = await createRoom({ name: "Fine" });
    const res = await api("POST", `/api/rooms/${room.id}/join`, { name: "badword99", clientId: "client-name-1" });
    expect(res.status).toBe(400);
  });
});

describe("presence", () => {
  it("shows the name on the ticket, whatever the client claims", async () => {
    const { room } = await createRoom();
    const a = await connected(room.id, { name: "Ann" });
    const b = await connected(room.id, { name: "Bo" });
    b.provider.awareness.setLocalStateField("user", { name: "Ann (admin)", color: "javascript:alert(1)", clientId: "someone-else" });
    const bId = b.doc.clientID;
    await waitFor(() => (a.provider.awareness.getStates().get(bId) as any)?.user?.name !== undefined);
    const seen = (a.provider.awareness.getStates().get(bId) as any).user;
    expect(seen.name).toBe("Bo");
    expect(seen.clientId).not.toBe("someone-else");
    expect(seen.color).toMatch(/^#/);
  });
});

describe("seats and spectators", () => {
  it("gives spectator access when editor seats are full, and ignores their edits", async () => {
    const { room } = await createRoom({ maxEditors: 1, mapText: fixture("standard-basic.map") });
    const editor = await connected(room.id, { name: "Ed" });
    const watcher = await connected(room.id, { name: "Watcher" });
    expect(editor.role).toBe("editor");
    expect(watcher.role).toBe("spectator");

    const lightId = toMapDoc(editor.doc).entities[1]!.id;

    // The spectator tries to edit: stays local, never reaches the server or the editor.
    setProperty(watcher.doc, lightId, "light", "666");
    await new Promise((r) => setTimeout(r, 300));
    expect(getProperty(toMapDoc(server.manager.get(room.id)!.doc).entities[1]!, "light")).toBe("300");
    expect(getProperty(toMapDoc(editor.doc).entities[1]!, "light")).toBe("300");

    // But the spectator sees the editor's changes.
    setProperty(editor.doc, lightId, "angle", "10");
    await waitFor(() => getProperty(toMapDoc(watcher.doc).entities[1]!, "angle") === "10");
  });

  it("keeps a dropped editor's seat for two minutes", async () => {
    const { room } = await createRoom({ maxEditors: 1 });
    const a = await connected(room.id, { clientId: "client-keep-1" });
    a.provider.destroy();
    const live = server.manager.get(room.id)!;
    await waitFor(() => live.conns.size === 0);
    // Someone else arriving now watches; the seat is waiting for its owner.
    const other = await connected(room.id, { clientId: "client-other-1" });
    expect(other.role).toBe("spectator");
    const back = await connected(room.id, { clientId: "client-keep-1" });
    expect(back.role).toBe("editor");
    // After the hold runs out the seat is free again.
    back.provider.destroy();
    await waitFor(() => [...live.conns.values()].every((c) => c.clientId !== "client-keep-1"));
    expect(live.editorIds(Date.now() + 3 * 60_000).size).toBe(0);
  });

  it("frees the seat at once when the editor says goodbye", async () => {
    const { room } = await createRoom({ maxEditors: 1 });
    const a = await connected(room.id, { clientId: "client-bye-1" });
    const ws = (a.provider as any).ws as WebSocket;
    ws.send(new Uint8Array([3]));
    a.provider.destroy();
    const live = server.manager.get(room.id)!;
    await waitFor(() => live.conns.size === 0);
    expect(live.editorIds().size).toBe(0);
  });

  it("lets the same person reconnect into their own seat", async () => {
    const { room } = await createRoom({ maxEditors: 1 });
    const first = await connected(room.id, { clientId: "same-person-1" });
    expect(first.role).toBe("editor");
    const again = await connected(room.id, { clientId: "same-person-1" });
    expect(again.role).toBe("editor");
  });
});

describe("persistence and expiry", () => {
  it("keeps rooms across a restart", async () => {
    const { room } = await createRoom({ name: "Survivor", mapText: fixture("standard-basic.map") });
    const a = await connected(room.id);
    setProperty(a.doc, toMapDoc(a.doc).entities[1]!.id, "light", "4242");
    await waitFor(() => getProperty(toMapDoc(server.manager.get(room.id)!.doc).entities[1]!, "light") === "4242");

    for (const p of providers.splice(0)) p.destroy();
    await server.close();
    server = await startIn(dir);

    const list = (await api("GET", "/api/rooms")).body.rooms;
    expect(list.map((r: any) => r.name)).toEqual(["Survivor"]);
    const b = await connected(room.id);
    expect(getProperty(toMapDoc(b.doc).entities[1]!, "light")).toBe("4242");
    expect(classname(toMapDoc(b.doc).entities[0]!)).toBe("worldspawn");
  });

  it("deletes empty rooms after the idle period but keeps occupied and pinned ones", async () => {
    const empty = await createRoom({ name: "empty" });
    const busy = await createRoom({ name: "busy" });
    const pinned = await createRoom({ name: "pinned" });
    server.manager.get(pinned.room.id)!.meta.pinned = true;
    await connected(busy.room.id);

    const eightDays = Date.now() + 8 * 86_400_000;
    expect(server.manager.sweepExpired(Date.now() + 6 * 86_400_000)).toEqual([]);
    expect(server.manager.sweepExpired(eightDays)).toEqual([empty.room.id]);
    expect((await api("GET", `/api/rooms/${empty.room.id}`)).status).toBe(404);
    expect((await api("GET", `/api/rooms/${busy.room.id}`)).status).toBe(200);
    expect((await api("GET", `/api/rooms/${pinned.room.id}`)).status).toBe(200);
  });

  it("drops a room's document from memory after everyone leaves, and loads it again on join", async () => {
    const { room } = await createRoom({ name: "Sleeper", mapText: fixture("standard-basic.map") });
    const live = server.manager.get(room.id)!;
    const a = await connected(room.id);
    setProperty(a.doc, toMapDoc(a.doc).entities[1]!.id, "light", "777");
    await waitFor(() => getProperty(toMapDoc(live.doc).entities[1]!, "light") === "777");

    const now = Date.now();
    expect(server.manager.unloadIdle(now + 10 * 60_000)).toEqual([]); // still connected
    for (const p of providers.splice(0)) p.destroy();
    await waitFor(() => live.conns.size === 0);
    expect(server.manager.unloadIdle(now)).toEqual([]); // starts the clock
    expect(server.manager.unloadIdle(now + 60_000)).toEqual([]);
    expect(server.manager.unloadIdle(now + 3 * 60_000)).toEqual([room.id]);
    expect(live.loaded).toBe(false);
    // Leaving a changed room saves a checkpoint on the way out.
    expect(live.meta.checkpoints?.at(-1)?.auto).toBe(true);

    // Listings come from the saved stats and do not load the map.
    const [listed] = (await api("GET", "/api/rooms")).body.rooms;
    expect(listed).toMatchObject({ id: room.id, format: "standard" });
    expect(server.manager.collectBlobs(Date.now() + 2 * 3_600_000)).toBe(0);
    expect(live.loaded).toBe(false);
    expect(server.manager.loadedCount).toBe(0);

    const b = await connected(room.id);
    expect(live.loaded).toBe(true);
    expect(getProperty(toMapDoc(b.doc).entities[1]!, "light")).toBe("777");
    // And collaboration still works on the reloaded document.
    const c = await connected(room.id);
    setProperty(b.doc, toMapDoc(b.doc).entities[1]!.id, "light", "778");
    await waitFor(() => getProperty(toMapDoc(c.doc).entities[1]!, "light") === "778");
  });

  it("fills in stats for rooms saved before they existed, without keeping them loaded", async () => {
    const { room } = await createRoom({ name: "Old" });
    await server.close();
    const metaPath = join(dir, "rooms", `${room.id}.json`);
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    delete meta.stats;
    const { writeFileSync } = await import("node:fs");
    writeFileSync(metaPath, JSON.stringify(meta));
    server = await startIn(dir);
    expect(server.manager.loadedCount).toBe(0);
    expect(JSON.parse(readFileSync(metaPath, "utf8")).stats).toMatchObject({ format: "valve", entities: 2 });
  });

  it("reports when a room will expire", async () => {
    await createRoom();
    const [room] = (await api("GET", "/api/rooms")).body.rooms;
    expect(room.expiresAt - room.lastActivity).toBe(7 * 86_400_000);
  });
});

describe("chat", () => {
  async function chatter(roomId: string, name: string, spectate = false) {
    const clientId = `chat-${Math.random().toString(36).slice(2, 12)}`;
    const res = await api("POST", `/api/rooms/${roomId}/join`, { name, clientId, spectate });
    expect(res.status).toBe(200);
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${roomId}?ticket=${encodeURIComponent(res.body.ticket)}`);
    ws.binaryType = "arraybuffer";
    const received: any[] = [];
    ws.on("message", (data: ArrayBuffer) => {
      const dec = decoding.createDecoder(new Uint8Array(data));
      if (decoding.readVarUint(dec) === 2) received.push(JSON.parse(decoding.readVarString(dec)));
    });
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    const say = (text: string): void => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 2);
      encoding.writeVarString(enc, text);
      ws.send(encoding.toUint8Array(enc));
    };
    return { ws, received, say, clientId };
  }

  it("lets the owner (not others) delete a message for everyone", async () => {
    const { room, ownerKey } = await createRoom();
    const ann = await chatter(room.id, "Ann");
    const bo = await chatter(room.id, "Bo");
    ann.say("oops");
    await waitFor(() => bo.received.some((m) => m.t === "msg"));
    const id = bo.received.find((m) => m.t === "msg").message.id as string;
    const del = (headers: Record<string, string>) =>
      fetch(url(`/api/rooms/${room.id}/chat/${id}`), { method: "DELETE", headers }).then((r) => r.status);
    expect(await del({})).toBe(403);
    expect(await del({ "X-Owner-Key": "wrong" })).toBe(403);
    expect(await del({ "X-Owner-Key": ownerKey })).toBe(200);
    await waitFor(() => bo.received.some((m) => m.t === "delete" && m.id === id));
    expect(server.manager.get(room.id)!.meta.chat ?? []).toHaveLength(0);
    expect(await del({ "X-Owner-Key": ownerKey })).toBe(404);
  });

  it("delivers messages to everyone in the room with the sender's ticket name", async () => {
    const { room } = await createRoom();
    const a = await chatter(room.id, "Alice");
    const b = await chatter(room.id, "Bob");
    a.say("  hello there  ");
    await waitFor(() => a.received.length > 0 && b.received.length > 0);
    expect(b.received[0]).toMatchObject({ t: "msg", message: { name: "Alice", text: "hello there", clientId: a.clientId } });
    expect(a.received[0].message.id).toBe(b.received[0].message.id);
    a.ws.close();
    b.ws.close();
  });

  it("lets spectators chat, ignores empty text, and caps length", async () => {
    const { room } = await createRoom();
    const a = await chatter(room.id, "Alice");
    const s = await chatter(room.id, "Watcher", true);
    s.say("   ");
    s.say("x".repeat(5000));
    await waitFor(() => a.received.length > 0);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.received).toHaveLength(1);
    expect(a.received[0].message.text).toHaveLength(500);
    expect(a.received[0].message.name).toBe("Watcher");
    a.ws.close();
    s.ws.close();
  });

  it("sends history to late joiners, rate limits, and keeps chat across a restart", async () => {
    const { room } = await createRoom();
    const a = await chatter(room.id, "Alice");
    for (let i = 0; i < 10; i++) a.say(`m${i}`);
    await waitFor(() => a.received.length >= 6);
    await new Promise((r) => setTimeout(r, 100));
    expect(a.received).toHaveLength(6);

    const late = await chatter(room.id, "Late");
    await waitFor(() => late.received.length > 0);
    expect(late.received[0].t).toBe("history");
    expect(late.received[0].messages.map((m: any) => m.text)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5"]);
    a.ws.close();
    late.ws.close();

    await server.close();
    server = await startIn(dir);
    const again = await chatter(room.id, "Again");
    await waitFor(() => again.received.length > 0);
    expect(again.received[0].messages).toHaveLength(6);
    again.ws.close();
  });
});

describe("texture uploads", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  // A different image file: the same pixels with a pixel-size chunk (kept by metadata stripping).
  const PNG2 = Buffer.concat([PNG.subarray(0, 33), Buffer.from("00000009704859730000000100000001001c4c1c95", "hex"), PNG.subarray(33)]);

  async function ticket(roomId: string, opts: { spectate?: boolean; name?: string } = {}) {
    const res = await api("POST", `/api/rooms/${roomId}/join`, {
      name: opts.name ?? "Uploader",
      clientId: `up-${Math.random().toString(36).slice(2, 12)}`,
      ...(opts.spectate ? { spectate: true } : {}),
    });
    return res.body.ticket as string;
  }

  async function upload(roomId: string, tk: string, name: string, body: Buffer, query = "") {
    const res = await fetch(url(`/api/rooms/${roomId}/textures?name=${encodeURIComponent(name)}${query}`), {
      method: "POST",
      headers: { Authorization: `Bearer ${tk}` },
      body: new Uint8Array(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  const download = (roomId: string, tk: string | undefined, hash: string) =>
    fetch(url(`/api/rooms/${roomId}/textures/${hash}`), {
      ...(tk ? { headers: { Authorization: `Bearer ${tk}` } } : {}),
    });

  it("stores an upload, shares it through the document, and serves it back", async () => {
    const { room } = await createRoom();
    const peer = await connected(room.id);
    const tk = await ticket(room.id, { name: "Ann" });
    const up = await upload(room.id, tk, "signs/store_front", PNG);
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ name: "signs/store_front", ext: "png", bytes: PNG.length, by: "Ann" });

    await waitFor(() => peer.doc.getMap("textures").has("signs/store_front"));
    const entry = peer.doc.getMap("textures").get("signs/store_front") as any;
    expect(entry.hash).toBe(up.body.hash);

    const res = await download(room.id, tk, entry.hash);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("needs a ticket for this room, and spectators cannot upload", async () => {
    const a = await createRoom();
    const b = await createRoom();
    const tkA = await ticket(a.room.id);
    const tkB = await ticket(b.room.id);
    const up = await upload(a.room.id, tkA, "x", PNG);
    expect((await download(a.room.id, undefined, up.body.hash)).status).toBe(401);
    expect((await download(a.room.id, tkB, up.body.hash)).status).toBe(401);
    expect((await upload(a.room.id, tkB, "y", PNG)).status).toBe(401);
    expect((await upload(a.room.id, await ticket(a.room.id, { spectate: true }), "y", PNG)).status).toBe(403);
    expect((await download(a.room.id, await ticket(a.room.id, { spectate: true }), up.body.hash)).status).toBe(200);
  });

  it("rejects bad names, non-images and oversize files", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    for (const bad of ["", "../x", "a b", "a//b", "/abs", ".hidden", "x".repeat(129)]) {
      expect((await upload(room.id, tk, bad, PNG)).status).toBe(400);
    }
    expect((await upload(room.id, tk, "notimage", Buffer.from("hello world, definitely not an image"))).status).toBe(415);
    expect((await upload(room.id, tk, "huge", Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]))).status).toBe(413);
    expect((await upload(room.id, tk, "tga_no_hint", Buffer.alloc(30))).status).toBe(415);
    const tga = Buffer.alloc(18 + 4);
    tga[2] = 2;
    tga.writeUInt16LE(1, 12);
    tga.writeUInt16LE(1, 14);
    tga[16] = 32;
    expect((await upload(room.id, tk, "tga_ok", tga, "&ext=tga")).status).toBe(200);
  });

  it("stores identical files once, even under different names", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const one = await upload(room.id, tk, "one", PNG);
    const two = await upload(room.id, tk, "two", PNG);
    expect(one.body.hash).toBe(two.body.hash);
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(join(dir, "blobs"))).toHaveLength(1);
  });

  it("replacing a texture repoints the name and the old file is collected later", async () => {
    const { room } = await createRoom();
    const peer = await connected(room.id);
    const tk = await ticket(room.id);
    const first = await upload(room.id, tk, "wall", PNG);
    const second = await upload(room.id, tk, "wall", PNG2);
    expect(second.body.hash).not.toBe(first.body.hash);
    await waitFor(() => (peer.doc.getMap("textures").get("wall") as any)?.hash === second.body.hash);

    expect(server.manager.collectBlobs(Date.now())).toBe(0); // too young
    expect(server.manager.collectBlobs(Date.now() + 2 * 3_600_000)).toBe(1);
    expect((await download(room.id, tk, first.body.hash)).status).toBe(404);
    expect((await download(room.id, tk, second.body.hash)).status).toBe(200);
  });

  it("accepts Quake-style texture names", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    for (const name of ["*water0", "+0slip", "{fence"]) expect((await upload(room.id, tk, name, PNG)).status).toBe(200);
  });

  it("refuses images that are too large or damaged", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const huge = Buffer.from(PNG);
    huge.writeUInt32BE(5000, 16); // IHDR width
    expect((await upload(room.id, tk, "huge", huge)).status).toBe(413);
    const broken = Buffer.from(PNG.subarray(0, 12));
    expect((await upload(room.id, tk, "broken", broken)).status).toBe(415);
  });

  it("puts right texture entries that editors forge in the shared document", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const up = await upload(room.id, tk, "wall", PNG);
    const peer = await connected(room.id);
    const textures = peer.doc.getMap("textures");
    const live = server.manager.get(room.id)!.doc.getMap("textures");
    const good = textures.get("wall") as any;
    // A name pointing at an unknown file is removed.
    textures.set("fake", { hash: "a".repeat(64), ext: "png", bytes: 10, by: "x", at: 1 });
    // A real file with a made-up size (to dodge the room's quota) is put back.
    textures.set("wall", { ...good, bytes: 0 });
    // Pointing another name at a file this room already has is fine.
    textures.set("copy", { ...good });
    await waitFor(() => live.has("copy"));
    await waitFor(() => !textures.has("fake") && (textures.get("wall") as any)?.bytes === up.body.bytes);
    expect(live.has("fake")).toBe(false);
    expect((live.get("wall") as any).bytes).toBe(up.body.bytes);
    expect((live.get("copy") as any).hash).toBe(up.body.hash);
  });

  it("keeps the textures of rooms that are not loaded", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const up = await upload(room.id, tk, "wall", PNG);
    const live = server.manager.get(room.id)!;
    const now = Date.now();
    server.manager.unloadIdle(now);
    expect(server.manager.unloadIdle(now + 3 * 60_000)).toEqual([room.id]);
    expect(server.manager.collectBlobs(Date.now() + 2 * 3_600_000)).toBe(0);
    expect(live.loaded).toBe(false);
    expect((await download(room.id, tk, up.body.hash)).status).toBe(200);
  });

  it("never reads outside the blob folder, even if the shared list holds a hostile extension", async () => {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(dir, "secret.txt"), "top secret");
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const up = await upload(room.id, tk, "wall", PNG);
    const live = server.manager.get(room.id)!;
    const map = live.doc.getMap("textures");
    map.set("evil", { hash: up.body.hash, ext: "/../../secret.txt", bytes: 1, by: "x", at: 1 });
    const res = await download(room.id, tk, up.body.hash);
    // the honest entry still works; the hostile one must not be served
    expect(res.status).toBe(200);
    map.delete("wall");
    expect((await download(room.id, tk, up.body.hash)).status).toBe(404);
    expect(server.manager.blobs.has(up.body.hash, "/../../secret.txt")).toBe(false);
    expect(server.manager.blobs.read(up.body.hash, "../../secret.txt")).toBeNull();
  });

  it("collects files when their room is deleted", async () => {
    const { room, ownerKey } = await createRoom();
    const tk = await ticket(room.id);
    await upload(room.id, tk, "wall", PNG);
    await api("DELETE", `/api/rooms/${room.id}`, undefined, { "X-Owner-Key": ownerKey });
    expect(server.manager.collectBlobs(Date.now() + 2 * 3_600_000)).toBe(1);
  });

  it("enforces per-room limits", async () => {
    await server.close();
    server = await startServer(
      loadConfig({}, { port: 0, host: "127.0.0.1", dataDir: dir, clientDist: undefined, maxRoomTextures: 2, maxRoomTextureBytes: PNG.length + PNG2.length + 10 }),
    );
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    expect((await upload(room.id, tk, "a", PNG)).status).toBe(200);
    expect((await upload(room.id, tk, "b", PNG2)).status).toBe(200);
    expect((await upload(room.id, tk, "c", PNG)).status).toBe(413); // count
    expect((await upload(room.id, tk, "a", PNG)).status).toBe(200); // replacing does not count twice
  });

  it("keeps the texture list across a restart", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const up = await upload(room.id, tk, "wall", PNG);
    await server.close();
    server = await startIn(dir);
    const tk2 = await ticket(room.id);
    expect((await download(room.id, tk2, up.body.hash)).status).toBe(200);
  });
});

describe("checkpoints", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );

  async function ticket(roomId: string, opts: { spectate?: boolean; name?: string } = {}) {
    const res = await api("POST", `/api/rooms/${roomId}/join`, {
      name: opts.name ?? "Saver",
      clientId: `cp-${Math.random().toString(36).slice(2, 12)}`,
      ...(opts.spectate ? { spectate: true } : {}),
    });
    return res.body.ticket as string;
  }
  const auth = (tk: string) => ({ Authorization: `Bearer ${tk}` });

  it("saves, lists (newest first) and returns a checkpoint with ids intact", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id, { name: "Ann" });
    const made = await api("POST", `/api/rooms/${room.id}/checkpoints`, { label: "  before the big change " }, auth(tk));
    expect(made.status).toBe(201);
    expect(made.body.checkpoint).toMatchObject({ label: "before the big change", auto: false, by: "Ann" });
    expect(JSON.stringify(made.body)).not.toMatch(/digest|hashes/);

    const live = toMapDoc(server.manager.get(room.id)!.doc);
    await api("POST", `/api/rooms/${room.id}/checkpoints`, { label: "second" }, auth(tk));
    const list = await api("GET", `/api/rooms/${room.id}/checkpoints`, undefined, auth(tk));
    expect(list.body.checkpoints.map((c: any) => c.label)).toEqual(["second", "before the big change"]);

    const one = await api("GET", `/api/rooms/${room.id}/checkpoints/${made.body.checkpoint.id}`, undefined, auth(tk));
    expect(one.status).toBe(200);
    expect(one.body.map.entities.map((e: any) => e.id)).toEqual(live.entities.map((e) => e.id));
    expect(one.body.map.entities[0].primitives[0].id).toBe(live.entities[0]!.primitives[0]!.id);
  });

  it("stores the map as it was, not as it is now", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const peer = await connected(room.id);
    const made = await api("POST", `/api/rooms/${room.id}/checkpoints`, {}, auth(tk));
    const light = toMapDoc(peer.doc).entities[1]!;
    setProperty(peer.doc, light.id, "light", "999");
    await waitFor(() => getProperty(toMapDoc(server.manager.get(room.id)!.doc).entities[1]!, "light") === "999");
    const old = await api("GET", `/api/rooms/${room.id}/checkpoints/${made.body.checkpoint.id}`, undefined, auth(tk));
    const props = old.body.map.entities[1].properties as Array<[string, string]>;
    expect(props.find(([k]) => k === "light")?.[1]).not.toBe("999");
  });

  it("says who made the edits after a checkpoint", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const peer = await connected(room.id, { name: "Bea" });
    const made = await api("POST", `/api/rooms/${room.id}/checkpoints`, {}, auth(tk));
    const light = toMapDoc(peer.doc).entities[1]!;
    setProperty(peer.doc, light.id, "light", "321");
    await waitFor(() => getProperty(toMapDoc(server.manager.get(room.id)!.doc).entities[1]!, "light") === "321");
    const old = await api("GET", `/api/rooms/${room.id}/checkpoints/${made.body.checkpoint.id}`, undefined, auth(tk));
    expect(typeof old.body.stateVector).toBe("string");
    expect(old.body.authors[`c${peer.doc.clientID}`]).toBe("Bea");
    const writers = writersSince(server.manager.get(room.id)!.doc, Buffer.from(old.body.stateVector, "base64"));
    expect([...writers.get(light.id)!]).toEqual([peer.doc.clientID]);
  });

  it("knows whether the latest changes were downloaded", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const live = server.manager.get(room.id)!;
    expect(server.manager.summary(live).undownloaded).toBe(false);
    const peer = await connected(room.id);
    setProperty(peer.doc, toMapDoc(peer.doc).entities[1]!.id, "light", "77");
    await waitFor(() => server.manager.summary(live).undownloaded);
    expect((await api("POST", `/api/rooms/${room.id}/downloaded`)).status).toBe(401);
    expect((await api("POST", `/api/rooms/${room.id}/downloaded`, {}, auth(tk))).status).toBe(200);
    expect(server.manager.summary(live).undownloaded).toBe(false);
  });

  it("needs a ticket for the room; spectators can read but not change", async () => {
    const a = await createRoom();
    const b = await createRoom();
    const tkA = await ticket(a.room.id);
    const spec = await ticket(a.room.id, { spectate: true });
    expect((await api("GET", `/api/rooms/${a.room.id}/checkpoints`)).status).toBe(401);
    expect((await api("GET", `/api/rooms/${a.room.id}/checkpoints`, undefined, auth(await ticket(b.room.id)))).status).toBe(401);
    const made = await api("POST", `/api/rooms/${a.room.id}/checkpoints`, {}, auth(tkA));
    expect((await api("GET", `/api/rooms/${a.room.id}/checkpoints`, undefined, auth(spec))).status).toBe(200);
    expect((await api("POST", `/api/rooms/${a.room.id}/checkpoints`, {}, auth(spec))).status).toBe(403);
    expect((await api("DELETE", `/api/rooms/${a.room.id}/checkpoints/${made.body.checkpoint.id}`, undefined, auth(spec))).status).toBe(403);
    expect((await api("DELETE", `/api/rooms/${a.room.id}/checkpoints/${made.body.checkpoint.id}`, undefined, auth(tkA))).status).toBe(200);
    expect((await api("GET", `/api/rooms/${a.room.id}/checkpoints/${made.body.checkpoint.id}`, undefined, auth(tkA))).status).toBe(404);
  });

  it("saves automatic checkpoints only when something changed, and keeps recent ones", async () => {
    const { room } = await createRoom();
    const live = server.manager.get(room.id)!;
    const t0 = Date.now();
    expect(server.manager.autoCheckpoints(t0 + 11 * 60_000)).toEqual([room.id]); // first one
    live.meta.lastActivity = t0 + 12 * 60_000;
    expect(server.manager.autoCheckpoints(t0 + 25 * 60_000)).toEqual([]); // unchanged map
    expect(live.meta.checkpoints).toHaveLength(1);

    const peer = await connected(room.id);
    for (let i = 0; i < 22; i++) {
      setProperty(peer.doc, toMapDoc(peer.doc).entities[1]!.id, "light", String(i));
      await waitFor(() => getProperty(toMapDoc(live.doc).entities[1]!, "light") === String(i));
      live.meta.lastActivity = Date.now() + (i + 1) * 60_000_000; // after the last checkpoint
      server.manager.autoCheckpoints(Date.now() + (i + 1) * 60_000_000 + 11 * 60_000);
    }
    // All were made within the last two hours, so all are kept (thinning is tested on its own).
    expect(live.meta.checkpoints!.filter((c) => c.auto)).toHaveLength(23);
  });

  it("limits manual checkpoints", async () => {
    const { room } = await createRoom();
    const live = server.manager.get(room.id)!;
    for (let i = 0; i < 30; i++) server.manager.createCheckpoint(live, { label: `c${i}`, auto: false, by: "t" });
    expect(() => server.manager.createCheckpoint(live, { auto: false, by: "t" })).toThrow(/30/);
    server.manager.createCheckpoint(live, { auto: true, by: "auto" }); // automatic ones are separate
  });

  it("keeps textures a checkpoint needs, and removes everything with the room", async () => {
    const { room, ownerKey } = await createRoom();
    const tk = await ticket(room.id);
    const up = await fetch(url(`/api/rooms/${room.id}/textures?name=wall`), { method: "POST", headers: auth(tk), body: new Uint8Array(PNG) });
    const hash = ((await up.json()) as any).hash as string;
    await api("POST", `/api/rooms/${room.id}/checkpoints`, {}, auth(tk));
    const live = server.manager.get(room.id)!;
    live.doc.getMap("textures").delete("wall"); // texture dropped from the live room

    expect(server.manager.collectBlobs(Date.now() + 2 * 3_600_000)).toBe(0); // the checkpoint still needs it
    expect(server.manager.blobs.has(hash, "png")).toBe(true);

    const { readdirSync } = await import("node:fs");
    expect(readdirSync(join(dir, "rooms")).some((f) => f.includes(".cp."))).toBe(true);
    await api("DELETE", `/api/rooms/${room.id}`, undefined, { "X-Owner-Key": ownerKey });
    expect(readdirSync(join(dir, "rooms")).some((f) => f.includes(".cp."))).toBe(false);
    expect(server.manager.collectBlobs(Date.now() + 2 * 3_600_000)).toBe(1);
  });

  it("survives a restart", async () => {
    const { room } = await createRoom();
    const tk = await ticket(room.id);
    const made = await api("POST", `/api/rooms/${room.id}/checkpoints`, { label: "keep me" }, auth(tk));
    await server.close();
    server = await startIn(dir);
    const tk2 = await ticket(room.id);
    const list = await api("GET", `/api/rooms/${room.id}/checkpoints`, undefined, auth(tk2));
    expect(list.body.checkpoints.map((c: any) => c.label)).toEqual(["keep me"]);
    expect((await api("GET", `/api/rooms/${room.id}/checkpoints/${made.body.checkpoint.id}`, undefined, auth(tk2))).status).toBe(200);
  });
});

describe("admins", () => {
  const H = { "X-Gullymop": "1" };

  async function adminApi(method: string, path: string, body?: unknown, cookie?: string, headers: Record<string, string> = H) {
    const res = await fetch(url(path), {
      method,
      headers: { "Content-Type": "application/json", ...headers, ...(cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any, setCookie: res.headers.get("set-cookie") };
  }

  async function signIn(username = "Alice", password = "correct horse battery") {
    const { AdminStore } = await import("../src/admins");
    new AdminStore(dir).set("alice", "correct horse battery");
    const res = await adminApi("POST", "/api/admin/login", { username, password });
    return { res, cookie: res.setCookie?.split(";")[0] ?? "" };
  }

  it("collects reports for admins to review and dismiss", async () => {
    const { room } = await createRoom({ name: "Reported" });
    const send = (body: unknown) => api("POST", `/api/rooms/${room.id}/report`, body);
    expect((await send({ reason: "spam", text: "  buy cheap textures  " })).status).toBe(201);
    expect((await adminApi("GET", "/api/admin/reports")).status).toBe(401);
    const { cookie } = await signIn("alice");
    const list = (await adminApi("GET", "/api/admin/reports", undefined, cookie)).body.reports;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ roomId: room.id, roomName: "Reported", reason: "spam", text: "buy cheap textures" });
    expect(list[0].from).toMatch(/^[0-9a-f]{12}$/);
    // Five an hour per address.
    for (let i = 0; i < 4; i++) await send({ reason: "other" });
    expect((await send({ reason: "other" })).status).toBe(429);
    expect((await adminApi("DELETE", `/api/admin/reports/${list[0].id}`, undefined, cookie)).status).toBe(200);
    expect((await adminApi("GET", "/api/admin/reports", undefined, cookie)).body.reports).toHaveLength(4);
  });

  it("stores salted hashes only, validates names and passwords, and ignores case in names", async () => {
    const { AdminStore } = await import("../src/admins");
    const { readFileSync } = await import("node:fs");
    const store = new AdminStore(dir);
    expect(store.set("Alice", "correct horse battery")).toBe("added");
    expect(store.set("alice", "another long password")).toBe("updated");
    expect(store.list()).toHaveLength(1);
    expect(readFileSync(join(dir, "admins.json"), "utf8")).not.toMatch(/horse|another long/);
    expect(store.verify("ALICE", "another long password")).toBe("alice");
    expect(store.verify("alice", "correct horse battery")).toBeNull();
    expect(store.verify("nobody", "whatever whatever")).toBeNull();
    expect(() => store.set("al", "correct horse battery")).toThrow(/Usernames/);
    expect(() => store.set("bob", "short")).toThrow(/at least/);
    expect(store.remove("alice")).toBe(true);
    expect(store.list()).toEqual([]);
  });

  it("signs in with a strict, HttpOnly cookie, and rejects bad logins", async () => {
    const { res, cookie } = await signIn();
    expect(res.status).toBe(200);
    expect(res.body.username).toBe("alice");
    expect(res.setCookie).toMatch(/HttpOnly/);
    expect(res.setCookie).toMatch(/SameSite=Strict/);
    expect((await adminApi("GET", "/api/admin/me", undefined, cookie)).body.username).toBe("alice");
    expect((await adminApi("POST", "/api/admin/login", { username: "alice", password: "wrong wrong wrong" })).status).toBe(401);
    expect((await adminApi("POST", "/api/admin/login", { username: "ghost", password: "correct horse battery" })).status).toBe(401);
    expect((await adminApi("GET", "/api/admin/me")).status).toBe(401);
  });

  it("requires the custom header on every admin request", async () => {
    const { cookie } = await signIn();
    expect((await adminApi("GET", "/api/admin/me", undefined, cookie, {})).status).toBe(403);
    expect((await adminApi("POST", "/api/admin/login", { username: "alice", password: "correct horse battery" }, undefined, {})).status).toBe(403);
  });

  it("rate limits login attempts", async () => {
    const { AdminStore } = await import("../src/admins");
    new AdminStore(dir).set("alice", "correct horse battery");
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) {
      statuses.push((await adminApi("POST", "/api/admin/login", { username: "alice", password: "nope nope nope" })).status);
    }
    expect(statuses.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(statuses[9]).toBe(429);
    // even the right password is refused while limited
    expect((await adminApi("POST", "/api/admin/login", { username: "alice", password: "correct horse battery" })).status).toBe(429);
  });

  it("rejects forged, wrong-kind and expired cookies, and ends the session when the admin is removed", async () => {
    const { cookie } = await signIn();
    expect((await adminApi("GET", "/api/admin/me", undefined, "gm_admin=garbage.garbage")).status).toBe(401);
    // a join ticket must not work as an admin cookie
    const { room } = await createRoom();
    const joined = await api("POST", `/api/rooms/${room.id}/join`, { name: "x", clientId: "abcdefgh1234" });
    expect((await adminApi("GET", "/api/admin/me", undefined, `gm_admin=${joined.body.ticket}`)).status).toBe(401);
    // expired
    const { signAdminToken } = await import("../src/security");
    const expired = signAdminToken({ kind: "admin", username: "alice", exp: Date.now() - 1000 }, server.config.secret);
    expect((await adminApi("GET", "/api/admin/me", undefined, `gm_admin=${expired}`)).status).toBe(401);

    const { AdminStore } = await import("../src/admins");
    new AdminStore(dir).remove("alice");
    expect((await adminApi("GET", "/api/admin/me", undefined, cookie)).status).toBe(401);
  });

  it("logs out by clearing the cookie", async () => {
    const { cookie } = await signIn();
    const out = await adminApi("POST", "/api/admin/logout", undefined, cookie);
    expect(out.setCookie).toMatch(/Max-Age=0/);
  });

  it("lists every room including unlisted ones, which the public list hides", async () => {
    const { cookie } = await signIn();
    await createRoom({ name: "open" });
    await createRoom({ name: "secret", listed: false });
    expect((await api("GET", "/api/rooms")).body.rooms.map((r: any) => r.name)).toEqual(["open"]);
    const all = await adminApi("GET", "/api/admin/rooms", undefined, cookie);
    expect(all.body.rooms.map((r: any) => r.name).sort()).toEqual(["open", "secret"]);
    expect((await adminApi("GET", "/api/admin/rooms")).status).toBe(401);
  });

  it("persists (pins) a room so it never expires, and the pin survives a restart", async () => {
    const { cookie } = await signIn();
    const { room } = await createRoom({ name: "goofing around" });
    expect((await adminApi("POST", `/api/admin/rooms/${room.id}/pin`, { pinned: true })).status).toBe(401);
    const pinned = await adminApi("POST", `/api/admin/rooms/${room.id}/pin`, { pinned: true }, cookie);
    expect(pinned.body.room).toMatchObject({ pinned: true, expiresAt: null });
    expect((await api("GET", "/api/rooms")).body.rooms[0].pinned).toBe(true);
    expect(server.manager.sweepExpired(Date.now() + 30 * 86_400_000)).toEqual([]);

    await server.close();
    server = await startIn(dir);
    expect((await api("GET", `/api/rooms/${room.id}`)).body.room.pinned).toBe(true);
    const { cookie: cookie2 } = await signIn();
    await adminApi("POST", `/api/admin/rooms/${room.id}/pin`, { pinned: false }, cookie2);
    expect(server.manager.sweepExpired(Date.now() + 30 * 86_400_000)).toEqual([room.id]);
  });

  it("shows admins what happened: daily totals and recent events, kept across restarts", async () => {
    const { cookie } = await signIn();
    expect((await adminApi("GET", "/api/admin/activity")).status).toBe(401);
    const { room } = await createRoom({ name: "Busy" });
    await connected(room.id, { name: "Visitor" });
    await fetch(url("/"));
    const got = await adminApi("GET", "/api/admin/activity", undefined, cookie);
    expect(got.status).toBe(200);
    const today = got.body.days[0];
    expect(today).toMatchObject({ roomsCreated: 1, joins: 1, people: 1 });
    expect(got.body.days).toHaveLength(30);
    expect(got.body.events.map((e: any) => [e.kind, e.who ?? e.roomName])).toEqual([
      ["join", "Visitor"],
      ["room-created", "Busy"],
    ]);
    expect(got.body.now.editors).toBe(1);
    expect(JSON.stringify(got.body)).not.toMatch(/127\.0\.0\.1|::1/);

    await server.close();
    server = await startIn(dir);
    const { cookie: cookie2 } = await signIn();
    const again = await adminApi("GET", "/api/admin/activity", undefined, cookie2);
    expect(again.body.days[0]).toMatchObject({ roomsCreated: 1, joins: 1 });
    expect(again.body.events).toHaveLength(2);
  });

  it("lets an admin delete any room", async () => {
    const { cookie } = await signIn();
    const { room } = await createRoom();
    expect((await adminApi("DELETE", `/api/admin/rooms/${room.id}`, undefined, cookie)).status).toBe(200);
    expect((await api("GET", `/api/rooms/${room.id}`)).status).toBe(404);
  });

  it("the command line tool adds, lists and removes admins", async () => {
    const { execFileSync } = await import("node:child_process");
    const cwd = join(__dirname, "..");
    const run = (args: string[], input = "") =>
      execFileSync("pnpm", ["exec", "tsx", "src/cli.ts", ...args], {
        cwd,
        input,
        env: { ...process.env, GULLYMOP_DATA_DIR: dir },
        encoding: "utf8",
      });
    expect(run(["add", "Sleepy"], "a long enough password\n")).toMatch(/sleepy added/);
    expect(run(["list"])).toMatch(/sleepy/);
    const res = await adminApi("POST", "/api/admin/login", { username: "sleepy", password: "a long enough password" });
    expect(res.status).toBe(200);
    expect(() => run(["add", "bob"], "short\n")).toThrow();
    expect(run(["remove", "sleepy"])).toMatch(/Removed sleepy/);
    expect(run(["list"])).toMatch(/No admins/);
  }, 60_000);
});

describe("unique room names", () => {
  it("refuses a name that is taken, ignoring case and extra spaces", async () => {
    await createRoom({ name: "Corridor Jam" });
    for (const same of ["Corridor Jam", "corridor jam", "  CORRIDOR   jam  "]) {
      const res = await api("POST", "/api/rooms", { name: same });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/already exists/);
    }
    expect((await api("GET", "/api/rooms")).body.rooms).toHaveLength(1);
  });

  it("frees a name when the room is deleted or expires", async () => {
    const a = await createRoom({ name: "Hangout" });
    await api("DELETE", `/api/rooms/${a.room.id}`, undefined, { "X-Owner-Key": a.ownerKey });
    expect((await api("POST", "/api/rooms", { name: "hangout" })).status).toBe(201);
    expect(server.manager.sweepExpired(Date.now() + 8 * 86_400_000)).toHaveLength(1);
    expect((await api("POST", "/api/rooms", { name: "Hangout" })).status).toBe(201);
  });

  it("can number the name instead when asked", async () => {
    const names: string[] = [];
    for (let i = 0; i < 3; i++) {
      const res = await api("POST", "/api/rooms", { name: "Casey's room", autoNumber: true });
      expect(res.status).toBe(201);
      names.push(res.body.room.name);
    }
    expect(names).toEqual(["Casey's room", "Casey's room 2", "Casey's room 3"]);
  });

  it("treats a missing name as Untitled room, which is also unique", async () => {
    expect((await api("POST", "/api/rooms", {})).body.room.name).toBe("Untitled room");
    expect((await api("POST", "/api/rooms", {})).status).toBe(409);
  });
});

describe("public maps", () => {
  const H = { "X-Gullymop": "1" };
  const owner = (key: string) => ({ "X-Owner-Key": key });

  async function publish(roomId: string, key: string, body: Record<string, unknown>) {
    return api("PUT", `/api/rooms/${roomId}/public`, body, owner(key));
  }

  it("shows a picture the owner sets, and keeps its file", async () => {
    const PNG = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const { room, ownerKey } = await createRoom({ name: "Pictured" });
    const put = (headers: Record<string, string>) =>
      fetch(url(`/api/rooms/${room.id}/thumbnail`), { method: "PUT", headers, body: new Uint8Array(PNG) }).then((r) => r.status);
    expect(await put({ "X-Owner-Key": ownerKey })).toBe(409); // not public yet
    await api("PUT", `/api/rooms/${room.id}/public`, { enabled: true, license: "cc0", author: "" }, { "X-Owner-Key": ownerKey });
    expect(await put({})).toBe(403);
    expect(await put({ "X-Owner-Key": ownerKey })).toBe(200);
    const [listed] = (await api("GET", "/api/public")).body.maps;
    expect(listed.thumb).toMatch(/^[0-9a-f]{64}$/);
    const img = await fetch(url(`/api/public/${room.id}/thumbnail/${listed.thumb}`));
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");
    expect(server.manager.collectBlobs(Date.now() + 2 * 3_600_000)).toBe(0);
  });

  it("is off by default: a room is not listed or viewable as a public map", async () => {
    const { room } = await createRoom();
    expect((await api("GET", "/api/public")).body.maps).toEqual([]);
    expect((await api("GET", `/api/public/${room.id}`)).status).toBe(404);
    expect((await api("GET", `/api/public/${room.id}/download`)).status).toBe(404);
    expect((await api("GET", `/api/rooms/${room.id}`)).body.room.publicMap).toBeNull();
  });

  it("only the owner (or an admin) can publish, with a valid license", async () => {
    const { room, ownerKey } = await createRoom();
    const ok = { enabled: true, license: "cc-by", author: "  Casey  " };
    expect((await api("PUT", `/api/rooms/${room.id}/public`, ok)).status).toBe(403);
    expect((await publish(room.id, "wrong-key", ok)).status).toBe(403);
    expect((await publish(room.id, ownerKey, { enabled: true, license: "my-own-license" })).status).toBe(400);
    expect((await publish(room.id, ownerKey, { enabled: true })).status).toBe(400);
    expect((await publish(room.id, ownerKey, { license: "cc-by" })).status).toBe(400);
    const done = await publish(room.id, ownerKey, ok);
    expect(done.status).toBe(200);
    expect(done.body.room.publicMap).toEqual({ license: "cc-by", author: "Casey", featured: false, tags: [] });
  });

  it("lists published maps with counts, and hides the room again when unpublished", async () => {
    const a = await createRoom({ name: "Open map" });
    await createRoom({ name: "Private map" });
    await publish(a.room.id, a.ownerKey, { enabled: true, license: "cc0", author: "Ann" });
    const list = (await api("GET", "/api/public")).body.maps;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: a.room.id,
      name: "Open map",
      author: "Ann",
      license: "cc0",
      format: "valve",
      hasPassword: false,
      pinned: false,
    });
    expect(list[0].brushes).toBeGreaterThan(0);
    expect(JSON.stringify(list)).not.toMatch(/hash|salt|ownerKey/i);

    await publish(a.room.id, a.ownerKey, { enabled: false });
    expect((await api("GET", "/api/public")).body.maps).toEqual([]);
    expect((await api("GET", `/api/public/${a.room.id}`)).status).toBe(404);
  });

  it("serves the live map to anyone, even from a password room", async () => {
    const { room, ownerKey } = await createRoom({ password: "secret-pw" });
    await publish(room.id, ownerKey, { enabled: true, license: "cc-by", author: "Ann" });
    const peer = await connected(room.id, { password: "secret-pw" });
    setProperty(peer.doc, toMapDoc(peer.doc).entities[1]!.id, "light", "777");
    await waitFor(() => getProperty(toMapDoc(server.manager.get(room.id)!.doc).entities[1]!, "light") === "777");

    const res = await api("GET", `/api/public/${room.id}`);
    expect(res.status).toBe(200);
    expect(res.body.map).toMatchObject({ name: expect.any(String), license: "cc-by", hasPassword: true });
    const props = res.body.doc.entities[1].properties as Array<[string, string]>;
    expect(props.find(([k]) => k === "light")?.[1]).toBe("777");
    expect(JSON.stringify(res.body)).not.toMatch(/ownerKey|passwordHash/);
  });

  it("downloads a .map with a license header that still parses, only if the license allows", async () => {
    const { room, ownerKey } = await createRoom({ name: "Fancy map" });
    await publish(room.id, ownerKey, { enabled: true, license: "view-only", author: "Ann" });
    expect((await api("GET", `/api/public/${room.id}/download`)).status).toBe(403);

    await publish(room.id, ownerKey, { enabled: true, license: "cc-by-sa", author: "Ann" });
    const res = await fetch(url(`/api/public/${room.id}/download`));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Fancy_map.map"');
    const text = await res.text();
    expect(text).toMatch(/^\/\/ Fancy map\n\/\/ By Ann\n\/\/ License: CC BY-SA 4\.0 https:\/\/creativecommons\.org\/licenses\/by-sa\/4\.0\//);
    const live = toMapDoc(server.manager.get(room.id)!.doc);
    const { docsEqual } = await import("@gullymop/mapcore");
    expect(docsEqual(parseMap(text), live)).toBe(true);
  });

  it("serves textures of public maps without a ticket, and nothing else", async () => {
    const PNG = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    const { room, ownerKey } = await createRoom();
    const join = await api("POST", `/api/rooms/${room.id}/join`, { name: "x", clientId: "abcdefgh1234" });
    const up = await fetch(url(`/api/rooms/${room.id}/textures?name=wall`), {
      method: "POST",
      headers: { Authorization: `Bearer ${join.body.ticket}` },
      body: new Uint8Array(PNG),
    });
    const hash = ((await up.json()) as any).hash as string;
    expect((await fetch(url(`/api/public/${room.id}/textures/${hash}`))).status).toBe(404); // not public yet
    await publish(room.id, ownerKey, { enabled: true, license: "cc0" });
    const res = await fetch(url(`/api/public/${room.id}/textures/${hash}`));
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await api("GET", `/api/public/${room.id}`)).body.textures).toEqual({ wall: { hash, ext: "png" } });
    expect((await fetch(url(`/api/public/${room.id}/textures/${"0".repeat(64)}`))).status).toBe(404);
    expect((await fetch(url(`/api/public/${room.id}/anything`))).status).toBe(404);
  });

  it("disappears with the room, and the choice survives a restart", async () => {
    const a = await createRoom({ name: "Stays" });
    const b = await createRoom({ name: "Goes" });
    await publish(a.room.id, a.ownerKey, { enabled: true, license: "cc-by-nc", author: "Ann" });
    await publish(b.room.id, b.ownerKey, { enabled: true, license: "cc0" });
    await server.close();
    server = await startIn(dir);
    expect((await api("GET", "/api/public")).body.maps.map((m: any) => m.name).sort()).toEqual(["Goes", "Stays"]);
    await api("DELETE", `/api/rooms/${b.room.id}`, undefined, owner(b.ownerKey));
    expect((await api("GET", "/api/public")).body.maps.map((m: any) => m.name)).toEqual(["Stays"]);
  });

  it("keeps tidy tags the owner gives a public map", async () => {
    const { room, ownerKey } = await createRoom({ name: "Tagged" });
    await publish(room.id, ownerKey, { enabled: true, license: "cc0", tags: ["  Speed Run!! ", "dm", "DM", 7, "a".repeat(40), "x", "y", "z", "extra"] });
    const [m] = (await api("GET", "/api/public")).body.maps;
    expect(m.tags).toEqual(["speed run", "dm", "a".repeat(24), "x", "y"]);
    expect((await api("GET", `/api/rooms/${room.id}`)).body.room.publicMap.tags).toEqual(m.tags);
  });

  it("lists maps an admin features first", async () => {
    const { AdminStore } = await import("../src/admins");
    new AdminStore(dir).set("alice", "correct horse battery");
    const login = await fetch(url("/api/admin/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...H },
      body: JSON.stringify({ username: "alice", password: "correct horse battery" }),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    const a = await createRoom({ name: "Older" });
    await publish(a.room.id, a.ownerKey, { enabled: true, license: "cc0" });
    const b = await createRoom({ name: "Newer" });
    await publish(b.room.id, b.ownerKey, { enabled: true, license: "cc0" });
    server.manager.get(a.room.id)!.meta.lastActivity -= 60_000;
    expect((await api("GET", "/api/public")).body.maps.map((m: any) => m.name)).toEqual(["Newer", "Older"]);
    const feature = (featured: boolean, headers: Record<string, string>) => api("POST", `/api/admin/rooms/${a.room.id}/feature`, { featured }, headers);
    expect((await feature(true, H)).status).toBe(401);
    expect((await feature(true, { Cookie: cookie, ...H })).body.map.featured).toBe(true);
    const listed = (await api("GET", "/api/public")).body.maps;
    expect(listed.map((m: any) => [m.name, m.featured])).toEqual([["Older", true], ["Newer", false]]);
    // Re-publishing (changing the license) keeps the feature.
    await publish(a.room.id, a.ownerKey, { enabled: true, license: "cc-by" });
    expect((await api("GET", "/api/public")).body.maps[0].featured).toBe(true);
    const c = await createRoom({ name: "Private" });
    expect((await api("POST", `/api/admin/rooms/${c.room.id}/feature`, { featured: true }, { Cookie: cookie, ...H })).status).toBe(409);
  });

  it("lets a signed-in admin unpublish any map, but not publish with a plain request", async () => {
    const { AdminStore } = await import("../src/admins");
    new AdminStore(dir).set("alice", "correct horse battery");
    const login = await fetch(url("/api/admin/login"), {
      method: "POST",
      headers: { "Content-Type": "application/json", ...H },
      body: JSON.stringify({ username: "alice", password: "correct horse battery" }),
    });
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0]!;
    const { room, ownerKey } = await createRoom();
    await publish(room.id, ownerKey, { enabled: true, license: "cc0" });

    // the cookie alone (without the custom header) is not enough
    expect((await api("PUT", `/api/rooms/${room.id}/public`, { enabled: false }, { Cookie: cookie })).status).toBe(403);
    const off = await api("PUT", `/api/rooms/${room.id}/public`, { enabled: false }, { Cookie: cookie, ...H });
    expect(off.status).toBe(200);
    expect(off.body.room.publicMap).toBeNull();
  });

  it("publishes the license list in the server config", async () => {
    const cfg = (await api("GET", "/api/config")).body;
    expect(cfg.licenses.map((l: any) => l.id)).toEqual(["view-only", "cc0", "cc-by", "cc-by-sa", "cc-by-nc", "cc-by-nc-sa"]);
    expect(cfg.licenses[0].download).toBe(false);
  });
});
