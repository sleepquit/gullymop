// Outlines groups: a box around each selected group, and a dashed box around
// the group that is open for editing, so you can see where it ends.
import { getProperty, type MapDoc } from "@gullymop/mapcore";
import type { Bounds } from "@gullymop/mapcore";
import { groupByTbId } from "../selection";
import * as S from "./store";
import { highlightHooks, selectionBounds, viewer } from "./controller";

const GROUP_COLOR = 0xffc9c9;
const OPEN_COLOR = 0xffe066;

type V3 = [number, number, number];

export function boxSegments(b: Bounds, pad = 2): V3[] {
  const lo = b.min.map((v) => v - pad) as V3;
  const hi = b.max.map((v) => v + pad) as V3;
  const c = (x: number, y: number, z: number): V3 => [x ? hi[0] : lo[0], y ? hi[1] : lo[1], z ? hi[2] : lo[2]];
  const segs: V3[] = [];
  for (const [a, b2] of [
    [c(0, 0, 0), c(1, 0, 0)], [c(0, 1, 0), c(1, 1, 0)], [c(0, 0, 1), c(1, 0, 1)], [c(0, 1, 1), c(1, 1, 1)],
    [c(0, 0, 0), c(0, 1, 0)], [c(1, 0, 0), c(1, 1, 0)], [c(0, 0, 1), c(0, 1, 1)], [c(1, 0, 1), c(1, 1, 1)],
    [c(0, 0, 0), c(0, 0, 1)], [c(1, 0, 0), c(1, 0, 1)], [c(0, 1, 0), c(0, 1, 1)], [c(1, 1, 0), c(1, 1, 1)],
  ] as [V3, V3][]) segs.push(a, b2);
  return segs;
}

const isGroup = (doc: MapDoc, id: string): boolean => {
  // The selection can briefly name entities the shown map does not have yet.
  const e = doc.entities.find((x) => x.id === id);
  return e !== undefined && getProperty(e, "_tb_type") === "_tb_group";
};

function groupBounds(id: string): Bounds | null {
  return selectionBounds({ entities: new Set([id]), brushes: new Set() });
}

export function updateGroupBounds(): void {
  const doc = S.currentDoc.value;
  const selected: V3[] = [];
  const open: V3[] = [];
  if (doc) {
    for (const id of S.selection.value.entities) {
      if (!isGroup(doc, id)) continue;
      const b = groupBounds(id);
      if (b) selected.push(...boxSegments(b));
    }
    const openId = S.openGroupId.value;
    const g = openId ? groupByTbId(doc, openId) : undefined;
    const b = g ? groupBounds(g.id) : null;
    if (b) open.push(...boxSegments(b, 4));
  }
  viewer.setLines("groups:selected", selected, GROUP_COLOR);
  viewer.setLines("groups:open", open, OPEN_COLOR, true);
}

highlightHooks.push(updateGroupBounds);
