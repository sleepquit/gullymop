// Activity for the admin page: per-day totals (kept DAYS_KEPT days) and the
// last few hundred notable events, saved in <data dir>/activity.json so they
// survive restarts. Visitors are counted per day by a keyed hash of their
// address (the address itself is never stored), and the set of today's hashes
// is dropped when the day ends.
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DAYS_KEPT = 90;
export const EVENTS_KEPT = 300;

export interface DayTotals {
  /** UTC date, YYYY-MM-DD. */
  day: string;
  /** Different addresses that loaded the app. */
  visitors: number;
  /** Times the app was loaded. */
  pageViews: number;
  /** Different addresses that joined a room. */
  people: number;
  joins: number;
  roomsCreated: number;
  edits: number;
  chatMessages: number;
  uploads: number;
  publicViews: number;
  downloads: number;
  /** Most people in rooms at once that day. */
  peakOnline: number;
}

export type ActivityKind = "room-created" | "join" | "public-view" | "download" | "upload" | "report" | "room-deleted";

export interface ActivityEvent {
  at: number;
  kind: ActivityKind;
  roomId?: string;
  roomName?: string;
  /** Display name, for joins and uploads. */
  who?: string;
  /** Extra detail: "editor"/"spectator", a texture name, ... */
  detail?: string;
}

type Counter = Exclude<keyof DayTotals, "day" | "visitors" | "people" | "peakOnline">;

interface Saved {
  days: DayTotals[];
  events: ActivityEvent[];
  today?: { day: string; visitors: string[]; people: string[] };
}

const emptyDay = (day: string): DayTotals => ({
  day,
  visitors: 0,
  pageViews: 0,
  people: 0,
  joins: 0,
  roomsCreated: 0,
  edits: 0,
  chatMessages: 0,
  uploads: 0,
  publicViews: 0,
  downloads: 0,
  peakOnline: 0,
});

export class ActivityLog {
  private file: string;
  private days: DayTotals[] = [];
  private events: ActivityEvent[] = [];
  private visitors = new Set<string>();
  private people = new Set<string>();
  private today = "";
  private timer: NodeJS.Timeout | undefined;

  constructor(
    dataDir: string,
    private secret: string,
    private now: () => number = Date.now,
  ) {
    this.file = join(dataDir, "activity.json");
    if (existsSync(this.file)) {
      try {
        const saved = JSON.parse(readFileSync(this.file, "utf8")) as Saved;
        this.days = Array.isArray(saved.days) ? saved.days.map((d) => ({ ...emptyDay(d.day), ...d })) : [];
        this.events = Array.isArray(saved.events) ? saved.events : [];
        if (saved.today) {
          this.today = saved.today.day;
          this.visitors = new Set(saved.today.visitors);
          this.people = new Set(saved.today.people);
        }
      } catch {
        // start fresh
      }
    }
  }

  private dayOf(at: number): string {
    return new Date(at).toISOString().slice(0, 10);
  }

  /** Today's totals, starting a new day (and forgetting yesterday's visitors) when the date changes. */
  private current(): DayTotals {
    const day = this.dayOf(this.now());
    if (day !== this.today) {
      this.today = day;
      this.visitors.clear();
      this.people.clear();
    }
    let d = this.days.at(-1);
    if (!d || d.day !== day) {
      d = emptyDay(day);
      this.days.push(d);
      if (this.days.length > DAYS_KEPT) this.days.splice(0, this.days.length - DAYS_KEPT);
    }
    return d;
  }

  private hash(ip: string): string {
    return createHmac("sha256", this.secret).update(`${this.today}:${ip}`).digest("hex").slice(0, 16);
  }

  count(what: Counter, by = 1): void {
    this.current()[what] += by;
    this.scheduleSave();
  }

  /** Someone loaded the app. */
  pageView(ip: string): void {
    const d = this.current();
    d.pageViews++;
    const h = this.hash(ip);
    if (!this.visitors.has(h)) {
      this.visitors.add(h);
      d.visitors = this.visitors.size;
    }
    this.scheduleSave();
  }

  /** Someone joined a room. */
  join(ip: string, e: Omit<ActivityEvent, "at" | "kind">): void {
    const d = this.current();
    d.joins++;
    const h = this.hash(ip);
    if (!this.people.has(h)) {
      this.people.add(h);
      d.people = this.people.size;
    }
    this.event("join", e);
  }

  online(n: number): void {
    const d = this.current();
    if (n > d.peakOnline) {
      d.peakOnline = n;
      this.scheduleSave();
    }
  }

  event(kind: ActivityKind, e: Omit<ActivityEvent, "at" | "kind"> = {}): void {
    this.current();
    this.events.push({ at: this.now(), kind, ...e });
    if (this.events.length > EVENTS_KEPT) this.events.splice(0, this.events.length - EVENTS_KEPT);
    this.scheduleSave();
  }

  /** Newest day first; days without activity are filled in with zeros. */
  summary(days = 30): { days: DayTotals[]; events: ActivityEvent[] } {
    this.current();
    const byDay = new Map(this.days.map((d) => [d.day, d]));
    const out: DayTotals[] = [];
    const today = Date.parse(`${this.today}T00:00:00Z`);
    for (let i = 0; i < Math.min(days, DAYS_KEPT); i++) {
      const day = this.dayOf(today - i * 86_400_000);
      out.push(byDay.get(day) ?? emptyDay(day));
    }
    return { days: out, events: [...this.events].reverse() };
  }

  private scheduleSave(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.save();
    }, 5000);
    this.timer.unref();
  }

  save(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    const saved: Saved = { days: this.days, events: this.events, today: { day: this.today, visitors: [...this.visitors], people: [...this.people] } };
    const tmp = `${this.file}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (e) {
      console.error("Could not save activity:", e);
    }
  }
}
