/** Thin wrappers over the room server's REST API. */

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
  expiresAt: number | null;
  pinned: boolean;
  publicMap: { license: string; author: string; featured?: boolean; tags?: string[] } | null;
  /** The map reached the size limit: nobody can edit. */
  full?: boolean;
  /** Someone changed the map since anyone last downloaded it. */
  undownloaded?: boolean;
}

export interface JoinResult {
  ticket: string;
  role: "editor" | "spectator";
  room: RoomSummary;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, typeof data["error"] === "string" ? data["error"] : `HTTP ${res.status}`);
  return data as T;
}

export const listRooms = (): Promise<{ rooms: RoomSummary[] }> => call("GET", "/api/rooms");

export const getRoom = (roomId: string): Promise<{ room: RoomSummary }> => call("GET", `/api/rooms/${roomId}`);

export interface License {
  id: string;
  label: string;
  url: string;
  download: boolean;
}

export const getServerConfig = (): Promise<{
  idleDays: number;
  maxEditorsLimit: number;
  allowUnlisted: boolean;
  licenses: License[];
}> => call("GET", "/api/config");

export const createRoom = (input: {
  name: string;
  password?: string;
  maxEditors?: number;
  listed?: boolean;
  mapText?: string;
  autoNumber?: boolean;
}): Promise<{ room: RoomSummary; ownerKey: string }> => call("POST", "/api/rooms", input);

export const joinRoom = (
  roomId: string,
  input: { clientId: string; name: string; password?: string; spectate?: boolean },
): Promise<JoinResult> => call("POST", `/api/rooms/${roomId}/join`, input);

export const deleteChatMessage = (roomId: string, id: string, ownerKey: string | undefined): Promise<{ deleted: boolean }> =>
  call("DELETE", `/api/rooms/${roomId}/chat/${id}`, undefined, { ...(ownerKey ? { "X-Owner-Key": ownerKey } : {}), ...ADMIN });

export const deleteRoom = (roomId: string, ownerKey: string): Promise<{ deleted: boolean }> =>
  call("DELETE", `/api/rooms/${roomId}`, undefined, { "x-owner-key": ownerKey });

export interface UploadedTexture {
  name: string;
  hash: string;
  ext: string;
  bytes: number;
}

export async function uploadTexture(
  roomId: string,
  ticket: string,
  name: string,
  file: Blob,
  ext: string,
): Promise<UploadedTexture> {
  const res = await fetch(`/api/rooms/${roomId}/textures?name=${encodeURIComponent(name)}${ext === "tga" ? "&ext=tga" : ""}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ticket}` },
    body: file,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(res.status, typeof data["error"] === "string" ? data["error"] : `HTTP ${res.status}`);
  return data as unknown as UploadedTexture;
}

export async function fetchTexture(roomId: string, ticket: string, hash: string): Promise<Blob> {
  const res = await fetch(`/api/rooms/${roomId}/textures/${hash}`, { headers: { Authorization: `Bearer ${ticket}` } });
  if (!res.ok) throw new ApiError(res.status, `Could not load texture (${res.status})`);
  return res.blob();
}

export interface CheckpointSummary {
  id: string;
  at: number;
  label: string;
  auto: boolean;
  by: string;
  bytes: number;
}

export async function authed<T>(method: string, path: string, ticket: string, body?: unknown): Promise<T> {
  return call<T>(method, path, body, { Authorization: `Bearer ${ticket}` });
}

// ---- admin (cookie based; the browser sends the cookie itself) ----------------

const ADMIN = { "X-Gullymop": "1" };

export const reportRoom = (roomId: string, reason: string, text: string): Promise<{ ok: boolean }> =>
  call("POST", `/api/rooms/${roomId}/report`, { reason, text });

export interface Report {
  id: string;
  roomId: string;
  roomName: string;
  reason: string;
  text: string;
  at: number;
  from: string;
}
export const adminReports = (): Promise<{ reports: Report[] }> => call("GET", "/api/admin/reports", undefined, ADMIN);
export const adminDismissReport = (id: string): Promise<{ deleted: boolean }> => call("DELETE", `/api/admin/reports/${id}`, undefined, ADMIN);

export interface DayTotals {
  day: string;
  visitors: number;
  pageViews: number;
  people: number;
  joins: number;
  roomsCreated: number;
  edits: number;
  chatMessages: number;
  uploads: number;
  publicViews: number;
  downloads: number;
  peakOnline: number;
}
export interface ActivityEvent {
  at: number;
  kind: "room-created" | "join" | "public-view" | "download" | "upload" | "report" | "room-deleted";
  roomId?: string;
  roomName?: string;
  who?: string;
  detail?: string;
}
export interface Activity {
  days: DayTotals[];
  events: ActivityEvent[];
  now: { editors: number; spectators: number; rooms: number; loadedRooms: number; inUse: Array<{ id: string; name: string; editors: number; spectators: number }> };
  startedAt: number;
}
export const adminActivity = (): Promise<Activity> => call("GET", "/api/admin/activity", undefined, ADMIN);
export const adminMe = (): Promise<{ username: string }> => call("GET", "/api/admin/me", undefined, ADMIN);
export const adminLogin = (username: string, password: string): Promise<{ username: string }> =>
  call("POST", "/api/admin/login", { username, password }, ADMIN);
export const adminLogout = (): Promise<{ ok: boolean }> => call("POST", "/api/admin/logout", {}, ADMIN);
export const adminRooms = (): Promise<{ rooms: RoomSummary[] }> => call("GET", "/api/admin/rooms", undefined, ADMIN);
export const adminPin = (roomId: string, pinned: boolean): Promise<{ room: RoomSummary }> =>
  call("POST", `/api/admin/rooms/${roomId}/pin`, { pinned }, ADMIN);
export const adminFeature = (roomId: string, featured: boolean): Promise<{ map: PublicMapSummary }> =>
  call("POST", `/api/admin/rooms/${roomId}/feature`, { featured }, ADMIN);
export const adminDeleteRoom = (roomId: string): Promise<{ deleted: boolean }> =>
  call("DELETE", `/api/admin/rooms/${roomId}`, undefined, ADMIN);

// ---- public maps ------------------------------------------------------------------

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
  /** Hash of the map's picture, if it has one. */
  thumb: string | null;
  /** Chosen by an admin: listed first. */
  featured?: boolean;
  tags?: string[];
}

export const setPublicThumbnail = (roomId: string, ownerKey: string | undefined, picture: Blob): Promise<{ room: RoomSummary }> =>
  fetch(`/api/rooms/${roomId}/thumbnail`, {
    method: "PUT",
    headers: { ...(ownerKey ? { "X-Owner-Key": ownerKey } : {}), ...ADMIN },
    body: picture,
  }).then(async (r) => {
    const j = (await r.json()) as { room: RoomSummary; error?: string };
    if (!r.ok) throw new ApiError(r.status, j.error ?? "Could not save the picture.");
    return j;
  });

export const listPublicMaps = (): Promise<{ maps: PublicMapSummary[] }> => call("GET", "/api/public");

export const getPublicMap = (
  id: string,
): Promise<{ map: PublicMapSummary; doc: import("@gullymop/mapcore").MapDoc; textures: Record<string, { hash: string; ext: string }> }> =>
  call("GET", `/api/public/${id}`);

export async function fetchPublicTexture(id: string, hash: string): Promise<Blob> {
  const res = await fetch(`/api/public/${id}/textures/${hash}`);
  if (!res.ok) throw new ApiError(res.status, `Could not load texture (${res.status})`);
  return res.blob();
}

/** Lists or unlists a room's map. Needs the owner key, or a signed-in admin. */
export const setPublicMap = (
  roomId: string,
  ownerKey: string | undefined,
  body: { enabled: boolean; license?: string; author?: string; tags?: string[] },
): Promise<{ room: RoomSummary }> =>
  call("PUT", `/api/rooms/${roomId}/public`, body, { ...(ownerKey ? { "X-Owner-Key": ownerKey } : {}), ...ADMIN });
