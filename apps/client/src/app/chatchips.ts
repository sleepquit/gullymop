// "Share view" and "Share selection" in chat: the message carries a small
// token that every client shows as a button (older clients see the text).
import * as S from "./store";
import { sendChat, setSelection, viewer } from "./controller";

const MAX_SHARED = 12;
const TOKEN = /\[\[(view|select) ([^\]]*)\]\]/g;

export type ChatPart = { text: string } | { view: { pos: [number, number, number]; yaw: number; pitch: number } } | { select: string[] };

export function parseChatText(text: string): ChatPart[] {
  const parts: ChatPart[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index! > last) parts.push({ text: text.slice(last, m.index) });
    last = m.index! + m[0].length;
    if (m[1] === "view") {
      const n = m[2]!.trim().split(/\s+/).map(Number);
      if (n.length === 5 && n.every(Number.isFinite)) {
        parts.push({ view: { pos: [n[0]!, n[1]!, n[2]!], yaw: n[3]!, pitch: n[4]! } });
        continue;
      }
    } else {
      const ids = m[2]!.split(",").map((s) => s.trim()).filter((s) => /^[A-Za-z0-9-]{1,64}$/.test(s));
      if (ids.length) {
        parts.push({ select: ids.slice(0, MAX_SHARED) });
        continue;
      }
    }
    parts.push({ text: m[0] });
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

export function shareView(): void {
  const v = viewer.getView();
  const r = (x: number) => Math.round(x);
  const a = (x: number) => Math.round(x * 1000) / 1000;
  sendChat(`[[view ${r(v.pos[0])} ${r(v.pos[1])} ${r(v.pos[2])} ${a(v.yaw)} ${a(v.pitch)}]]`);
}

export function shareSelection(): void {
  const sel = S.selection.value;
  const ids = [...sel.entities, ...sel.brushes];
  if (ids.length === 0) {
    S.notify("info", "Select something to share first.");
    return;
  }
  if (ids.length > MAX_SHARED) S.notify("info", `Sharing the first ${MAX_SHARED} of ${ids.length} selected objects.`);
  sendChat(`[[select ${ids.slice(0, MAX_SHARED).join(",")}]]`);
}

export function goToView(v: { pos: [number, number, number]; yaw: number; pitch: number }): void {
  viewer.setView(v);
}

/** Selects what was shared that still exists, and frames it. Returns how many were found. */
export function selectShared(ids: string[]): number {
  const doc = S.currentDoc.value;
  if (!doc) return 0;
  const entities = new Set<string>();
  const brushes = new Set<string>();
  const wanted = new Set(ids);
  for (const e of doc.entities) {
    if (wanted.has(e.id)) entities.add(e.id);
    for (const p of e.primitives) if (wanted.has(p.id)) brushes.add(p.id);
  }
  const n = entities.size + brushes.size;
  if (n === 0) {
    S.notify("info", "Those objects are gone.");
    return 0;
  }
  setSelection({ entities, brushes });
  return n;
}
