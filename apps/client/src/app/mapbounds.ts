// TrenchBroom's soft map bounds: the worldspawn's "_tb_soft_map_bounds"
// ("x1 y1 z1 x2 y2 z2"), else the game's softMapBounds. Drawn as a dashed box;
// objects outside are listed in the Issues panel.
import { classname, getProperty, type Bounds, type MapDoc } from "@gullymop/mapcore";
import * as S from "./store";
import { highlightHooks, viewer } from "./controller";
import { boxSegments } from "./groupbounds";

const COLOR = 0xb07a7a;

export function softBounds(doc: MapDoc): Bounds | null {
  const world = doc.entities.find((e) => classname(e) === "worldspawn");
  const raw = world ? getProperty(world, "_tb_soft_map_bounds") : undefined;
  const n = (raw ?? "").trim().split(/\s+/).map(Number);
  if (n.length === 6 && n.every(Number.isFinite)) {
    return { min: [Math.min(n[0]!, n[3]!), Math.min(n[1]!, n[4]!), Math.min(n[2]!, n[5]!)], max: [Math.max(n[0]!, n[3]!), Math.max(n[1]!, n[4]!), Math.max(n[2]!, n[5]!)] };
  }
  return S.gameConfig.value?.softMapBounds ?? null;
}

let lastDoc: MapDoc | undefined;
let lastKey = "";
export function updateMapBounds(): void {
  const doc = S.currentDoc.value;
  const built = S.built.value;
  const b = doc ? softBounds(doc) : null;
  const key = b ? `${b.min.join(",")}/${b.max.join(",")}` : "";
  if (doc === lastDoc && key === lastKey) return;
  lastDoc = doc;
  lastKey = key;
  viewer.setLines("map-bounds", b ? boxSegments(b, 0) : [], COLOR, true);
  const outside: S.OutOfBounds[] = [];
  if (b && doc && built) {
    const out = (o: Bounds) => o.min.some((v, i) => v < b.min[i]!) || o.max.some((v, i) => v > b.max[i]!);
    doc.entities.forEach((e) => {
      const name = classname(e) ?? "entity";
      if (e.primitives.length === 0) {
        const ob = built.objectBounds.get(e.id);
        if (ob && out(ob)) outside.push({ id: e.id, label: name, center: ob.min });
        return;
      }
      e.primitives.forEach((p, i) => {
        const ob = built.objectBounds.get(p.id);
        if (ob && out(ob)) outside.push({ id: p.id, label: `${name}, brush ${i}`, center: [(ob.min[0] + ob.max[0]) / 2, (ob.min[1] + ob.max[1]) / 2, (ob.min[2] + ob.max[2]) / 2] });
      });
    });
  }
  S.outOfBounds.value = outside;
}

highlightHooks.push(updateMapBounds);
