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

export const getServerConfig = (): Promise<{ idleDays: number; maxEditorsLimit: number; allowUnlisted: boolean }> =>
  call("GET", "/api/config");

export const createRoom = (input: {
  name: string;
  password?: string;
  maxEditors?: number;
  listed?: boolean;
  mapText?: string;
}): Promise<{ room: RoomSummary; ownerKey: string }> => call("POST", "/api/rooms", input);

export const joinRoom = (
  roomId: string,
  input: { clientId: string; name: string; password?: string; spectate?: boolean },
): Promise<JoinResult> => call("POST", `/api/rooms/${roomId}/join`, input);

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

export const adminMe = (): Promise<{ username: string }> => call("GET", "/api/admin/me", undefined, ADMIN);
export const adminLogin = (username: string, password: string): Promise<{ username: string }> =>
  call("POST", "/api/admin/login", { username, password }, ADMIN);
export const adminLogout = (): Promise<{ ok: boolean }> => call("POST", "/api/admin/logout", {}, ADMIN);
export const adminRooms = (): Promise<{ rooms: RoomSummary[] }> => call("GET", "/api/admin/rooms", undefined, ADMIN);
export const adminPin = (roomId: string, pinned: boolean): Promise<{ room: RoomSummary }> =>
  call("POST", `/api/admin/rooms/${roomId}/pin`, { pinned }, ADMIN);
export const adminDeleteRoom = (roomId: string): Promise<{ deleted: boolean }> =>
  call("DELETE", `/api/admin/rooms/${roomId}`, undefined, ADMIN);
