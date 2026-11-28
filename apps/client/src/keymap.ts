/**
 * Keyboard chords written the way TrenchBroom's preferences write them
 * ("Ctrl+Shift+Z", "PgUp", "Alt+0"). "Ctrl" also matches the Command key, so
 * the same table works on macOS.
 */

export interface Chord {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}

const NAMES: Record<string, string> = {
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  pageup: "pgup",
  pagedown: "pgdown",
  " ": "space",
  spacebar: "space",
  escape: "esc",
  enter: "return",
  del: "delete",
  "=": "+",
  add: "+",
  subtract: "-",
  _: "-",
};

/** Keys that are typed with Shift on common layouts, so Shift is not part of their identity. */
const SHIFT_FREE = new Set(["+", "?"]);

export function parseChord(text: string): Chord {
  // "+" alone, or "Ctrl++", means the plus key itself.
  const parts = text === "+" ? ["+"] : text.endsWith("++") ? [...text.slice(0, -2).split("+").filter(Boolean), "+"] : text.split("+");
  const chord: Chord = { key: "", ctrl: false, shift: false, alt: false };
  for (const raw of parts) {
    const p = raw.trim().toLowerCase();
    if (p === "ctrl" || p === "cmd" || p === "meta") chord.ctrl = true;
    else if (p === "shift") chord.shift = true;
    else if (p === "alt" || p === "option") chord.alt = true;
    else chord.key = NAMES[p] ?? p;
  }
  return chord;
}

interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** The normalized key of an event. Digits come from the physical key, so Shift+1 is still "1". */
export function eventKey(e: KeyLike): string {
  if (e.code && /^Digit[0-9]$/.test(e.code)) return e.code.slice(5);
  if (e.code && /^Numpad[0-9]$/.test(e.code)) return e.code.slice(6);
  if (e.code === "NumpadAdd") return "+";
  if (e.code === "NumpadSubtract") return "-";
  if (e.code && /^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  const k = e.key.toLowerCase();
  return NAMES[k] ?? k;
}

export function matches(chord: Chord, e: KeyLike): boolean {
  if (eventKey(e) !== chord.key) return false;
  if ((e.ctrlKey || e.metaKey) !== chord.ctrl) return false;
  if (e.altKey !== chord.alt) return false;
  if (!SHIFT_FREE.has(chord.key) && e.shiftKey !== chord.shift) return false;
  return true;
}

const DISPLAY: Record<string, string> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  pgup: "PgUp",
  pgdown: "PgDn",
  space: "Space",
  esc: "Esc",
  return: "Enter",
  delete: "Del",
  backspace: "Backspace",
};

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Text for menus and tooltips. */
export function formatChord(text: string): string {
  const c = parseChord(text);
  const parts: string[] = [];
  if (c.ctrl) parts.push(isMac ? "⌘" : "Ctrl");
  if (c.alt) parts.push(isMac ? "⌥" : "Alt");
  if (c.shift) parts.push(isMac ? "⇧" : "Shift");
  parts.push(DISPLAY[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key[0]!.toUpperCase() + c.key.slice(1)));
  return parts.join(isMac ? "" : "+");
}
