// Reports about rooms (content, spam, ...) for admins to review. Kept in
// <data dir>/reports.json; the reporter's address is stored only as a
// keyed hash, enough to spot one person filing many reports.
import { createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const REPORT_REASONS = ["content", "spam", "harassment", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export interface Report {
  id: string;
  roomId: string;
  /** The room's name when it was reported (the room may be gone later). */
  roomName: string;
  reason: ReportReason;
  text: string;
  at: number;
  /** Keyed hash of the reporter's address. */
  from: string;
}

const MAX_REPORTS = 500;

export class ReportStore {
  private file: string;
  private reports: Report[] = [];

  constructor(
    dataDir: string,
    private secret: string,
  ) {
    this.file = join(dataDir, "reports.json");
    if (existsSync(this.file)) {
      try {
        this.reports = JSON.parse(readFileSync(this.file, "utf8")) as Report[];
      } catch {
        this.reports = [];
      }
    }
  }

  add(input: { roomId: string; roomName: string; reason: ReportReason; text: string; ip: string }): Report {
    const report: Report = {
      id: randomBytes(6).toString("hex"),
      roomId: input.roomId,
      roomName: input.roomName,
      reason: input.reason,
      text: input.text,
      at: Date.now(),
      from: createHmac("sha256", this.secret).update(input.ip).digest("hex").slice(0, 12),
    };
    this.reports.push(report);
    if (this.reports.length > MAX_REPORTS) this.reports.splice(0, this.reports.length - MAX_REPORTS);
    this.save();
    return report;
  }

  list(): Report[] {
    return [...this.reports].reverse();
  }

  remove(id: string): boolean {
    const before = this.reports.length;
    this.reports = this.reports.filter((r) => r.id !== id);
    if (this.reports.length === before) return false;
    this.save();
    return true;
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.reports, null, 1), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
