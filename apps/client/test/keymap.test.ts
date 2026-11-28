import { describe, expect, it } from "vitest";
import { eventKey, formatChord, matches, parseChord } from "../src/keymap";

const ev = (key: string, mods: Partial<{ ctrl: boolean; shift: boolean; alt: boolean; meta: boolean }> = {}, code?: string) => ({
  key,
  ...(code ? { code } : {}),
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
  metaKey: !!mods.meta,
});

describe("keymap", () => {
  it("parses TrenchBroom-style chords", () => {
    expect(parseChord("Ctrl+Shift+Z")).toEqual({ key: "z", ctrl: true, shift: true, alt: false });
    expect(parseChord("PgUp")).toEqual({ key: "pgup", ctrl: false, shift: false, alt: false });
    expect(parseChord("+")).toEqual({ key: "+", ctrl: false, shift: false, alt: false });
    expect(parseChord("Ctrl++").key).toBe("+");
  });

  it("matches events, with Ctrl also meaning Command", () => {
    expect(matches(parseChord("Ctrl+D"), ev("d", { ctrl: true }, "KeyD"))).toBe(true);
    expect(matches(parseChord("Ctrl+D"), ev("d", { meta: true }, "KeyD"))).toBe(true);
    expect(matches(parseChord("Ctrl+D"), ev("d", {}, "KeyD"))).toBe(false);
    expect(matches(parseChord("Ctrl+Shift+Z"), ev("Z", { ctrl: true, shift: true }, "KeyZ"))).toBe(true);
    expect(matches(parseChord("Ctrl+Z"), ev("Z", { ctrl: true, shift: true }, "KeyZ"))).toBe(false);
  });

  it("reads digits and plus the way they are typed", () => {
    expect(eventKey(ev("!", { shift: true }, "Digit1"))).toBe("1");
    expect(matches(parseChord("+"), ev("+", { shift: true }, "Equal"))).toBe(true);
    expect(matches(parseChord("+"), ev("=", {}, "Equal"))).toBe(true);
    expect(matches(parseChord("Space"), ev(" ", {}, "Space"))).toBe(true);
    expect(matches(parseChord("Up"), ev("ArrowUp", {}, "ArrowUp"))).toBe(true);
    expect(matches(parseChord("Alt+0"), ev("º", { alt: true }, "Digit0"))).toBe(true);
  });

  it("formats chords for menus", () => {
    expect(formatChord("Ctrl+Shift+Z")).toMatch(/Z$/);
    expect(formatChord("Up")).toBe("↑");
    expect(formatChord("+")).toBe("+");
  });
});
