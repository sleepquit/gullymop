import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, sep } from "node:path";
import { WebSocketServer } from "ws";
import { setTextureEntry, textureManifest, toMapDoc } from "@gullymop/doc";
import { serializeMap } from "@gullymop/mapcore";
import { CONTENT_TYPES, imageSize, sniffImage, stripMetadata, validTextureName, type ImageExt } from "./blobs";
import type { ServerConfig } from "./config";
import { RoomError, RoomManager, cleanName, cleanTags, type CheckpointInfo } from "./rooms";
import { AdminStore } from "./admins";
import { LICENSES, licenseById } from "./licenses";
import { RateLimiter, signAdminToken, signTicket, verifyAdminToken, verifyTicket, type Role } from "./security";
import { attachConnection, broadcastChatRemoval, broadcastDeletedChange, broadcastReadOnly } from "./sync";
import { REPORT_REASONS, ReportStore } from "./reports";
import { ActivityLog } from "./activity";
import { counters, renderMetrics } from "./metrics";

export interface RunningServer {
  port: number;
  config: ServerConfig;
  manager: RoomManager;
  close(): Promise<void>;
}

const TICKET_TTL_MS = 12 * 60 * 60 * 1000;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(text);
}

async function readJson(req: IncomingMessage, limit: number): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RoomError(413, "Request body is too large.");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("not an object");
    return value as Record<string, unknown>;
  } catch {
    throw new RoomError(400, "Request body must be a JSON object.");
  }
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) throw new RoomError(413, "That file is too large.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new RoomError(413, "That file is too large.");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

function serveStatic(config: ServerConfig, req: IncomingMessage, res: ServerResponse): boolean {
  const dist = config.clientDist;
  if (!dist || !existsSync(dist) || (req.method !== "GET" && req.method !== "HEAD")) return false;
  const url = new URL(req.url ?? "/", "http://localhost");
  let rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  if (rel === "" || rel.endsWith(sep)) rel = join(rel, "index.html");
  let file = join(dist, rel);
  if (!file.startsWith(dist)) return false;
  if (!existsSync(file) || !statSync(file).isFile()) file = join(dist, "index.html"); // single-page app
  if (!existsSync(file)) return false;
  const body = readFileSync(file);
  res.writeHead(200, {
    "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
    "Content-Length": body.length,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": file.includes(`${sep}assets${sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
  });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}

const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

export async function startServer(config: ServerConfig): Promise<RunningServer> {
  const manager = new RoomManager(config);
  manager.setRoomHook((room) => {
    room.onFull = () => broadcastReadOnly(room);
    room.onDeletedChange = () => {
      manager.touch(room);
      broadcastDeletedChange(room);
    };
  });
  const createLimiter = new RateLimiter(config.createsPerHour, 3_600_000);
  const joinLimiter = new RateLimiter(30, 60_000);
  const uploadLimiter = new RateLimiter(40, 60_000);
  const checkpointLimiter = new RateLimiter(20, 60_000);
  const loginLimiter = new RateLimiter(8, 10 * 60_000);
  const reportLimiter = new RateLimiter(5, 3_600_000);
  const reports = new ReportStore(config.dataDir, config.secret);
  const activity = new ActivityLog(config.dataDir, config.secret);
  /** People connected to rooms now, as editors and spectators. */
  const onlineNow = (): { editors: number; spectators: number } => {
    let editors = 0;
    let spectators = 0;
    for (const r of manager.list({ includeUnlisted: true })) {
      editors += r.editors;
      spectators += r.spectators;
    }
    return { editors, spectators };
  };
  // Edits and chat are counted where messages arrive (sync.ts); fold them into the day's totals each minute.
  let seenEdits = counters.edits;
  let seenChat = counters.chatMessages;
  const activityTimer = setInterval(() => {
    if (counters.edits !== seenEdits) activity.count("edits", counters.edits - seenEdits);
    if (counters.chatMessages !== seenChat) activity.count("chatMessages", counters.chatMessages - seenChat);
    seenEdits = counters.edits;
    seenChat = counters.chatMessages;
    const n = onlineNow();
    activity.online(n.editors + n.spectators);
  }, 60_000);
  activityTimer.unref();
  const startedAt = Date.now();
  /** Whether a name contains a word from GULLYMOP_BLOCKED_WORDS_FILE. */
  const blocked = (name: string): boolean => {
    const n = name.toLowerCase();
    return config.blockedWords.some((w) => n.includes(w));
  };
  const allowed = (name: string): string => {
    if (blocked(name)) throw new RoomError(400, "That name is not allowed here. Pick another.");
    return name;
  };
  const admins = new AdminStore(config.dataDir);

  const clientIp = (req: IncomingMessage): string => {
    if (config.trustProxy) {
      const forwarded = req.headers["x-forwarded-for"];
      const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
      if (first) return first;
    }
    return req.socket.remoteAddress ?? "unknown";
  };

  /** Checks the join ticket in `Authorization: Bearer ...` belongs to this room. */
  function ticketFor(req: IncomingMessage, roomId: string) {
    const header = req.headers["authorization"];
    const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : "";
    const ticket = verifyTicket(token, config.secret);
    if (!ticket || ticket.roomId !== roomId) throw new RoomError(401, "Join the room first.");
    return ticket;
  }

  async function handleTextures(
    req: IncomingMessage,
    res: ServerResponse,
    roomId: string,
    hash: string | undefined,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const room = manager.get(roomId);
    if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");
    const ticket = ticketFor(req, roomId);

    if (method === "GET" && hash) {
      const entry = [...textureManifest(room.doc).values()].find((e) => e.hash === hash);
      const data = entry ? manager.blobs.read(hash, entry.ext) : null;
      if (!entry || !data) throw new RoomError(404, "No such texture.");
      res.writeHead(200, {
        "Content-Type": CONTENT_TYPES[entry.ext as ImageExt] ?? "application/octet-stream",
        "Content-Length": data.length,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      });
      res.end(data);
      return;
    }

    if (method === "POST" && !hash) {
      if (ticket.role !== "editor") throw new RoomError(403, "Spectators cannot upload textures.");
      if (!uploadLimiter.take(`${ticket.clientId}`)) throw new RoomError(429, "Uploading too fast. Wait a moment.");
      const query = new URL(req.url ?? "/", "http://localhost").searchParams;
      const name = query.get("name");
      if (!validTextureName(name)) {
        throw new RoomError(400, "Texture names may use letters, digits and _ - . / * + { } # ~ ! $ only (up to 128 characters).");
      }
      const raw = await readBody(req, config.maxTextureBytes);
      const ext = sniffImage(raw, query.get("ext") === "tga");
      if (!ext) throw new RoomError(415, "Only PNG, JPEG, WebP and TGA images can be uploaded.");
      const dims = imageSize(raw, ext);
      if (!dims || dims.width < 1 || dims.height < 1) throw new RoomError(415, "That image looks damaged.");
      if (dims.width > config.maxTextureSize || dims.height > config.maxTextureSize) {
        throw new RoomError(413, `Textures can be at most ${config.maxTextureSize} pixels wide and high.`);
      }
      // What is stored (and counted) is the image without its metadata.
      const body = stripMetadata(raw, ext);

      const manifest = textureManifest(room.doc);
      const kept = [...manifest].filter(([n]) => n !== name).map(([, e]) => e);
      if (manifest.size - (manifest.has(name) ? 1 : 0) >= config.maxRoomTextures) {
        throw new RoomError(413, `This room already has ${config.maxRoomTextures} textures.`);
      }
      const distinct = new Map(kept.map((e) => [e.hash, e.bytes]));
      const total = [...distinct.values()].reduce((a, b) => a + b, 0) + (distinct.has(sha(body)) ? 0 : body.length);
      if (total > config.maxRoomTextureBytes) {
        throw new RoomError(413, "This room has used up its texture space.");
      }

      const newHash = manager.blobs.put(body, ext);
      room.knownHashes.add(newHash);
      counters.uploads++;
      activity.count("uploads");
      const entry = { hash: newHash, ext, bytes: body.length, by: ticket.name, at: Date.now() };
      setTextureEntry(room.doc, name, entry);
      return sendJson(res, 200, { name, ...entry });
    }

    throw new RoomError(404, "Not found.");
  }

  async function handleCheckpoints(
    req: IncomingMessage,
    res: ServerResponse,
    roomId: string,
    cpId: string | undefined,
  ): Promise<void> {
    const method = req.method ?? "GET";
    const room = manager.get(roomId);
    if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");
    const ticket = ticketFor(req, roomId);
    const strip = ({ digest: _d, hashes: _h, ...rest }: CheckpointInfo) => rest;

    if (method === "GET" && !cpId) {
      return sendJson(res, 200, { checkpoints: (room.meta.checkpoints ?? []).map(strip).reverse() });
    }
    if (method === "GET" && cpId) {
      const data = manager.readCheckpoint(room, cpId);
      const info = room.meta.checkpoints?.find((c) => c.id === cpId);
      if (!data || !info) throw new RoomError(404, "No such checkpoint.");
      return sendJson(res, 200, { checkpoint: strip(info), ...data, authors: room.meta.authors ?? {}, deleted: room.meta.recentlyDeleted?.map(({ id, by, at }) => ({ id, by, at })) ?? [] });
    }
    if (ticket.role !== "editor") throw new RoomError(403, "Spectators cannot change history.");
    if (!checkpointLimiter.take(ticket.clientId)) throw new RoomError(429, "Too many checkpoint changes. Wait a moment.");

    if (method === "POST" && !cpId) {
      const body = await readJson(req, 4096);
      const info = manager.createCheckpoint(room, {
        ...(typeof body["label"] === "string" ? { label: body["label"] } : {}),
        auto: false,
        by: ticket.name,
      });
      return sendJson(res, 201, { checkpoint: info ? strip(info) : null });
    }
    if (method === "DELETE" && cpId) {
      if (!manager.removeCheckpoint(room, cpId)) throw new RoomError(404, "No such checkpoint.");
      return sendJson(res, 200, { deleted: true });
    }
    throw new RoomError(404, "Not found.");
  }

  const ADMIN_COOKIE = "gm_admin";
  const ADMIN_TTL_MS = 12 * 60 * 60 * 1000;

  function cookieOf(req: IncomingMessage, name: string): string {
    for (const part of (req.headers["cookie"] ?? "").split(";")) {
      const [k, ...rest] = part.trim().split("=");
      if (k === name) return rest.join("=");
    }
    return "";
  }

  function isHttps(req: IncomingMessage): boolean {
    if ((req.socket as { encrypted?: boolean }).encrypted) return true;
    return config.trustProxy && req.headers["x-forwarded-proto"] === "https";
  }

  /** The signed-in admin's name, or null. Never throws. */
  function adminOrNull(req: IncomingMessage): string | null {
    const token = verifyAdminToken(cookieOf(req, ADMIN_COOKIE), config.secret);
    return token && admins.has(token.username) ? token.username : null;
  }

  /** The signed-in admin's name, or throws 401. A removed admin loses access at once. */
  function requireAdmin(req: IncomingMessage): string {
    const token = verifyAdminToken(cookieOf(req, ADMIN_COOKIE), config.secret);
    if (!token || !admins.has(token.username)) throw new RoomError(401, "Not signed in as an admin.");
    return token.username;
  }

  async function handleAdmin(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? "GET";
    // A custom header cannot be sent by another site without our permission (defence in depth with SameSite).
    if (req.headers["x-gullymop"] !== "1") throw new RoomError(403, "Forbidden.");

    if (method === "POST" && path === "/api/admin/login") {
      if (!loginLimiter.take(clientIp(req))) throw new RoomError(429, "Too many sign-in attempts. Try again in a few minutes.");
      const body = await readJson(req, 4096);
      const username = typeof body["username"] === "string" ? body["username"] : "";
      const password = typeof body["password"] === "string" ? body["password"] : "";
      const who = admins.verify(username, password);
      if (!who) throw new RoomError(401, "Wrong username or password.");
      const token = signAdminToken({ kind: "admin", username: who, exp: Date.now() + ADMIN_TTL_MS }, config.secret);
      res.setHeader(
        "Set-Cookie",
        `${ADMIN_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ADMIN_TTL_MS / 1000}${isHttps(req) ? "; Secure" : ""}`,
      );
      return sendJson(res, 200, { username: who });
    }
    if (method === "POST" && path === "/api/admin/logout") {
      res.setHeader("Set-Cookie", `${ADMIN_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
      return sendJson(res, 200, { ok: true });
    }

    const username = requireAdmin(req);
    if (method === "GET" && path === "/api/admin/me") return sendJson(res, 200, { username });
    if (method === "GET" && path === "/api/admin/reports") return sendJson(res, 200, { reports: reports.list() });
    if (method === "GET" && path === "/api/admin/activity") {
      const now = onlineNow();
      const inUse = manager
        .list({ includeUnlisted: true })
        .filter((r) => r.editors + r.spectators > 0)
        .map((r) => ({ id: r.id, name: r.name, editors: r.editors, spectators: r.spectators }));
      return sendJson(res, 200, { ...activity.summary(30), now: { ...now, rooms: manager.count, loadedRooms: manager.loadedCount, inUse }, startedAt });
    }
    const rep = /^\/api\/admin\/reports\/([0-9a-f]{12})$/.exec(path);
    if (rep && method === "DELETE") {
      if (!reports.remove(rep[1]!)) throw new RoomError(404, "No such report.");
      return sendJson(res, 200, { deleted: true });
    }
    if (method === "GET" && path === "/api/admin/rooms") {
      return sendJson(res, 200, { rooms: manager.list({ includeUnlisted: true }) });
    }
    const m = /^\/api\/admin\/rooms\/([A-Za-z0-9]+)(?:\/(pin|feature))?$/.exec(path);
    if (m) {
      const room = manager.get(m[1]!);
      if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");
      if (method === "POST" && m[2] === "pin") {
        const body = await readJson(req, 1024);
        if (typeof body["pinned"] !== "boolean") throw new RoomError(400, "Say whether to pin the room.");
        manager.setPinned(room, body["pinned"]);
        return sendJson(res, 200, { room: manager.summary(room) });
      }
      if (method === "POST" && m[2] === "feature") {
        const body = await readJson(req, 1024);
        if (typeof body["featured"] !== "boolean") throw new RoomError(400, "Say whether to feature the map.");
        manager.setFeatured(room, body["featured"]);
        return sendJson(res, 200, { map: manager.publicSummary(room) });
      }
      if (method === "DELETE" && !m[2]) {
        manager.delete(room.meta.id);
        return sendJson(res, 200, { deleted: true });
      }
    }
    throw new RoomError(404, "Not found.");
  }

  const publicLimiter = new RateLimiter(120, 60_000);

  const fileSafe = (name: string): string => name.replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "map";

  /** Public maps: anyone may look, with no room ticket. Only rooms whose owner listed them are visible. */
  async function handlePublic(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if ((req.method ?? "GET") !== "GET") throw new RoomError(405, "Method not allowed.");
    if (!publicLimiter.take(clientIp(req))) throw new RoomError(429, "Too many requests. Wait a moment.");
    if (path === "/api/public") return sendJson(res, 200, { maps: manager.listPublic() });

    const m = /^\/api\/public\/([A-Za-z0-9]+)(?:\/(download)|\/textures\/([0-9a-f]{64})|\/thumbnail\/([0-9a-f]{64}))?$/.exec(path);
    const room = m ? manager.get(m[1]!) : undefined;
    const summary = room ? manager.publicSummary(room) : null;
    if (!m || !room || !summary) throw new RoomError(404, "That public map does not exist (it may have expired or been unlisted).");
    const license = licenseById(summary.license);

    if (m[4]) {
      const ext = (["webp", "png", "jpg"] as const).find((x) => manager.blobs.has(m[4]!, x));
      const data = summary.thumb === m[4] && ext ? manager.blobs.read(m[4], ext) : null;
      if (!ext || !data) throw new RoomError(404, "No such picture.");
      res.writeHead(200, {
        "Content-Type": CONTENT_TYPES[ext],
        "Content-Length": data.length,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      });
      res.end(data);
      return;
    }

    if (m[3]) {
      const entry = [...textureManifest(room.doc).values()].find((e) => e.hash === m[3]);
      const data = entry ? manager.blobs.read(m[3], entry.ext) : null;
      if (!entry || !data) throw new RoomError(404, "No such texture.");
      res.writeHead(200, {
        "Content-Type": CONTENT_TYPES[entry.ext as ImageExt] ?? "application/octet-stream",
        "Content-Length": data.length,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      });
      res.end(data);
      return;
    }

    if (m[2]) {
      if (!license?.download) throw new RoomError(403, "The owner has not allowed downloads of this map.");
      activity.count("downloads");
      activity.event("download", { roomId: room.meta.id, roomName: summary.name });
      const header = [
        `// ${summary.name}`,
        ...(summary.author ? [`// By ${summary.author}`] : []),
        `// License: ${license.label}${license.url ? ` ${license.url}` : ""}`,
        `// Exported from Gullymop`,
        "",
      ].join("\n");
      const text = header + serializeMap(toMapDoc(room.doc));
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileSafe(summary.name)}.map"`,
        "Content-Length": Buffer.byteLength(text),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(text);
      return;
    }

    const textures = Object.fromEntries(
      [...textureManifest(room.doc)].map(([name, e]) => [name, { hash: e.hash, ext: e.ext }]),
    );
    activity.count("publicViews");
    activity.event("public-view", { roomId: room.meta.id, roomName: summary.name });
    return sendJson(res, 200, { map: summary, doc: toMapDoc(room.doc), textures });
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? "GET";

    if (method === "GET" && path === "/metrics" && config.metricsToken) {
      const auth = req.headers["authorization"];
      if (auth !== `Bearer ${config.metricsToken}`) throw new RoomError(401, "Metrics need the token.");
      let editors = 0;
      let spectators = 0;
      for (const r of manager.list({ includeUnlisted: true })) {
        editors += r.editors;
        spectators += r.spectators;
      }
      const text = renderMetrics({ rooms: manager.count, loadedRooms: manager.loadedCount, editors, spectators }, startedAt);
      res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Content-Length": Buffer.byteLength(text) });
      res.end(text);
      return;
    }
    if (method === "GET" && path === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        rooms: manager.count,
        loaded: manager.loadedCount,
        memoryMB: Math.round(process.memoryUsage().rss / 1048576),
      });
    }
    if (method === "GET" && path === "/api/config") {
      return sendJson(res, 200, {
        idleDays: config.idleDays,
        maxEditorsLimit: config.maxEditorsLimit,
        allowUnlisted: config.allowUnlisted,
        licenses: LICENSES,
      });
    }
    if (method === "GET" && path === "/api/rooms") {
      return sendJson(res, 200, { rooms: manager.list() });
    }

    if (method === "POST" && path === "/api/rooms") {
      if (!createLimiter.take(clientIp(req))) throw new RoomError(429, "Too many rooms created. Try again later.");
      const body = await readJson(req, config.maxMapBytes + 64 * 1024);
      const { room, ownerKey } = manager.create({
        name: allowed(cleanName(body["name"], "Untitled room")),
        password: typeof body["password"] === "string" && body["password"] !== "" ? body["password"] : undefined,
        maxEditors: typeof body["maxEditors"] === "number" ? body["maxEditors"] : undefined,
        listed: typeof body["listed"] === "boolean" ? body["listed"] : undefined,
        mapText: typeof body["mapText"] === "string" ? body["mapText"] : undefined,
        autoNumber: body["autoNumber"] === true,
      });
      activity.count("roomsCreated");
      activity.event("room-created", { roomId: room.meta.id, roomName: room.meta.name, ...(typeof body["mapText"] === "string" ? { detail: "from a map file" } : {}) });
      return sendJson(res, 201, { room: manager.summary(room), ownerKey });
    }

    if (path.startsWith("/api/admin/")) return handleAdmin(req, res, path);
    if (path === "/api/public" || path.startsWith("/api/public/")) return handlePublic(req, res, path);

    const cps = /^\/api\/rooms\/([A-Za-z0-9]+)\/checkpoints(?:\/([0-9a-f]{12}))?$/.exec(path);
    if (cps) return handleCheckpoints(req, res, cps[1]!, cps[2]);

    const tex = /^\/api\/rooms\/([A-Za-z0-9]+)\/textures(?:\/([0-9a-f]{64}))?$/.exec(path);
    if (tex) return handleTextures(req, res, tex[1]!, tex[2]);

    const thumb = /^\/api\/rooms\/([A-Za-z0-9]+)\/thumbnail$/.exec(path);
    if (thumb && method === "PUT") {
      const room = manager.get(thumb[1]!);
      if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");
      const key = req.headers["x-owner-key"];
      const owner = manager.isOwner(room, Array.isArray(key) ? key[0] : key);
      const admin = req.headers["x-gullymop"] === "1" && adminOrNull(req) !== null;
      if (!owner && !admin) throw new RoomError(403, "Only the room owner can set the map's picture.");
      const body = await readBody(req, 512 * 1024);
      const ext = sniffImage(body, false);
      const dims = ext ? imageSize(body, ext) : null;
      if (!ext || ext === "tga" || !dims) throw new RoomError(415, "The picture must be a PNG, JPEG or WebP image.");
      if (dims.width > 1024 || dims.height > 1024) throw new RoomError(413, "The picture can be at most 1024 pixels wide and high.");
      manager.setThumbnail(room, manager.blobs.put(stripMetadata(body, ext), ext));
      return sendJson(res, 200, { room: manager.summary(room) });
    }

    const report = /^\/api\/rooms\/([A-Za-z0-9]+)\/report$/.exec(path);
    if (report && method === "POST") {
      const room = manager.get(report[1]!);
      if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");
      if (!reportLimiter.take(clientIp(req))) throw new RoomError(429, "You have sent several reports already. Try again later.");
      const body = await readJson(req, 4096);
      const reason = REPORT_REASONS.find((r) => r === body["reason"]) ?? "other";
      const text = typeof body["text"] === "string" ? body["text"].replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim().slice(0, 500) : "";
      counters.reports++;
      activity.event("report", { roomId: room.meta.id, roomName: room.meta.name, detail: reason });
      reports.add({ roomId: room.meta.id, roomName: room.meta.name, reason, text, ip: clientIp(req) });
      return sendJson(res, 201, { ok: true });
    }

    const deleted = /^\/api\/rooms\/([A-Za-z0-9]+)\/deleted$/.exec(path);
    if (deleted && method === "GET") {
      const room = manager.get(deleted[1]!);
      if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");
      ticketFor(req, room.meta.id);
      void room.doc; // load it, so the list is current
      return sendJson(res, 200, { items: room.meta.recentlyDeleted ?? [] });
    }

    const downloaded = /^\/api\/rooms\/([A-Za-z0-9]+)\/downloaded$/.exec(path);
    if (downloaded && method === "POST") {
      const room = manager.get(downloaded[1]!);
      if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");
      ticketFor(req, room.meta.id);
      manager.markDownloaded(room);
      return sendJson(res, 200, { ok: true });
    }

    const chatDel = /^\/api\/rooms\/([A-Za-z0-9]+)\/chat\/([0-9a-f-]{36})$/.exec(path);
    if (chatDel && method === "DELETE") {
      const room = manager.get(chatDel[1]!);
      if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");
      const key = req.headers["x-owner-key"];
      const owner = manager.isOwner(room, Array.isArray(key) ? key[0] : key);
      const admin = req.headers["x-gullymop"] === "1" && adminOrNull(req) !== null;
      if (!owner && !admin) throw new RoomError(403, "Only the room owner or an admin can delete messages.");
      if (!room.removeChat(chatDel[2]!)) throw new RoomError(404, "No such message.");
      manager.touch(room);
      broadcastChatRemoval(room, chatDel[2]!);
      return sendJson(res, 200, { deleted: true });
    }

    const m = /^\/api\/rooms\/([A-Za-z0-9]+)(?:\/(join|public))?$/.exec(path);
    if (m) {
      const room = manager.get(m[1]!);
      if (!room) throw new RoomError(404, "That room does not exist (it may have expired).");

      if (method === "GET" && !m[2]) return sendJson(res, 200, { room: manager.summary(room) });

      if (method === "POST" && m[2] === "join") {
        if (!joinLimiter.take(`${clientIp(req)}:${room.meta.id}`)) {
          throw new RoomError(429, "Too many attempts. Wait a minute and try again.");
        }
        const body = await readJson(req, 16 * 1024);
        const clientId = body["clientId"];
        if (typeof clientId !== "string" || !CLIENT_ID.test(clientId)) throw new RoomError(400, "Invalid client id.");
        if (!room.checkPassword(typeof body["password"] === "string" ? body["password"] : undefined)) {
          throw new RoomError(401, "Wrong password.");
        }
        const role: Role = body["spectate"] === true || room.meta.full || !room.hasFreeSeat(clientId) ? "spectator" : "editor";
        const name = cleanName(body["name"], "Guest", 32);
        if (blocked(name)) throw new RoomError(400, "That name is not allowed here. Pick another.");
        counters.joins++;
        activity.join(clientIp(req), { roomId: room.meta.id, roomName: room.meta.name, who: name, detail: role });
        const n = onlineNow();
        activity.online(n.editors + n.spectators + 1);
        const ticket = signTicket(
          { roomId: room.meta.id, clientId, name, role, exp: Date.now() + TICKET_TTL_MS },
          config.secret,
        );
        return sendJson(res, 200, { ticket, role, room: manager.summary(room) });
      }

      if (method === "PUT" && m[2] === "public") {
        const key = req.headers["x-owner-key"];
        const owner = manager.isOwner(room, Array.isArray(key) ? key[0] : key);
        const admin = req.headers["x-gullymop"] === "1" && adminOrNull(req) !== null;
        if (!owner && !admin) throw new RoomError(403, "Only the room owner can change whether the map is public.");
        const body = await readJson(req, 4096);
        if (typeof body["enabled"] !== "boolean") throw new RoomError(400, "Say whether the map should be public.");
        if (!body["enabled"]) {
          manager.setPublic(room, null);
        } else {
          const license = licenseById(body["license"]);
          if (!license) throw new RoomError(400, "Choose a license for the public map.");
          const tags = cleanTags(body["tags"]).filter((t) => !blocked(t));
          manager.setPublic(room, { license: license.id, author: cleanName(body["author"], "", 40), tags });
        }
        return sendJson(res, 200, { room: manager.summary(room) });
      }

      if (method === "DELETE" && !m[2]) {
        const key = req.headers["x-owner-key"];
        if (!manager.isOwner(room, Array.isArray(key) ? key[0] : key)) throw new RoomError(403, "Only the room owner can delete it.");
        manager.delete(room.meta.id);
        return sendJson(res, 200, { deleted: true });
      }
    }

    throw new RoomError(404, "Not found.");
  }

  const http = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path.startsWith("/api/") || path === "/metrics") {
      handleApi(req, res, path).catch((e: unknown) => {
        if (e instanceof RoomError) return sendJson(res, e.status, { error: e.message });
        console.error(e);
        sendJson(res, 500, { error: "Internal error." });
      });
      return;
    }
    // A page load (not a script, style or image): count a visit.
    if ((req.method ?? "GET") === "GET" && (path === "/" || path === "/index.html" || path === "/admin" || path === "/admin.html") && config.clientDist) activity.pageView(clientIp(req));
    if (!serveStatic(config, req, res)) sendJson(res, 404, { error: "Not found." });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

  http.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const m = /^\/ws\/([A-Za-z0-9]+)$/.exec(url.pathname);
    const ticket = m ? verifyTicket(url.searchParams.get("ticket") ?? "", config.secret) : null;
    const room = m ? manager.get(m[1]!) : undefined;
    if (!m || !ticket || !room || ticket.roomId !== room.meta.id) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (ticket.role === "editor" && !room.hasFreeSeat(ticket.clientId)) {
        ws.close(4001, "room full");
        return;
      }
      attachConnection(
        room,
        ws,
        { clientId: ticket.clientId, name: ticket.name, role: ticket.role, awarenessIds: new Set(), ip: clientIp(req) },
        () => manager.touch(room),
      );
    });
  });

  await new Promise<void>((resolve) => http.listen(config.port, config.host, resolve));
  const port = (http.address() as AddressInfo).port;

  return {
    port,
    config,
    manager,
    async close() {
      clearInterval(activityTimer);
      activity.save();
      manager.shutdown();
      for (const client of wss.clients) client.terminate();
      wss.close();
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    },
  };
}
