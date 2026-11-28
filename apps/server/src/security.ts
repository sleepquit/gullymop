import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export function hashPassword(password: string): { salt: string; hash: string } {
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: scryptSync(password, salt, 32).toString("hex") };
}

export function verifyPassword(password: string, salt: string, hash: string): boolean {
  const expected = Buffer.from(hash, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function hashToken(token: string): string {
  return createHmac("sha256", "gullymop-owner-key").update(token).digest("hex");
}

export function newToken(): string {
  return randomBytes(24).toString("base64url");
}

export type Role = "editor" | "spectator";

export interface Ticket {
  roomId: string;
  clientId: string;
  name: string;
  role: Role;
  /** Unix ms. */
  exp: number;
}

const b64 = (s: string): string => Buffer.from(s).toString("base64url");

export function signTicket(ticket: Ticket, secret: string): string {
  const body = b64(JSON.stringify(ticket));
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyTicket(token: string, secret: string, now = Date.now()): Ticket | null {
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Ticket;
    if (typeof t.exp !== "number" || t.exp < now) return null;
    return t;
  } catch {
    return null;
  }
}

/** Fixed-window counter per key. Good enough to blunt abuse of a small server. */
export class RateLimiter {
  private hits = new Map<string, { count: number; reset: number }>();
  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  /** Returns true if the action is allowed (and counts it). */
  take(key: string, now = Date.now()): boolean {
    const entry = this.hits.get(key);
    if (!entry || entry.reset <= now) {
      this.hits.set(key, { count: 1, reset: now + this.windowMs });
      if (this.hits.size > 10_000) this.prune(now);
      return true;
    }
    entry.count++;
    return entry.count <= this.limit;
  }

  private prune(now: number): void {
    for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
  }
}

export interface AdminToken {
  kind: "admin";
  username: string;
  exp: number;
}

// A separate key from join tickets, so one kind of token can never pass for the other.
const adminKey = (secret: string): string => `${secret}:admin-session`;

export function signAdminToken(token: AdminToken, secret: string): string {
  const body = b64(JSON.stringify(token));
  const sig = createHmac("sha256", adminKey(secret)).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyAdminToken(raw: string, secret: string, now = Date.now()): AdminToken | null {
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", adminKey(secret)).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as AdminToken;
    return t.kind === "admin" && typeof t.username === "string" && typeof t.exp === "number" && t.exp >= now ? t : null;
  } catch {
    return null;
  }
}
