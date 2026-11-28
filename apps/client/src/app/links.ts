// Draws entity links (target → targetname) in all views.
import { entityLinks, linkSegments, linksConnectedTo, type EntityLink } from "../links";
import * as S from "./store";
import { highlightHooks, viewer } from "./controller";
import type { MapDoc } from "@gullymop/mapcore";

const TARGET_COLOR = 0x8ce99a;
const KILL_COLOR = 0xff8787;

let cachedDoc: MapDoc | undefined;
let cachedLinks: EntityLink[] = [];
const linksOf = (doc: MapDoc): EntityLink[] => {
  if (doc !== cachedDoc) {
    cachedDoc = doc;
    cachedLinks = entityLinks(doc);
  }
  return cachedLinks;
};

export function updateLinks(): void {
  const doc = S.currentDoc.value;
  const built = S.built.value;
  const mode = S.linkDisplay.value;
  if (!doc || !built || mode === "none") {
    viewer.setLines("links:target", [], TARGET_COLOR);
    viewer.setLines("links:kill", [], KILL_COLOR, true);
    return;
  }
  let links = linksOf(doc);
  if (mode === "selected") {
    const sel = S.selection.value;
    const start: number[] = [];
    doc.entities.forEach((e, i) => {
      if (sel.entities.has(e.id) || e.primitives.some((p) => sel.brushes.has(p.id))) start.push(i);
    });
    links = start.length ? linksConnectedTo(links, start) : [];
  }
  const center = (i: number): [number, number, number] | undefined => {
    const e = doc.entities[i];
    const b = (e && built.objectBounds.get(e.id)) ?? built.entityBounds.get(i);
    if (!b) return undefined; // hidden, or nothing to draw
    return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  };
  const segs = linkSegments(links, center);
  viewer.setLines("links:target", segs.get("target")!, TARGET_COLOR);
  viewer.setLines("links:kill", segs.get("kill")!, KILL_COLOR, true);
}

highlightHooks.push(updateLinks);

export function setLinkDisplay(mode: S.LinkDisplay): void {
  S.linkDisplay.value = mode;
  S.persist("linkDisplay", mode);
  updateLinks();
}
