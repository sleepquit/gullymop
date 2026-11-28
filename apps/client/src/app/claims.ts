import { expandSelection } from "../selection";
import * as S from "./store";

/**
 * Soft claims: while you drag, run a tool on, or key-move a selection, the
 * others in the room see what you hold and are kept from moving the same
 * things at once (they get a note saying who has them). Copying is fine.
 */

/** Everything the selection moves, by id. */
export function selectedIds(): string[] {
  const doc = S.currentDoc.value;
  if (!doc) return [];
  const sel = expandSelection(doc, S.selection.value);
  const ids = [...sel.entities, ...sel.brushes];
  for (const e of doc.entities) if (sel.entities.has(e.id)) for (const p of e.primitives) ids.push(p.id);
  return ids;
}

/** If someone else holds any of these, says who (and tells you) and returns true. */
export function claimedBy(ids: string[], verb = "moving"): boolean {
  const wanted = new Set(ids);
  const peer = S.peers.value.find((p) => p.busy?.some((id) => wanted.has(id)));
  if (!peer) return false;
  S.notify("info", `${peer.name} is ${verb} that right now.`);
  return true;
}

let holding: "drag" | "keys" | null = null;
let keyTimer: ReturnType<typeof setTimeout> | undefined;

/** While a drag or tool changes things, others see what you hold (null lets go). */
export function claim(ids: string[] | null): void {
  clearTimeout(keyTimer);
  holding = ids ? "drag" : null;
  S.session.value?.setBusy(ids);
}

/** How long a run of key presses holds the selection after the last one. */
const KEY_HOLD_MS = 1500;

/**
 * Before a keyboard move, turn or flip: refuses (with a note) when someone
 * else holds part of the selection, otherwise holds it until the keys stop.
 */
export function claimForKeys(): boolean {
  const ids = selectedIds();
  if (ids.length === 0) return true;
  if (claimedBy(ids)) return false;
  if (holding === "drag") return true;
  holding = "keys";
  S.session.value?.setBusy(ids);
  clearTimeout(keyTimer);
  keyTimer = setTimeout(() => {
    if (holding !== "keys") return;
    holding = null;
    S.session.value?.setBusy(null);
  }, KEY_HOLD_MS);
  return true;
}
