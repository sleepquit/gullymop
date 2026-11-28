import { describe, expect, it } from "vitest";
import { MAX_AUTO_CHECKPOINTS, thinAutomatic } from "../src/rooms";

const H = 3_600_000;
describe("checkpoint thinning", () => {
  it("keeps recent ones, then one an hour, then one a day", () => {
    const now = 100 * 24 * H;
    // One every 10 minutes for the last 5 days.
    const autos = Array.from({ length: 6 * 24 * 5 }, (_, i) => ({ id: `c${i}`, at: now - i * 10 * 60_000 }));
    const dropped = new Set(thinAutomatic(autos, now));
    const kept = autos.filter((c) => !dropped.has(c.id));
    const recent = kept.filter((c) => now - c.at < 2 * H);
    expect(recent).toHaveLength(12); // every one of the last two hours
    const hourly = kept.filter((c) => now - c.at >= 2 * H && now - c.at < 48 * H);
    expect(hourly.length).toBeGreaterThanOrEqual(45);
    expect(hourly.length).toBeLessThanOrEqual(47);
    expect(kept.length).toBeLessThanOrEqual(MAX_AUTO_CHECKPOINTS);
    // The newest is always kept.
    expect(dropped.has("c0")).toBe(false);
  });
});
