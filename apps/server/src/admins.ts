import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { hashPassword, verifyPassword } from "./security";

/**
 * Admin accounts live in `<dataDir>/admins.json`, created and changed only with
 * the command line tool (`pnpm --filter @gullymop/server admin ...`). The file is
 * read on every use, so changes apply without restarting the server and removing
 * an admin ends their session at once.
 */

export interface AdminRecord {
  username: string;
  salt: string;
  hash: string;
  createdAt: number;
}

export const USERNAME = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
export const MIN_PASSWORD_LENGTH = 10;

// Used to spend the same time on unknown usernames as on known ones.
const DUMMY = hashPassword("gullymop-dummy-password");

export class AdminStore {
  private file: string;
  constructor(dataDir: string) {
    this.file = join(dataDir, "admins.json");
  }

  list(): AdminRecord[] {
    if (!existsSync(this.file)) return [];
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as unknown;
      return Array.isArray(data) ? (data as AdminRecord[]) : [];
    } catch {
      return [];
    }
  }

  has(username: string): boolean {
    const name = username.toLowerCase();
    return this.list().some((a) => a.username === name);
  }

  private save(records: AdminRecord[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(records, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  /** Adds an admin, or changes the password of an existing one. */
  set(username: string, password: string): "added" | "updated" {
    const name = username.toLowerCase();
    if (!USERNAME.test(name)) {
      throw new Error("Usernames are 3-32 characters: letters, digits, dot, dash, underscore.");
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Passwords must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    const records = this.list();
    const { salt, hash } = hashPassword(password);
    const existing = records.find((a) => a.username === name);
    if (existing) {
      existing.salt = salt;
      existing.hash = hash;
    } else {
      records.push({ username: name, salt, hash, createdAt: Date.now() });
    }
    this.save(records);
    return existing ? "updated" : "added";
  }

  remove(username: string): boolean {
    const name = username.toLowerCase();
    const records = this.list();
    const next = records.filter((a) => a.username !== name);
    if (next.length === records.length) return false;
    this.save(next);
    return true;
  }

  /** Returns the canonical username if the credentials are right. */
  verify(username: string, password: string): string | null {
    const name = username.toLowerCase();
    const record = this.list().find((a) => a.username === name);
    if (!record) {
      verifyPassword(password, DUMMY.salt, DUMMY.hash);
      return null;
    }
    return verifyPassword(password, record.salt, record.hash) ? record.username : null;
  }
}
