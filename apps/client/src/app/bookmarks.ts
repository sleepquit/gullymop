// Camera bookmarks: Ctrl+Shift+1..9 remembers the views, Shift+1..9 goes back.
// Kept in this browser, per room (or per local map).
import * as S from "./store";
import { viewer } from "./controller";
import type { Vec3 } from "@gullymop/mapcore";

interface Bookmark {
  pos: Vec3;
  yaw: number;
  pitch: number;
  center2d: Vec3;
  zoom2d: number;
}

const keyFor = (): string => {
  const room = S.session.value?.roomId;
  return `gullymop.bookmarks.${room ? `room:${room}` : `map:${S.mapLabel.value || "untitled"}`}`;
};

function load(): Record<string, Bookmark> {
  try {
    return JSON.parse(localStorage.getItem(keyFor()) ?? "{}") as Record<string, Bookmark>;
  } catch {
    return {};
  }
}

export function saveBookmark(n: number): void {
  const all = load();
  all[n] = { ...viewer.getView(), center2d: [...viewer.center2d] as Vec3, zoom2d: viewer.zoom2d };
  try {
    localStorage.setItem(keyFor(), JSON.stringify(all));
  } catch {
    // storage full or blocked: nothing to do
  }
  S.notify("info", `Camera bookmark ${n} saved (Shift+${n} comes back here).`);
}

export function goToBookmark(n: number): void {
  const b = load()[n];
  if (!b) {
    S.notify("info", `No camera bookmark ${n} yet (Ctrl+Shift+${n} saves one).`);
    return;
  }
  viewer.setView(b);
  viewer.center2d = [...b.center2d];
  viewer.zoom2d = b.zoom2d;
  viewer.invalidate();
}

export const hasBookmark = (n: number): boolean => load()[n] !== undefined;
