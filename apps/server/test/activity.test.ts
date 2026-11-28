import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ActivityLog } from "../src/activity";

describe("activity log", () => {
  it("counts different visitors per day and starts over the next day", () => {
    let now = Date.parse("2026-11-01T10:00:00Z");
    const log = new ActivityLog(mkdtempSync(join(tmpdir(), "act-")), "s", () => now);
    log.pageView("1.1.1.1");
    log.pageView("1.1.1.1");
    log.pageView("2.2.2.2");
    now += 86_400_000;
    log.pageView("1.1.1.1");
    const { days } = log.summary(3);
    expect(days.map((d) => [d.day, d.visitors, d.pageViews])).toEqual([
      ["2026-11-02", 1, 1],
      ["2026-11-01", 2, 3],
      ["2026-10-31", 0, 0],
    ]);
  });

  it("keeps the newest events only", () => {
    const log = new ActivityLog(mkdtempSync(join(tmpdir(), "act-")), "s");
    for (let i = 0; i < 400; i++) log.event("public-view", { roomName: `m${i}` });
    const { events } = log.summary();
    expect(events).toHaveLength(300);
    expect(events[0]!.roomName).toBe("m399");
  });
});
