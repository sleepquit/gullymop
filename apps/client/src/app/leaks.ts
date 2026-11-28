// Point files (leak traces) and portal files, drawn over the map.
import { outlineSegments, parsePointFile, parsePortalFile, polylineSegments } from "../leakfiles";
import * as S from "./store";
import { viewer } from "./controller";

const POINT_COLOR = 0xffd43b;
const PORTAL_COLOR = 0x74c0fc;

export const isLeakFile = (path: string): boolean => /\.(pts|lin|prt)$/i.test(path);

export async function loadLeakFile(file: File): Promise<void> {
  const text = await file.text();
  if (/\.prt$/i.test(file.name)) {
    const polygons = parsePortalFile(text);
    if (!polygons.length) return S.notify("error", `${file.name} has no portals in it.`);
    S.portalFile.value = { name: file.name, polygons };
    viewer.setLines("leak:portals", outlineSegments(polygons), PORTAL_COLOR);
    S.logMessage("info", `Loaded ${polygons.length} portals from ${file.name}.`);
    return;
  }
  const points = parsePointFile(text);
  if (points.length < 2) return S.notify("error", `${file.name} has no leak trace in it.`);
  S.pointFile.value = { name: file.name, points, index: -1 };
  viewer.setLines("leak:points", polylineSegments(points), POINT_COLOR);
  S.logMessage("info", `Loaded a leak trace of ${points.length} points from ${file.name}. View › Point File steps along it.`);
  stepPoint(1);
}

/** Moves the camera to the next (or previous) point of the trace, looking along it. */
export function stepPoint(dir: 1 | -1): void {
  const pf = S.pointFile.value;
  if (!pf) return;
  const index = Math.max(0, Math.min(pf.points.length - 1, pf.index + dir));
  S.pointFile.value = { ...pf, index };
  viewer.moveCameraTo(pf.points[index]!);
  const ahead = pf.points[Math.min(index + 1, pf.points.length - 1)]!;
  const behind = pf.points[Math.max(index - 1, 0)]!;
  viewer.lookToward(index < pf.points.length - 1 ? ahead : [2 * pf.points[index]![0] - behind[0], 2 * pf.points[index]![1] - behind[1], 2 * pf.points[index]![2] - behind[2]]);
}

export function unloadPointFile(): void {
  S.pointFile.value = null;
  viewer.setLines("leak:points", [], POINT_COLOR);
}

export function unloadPortalFile(): void {
  S.portalFile.value = null;
  viewer.setLines("leak:portals", [], PORTAL_COLOR);
}
