import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface ServerConfig {
  port: number;
  host: string;
  dataDir: string;
  /** Signs join tickets. */
  secret: string;
  /** Empty rooms are deleted after this many days without activity. */
  idleDays: number;
  /** Upper bound a room creator may pick for editors. */
  maxEditorsLimit: number;
  maxRooms: number;
  maxMapBytes: number;
  /** Built client to serve, if present. */
  clientDist: string | undefined;
  /** Trust X-Forwarded-For (only behind your own reverse proxy). */
  trustProxy: boolean;
  /** Rooms created per IP per hour. */
  createsPerHour: number;
  /** Show the "listed" choice when creating a room (off in production: all rooms are listed). */
  allowUnlisted: boolean;
  /** Largest single texture upload. */
  maxTextureBytes: number;
  /** Largest texture width or height in pixels. */
  maxTextureSize: number;
  /** Most textures one room may hold. */
  maxRoomTextures: number;
  /** Most total texture bytes one room may hold. */
  maxRoomTextureBytes: number;
}

const here = dirname(fileURLToPath(import.meta.url));

function loadSecret(dataDir: string, fromEnv: string | undefined): string {
  if (fromEnv) return fromEnv;
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, "secret.key");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  const secret = randomBytes(32).toString("hex");
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  overrides: Partial<ServerConfig> = {},
): ServerConfig {
  const dataDir = resolve(overrides.dataDir ?? env["GULLYMOP_DATA_DIR"] ?? "data");
  const defaultDist = resolve(here, "..", "..", "client", "dist");
  const config: ServerConfig = {
    port: Number(env["PORT"] ?? 8787),
    host: env["HOST"] ?? "0.0.0.0",
    dataDir,
    secret: loadSecret(dataDir, env["GULLYMOP_SECRET"]),
    idleDays: Number(env["GULLYMOP_IDLE_DAYS"] ?? 7),
    maxEditorsLimit: Number(env["GULLYMOP_MAX_EDITORS"] ?? 8),
    maxRooms: Number(env["GULLYMOP_MAX_ROOMS"] ?? 100),
    maxMapBytes: Number(env["GULLYMOP_MAX_MAP_BYTES"] ?? 8 * 1024 * 1024),
    clientDist: env["GULLYMOP_CLIENT_DIST"] ?? (existsSync(defaultDist) ? defaultDist : undefined),
    trustProxy: env["GULLYMOP_TRUST_PROXY"] === "1",
    createsPerHour: Number(env["GULLYMOP_CREATES_PER_HOUR"] ?? 20),
    allowUnlisted: env["GULLYMOP_ALLOW_UNLISTED"] === "1",
    maxTextureBytes: Number(env["GULLYMOP_MAX_TEXTURE_BYTES"] ?? 4 * 1024 * 1024),
    maxTextureSize: Number(env["GULLYMOP_MAX_TEXTURE_SIZE"] ?? 4096),
    maxRoomTextures: Number(env["GULLYMOP_MAX_ROOM_TEXTURES"] ?? 500),
    maxRoomTextureBytes: Number(env["GULLYMOP_MAX_ROOM_TEXTURE_BYTES"] ?? 64 * 1024 * 1024),
    ...overrides,
  };
  return config;
}
