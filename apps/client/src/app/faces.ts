import { LOCAL_ORIGIN, setFaces, type FaceChange } from "@gullymop/doc";
import {
  faceAttributes,
  facePolygons,
  fitTexture,
  flipTexture,
  nudgeTexture,
  resetAlignment,
  rotateTexture,
  transferTexture,
  withAttributes,
  type Face,
  type FaceAttributes,
  type Plane,
  type Vec3,
} from "@gullymop/mapcore";
import * as THREE from "three";
import { expandSelection, isContainerEntity } from "../selection";
import { highlightHooks, setSelection, textures, viewer } from "./controller";
import { step } from "./edit";
import * as S from "./store";

/**
 * Face selection and texture alignment (TrenchBroom's face inspector and its
 * keyboard shortcuts). Operations act on the selected faces, or on every
 * face of the selected brushes when no single faces are selected.
 */

export const faceKey = (brushId: string, faceId: string): string => `${brushId}/${faceId}`;

export interface TargetFace {
  brushId: string;
  face: Face;
  plane: Plane;
  polygon: Vec3[];
}

/** Selected faces, or all faces of selected brushes (and brush entities). */
export function targetFaces(): TargetFace[] {
  const doc = S.currentDoc.value;
  if (!doc) return [];
  const faces = S.faceSelection.value;
  const sel = expandSelection(doc, S.selection.value);
  const out: TargetFace[] = [];
  for (const e of doc.entities) {
    const whole = sel.entities.has(e.id) && !isContainerEntity(doc, e.id);
    for (const p of e.primitives) {
      if (p.kind !== "brush") continue;
      const brushPicked = whole || sel.brushes.has(p.id);
      if (!brushPicked && faces.size === 0) continue;
      for (const fp of facePolygons(p)) {
        if (brushPicked || faces.has(faceKey(p.id, fp.face.id))) out.push({ brushId: p.id, face: fp.face, plane: fp.plane, polygon: fp.vertices });
      }
    }
  }
  return out;
}

export function setFaceSelection(next: Set<string>): void {
  if (S.selection.value.brushes.size + S.selection.value.entities.size > 0) setSelection({ entities: new Set(), brushes: new Set() });
  S.faceSelection.value = next;
  updateFaceHighlight();
  // The face inspector is where you work with faces.
  if (next.size > 0) {
    if (S.tabSide.value.face === "left") S.leftTab.value = "face";
    else S.inspectorTab.value = "face";
  }
  const first = targetFaces()[0];
  if (first) S.currentTexture.value = first.face.texture;
}

export function updateFaceHighlight(): void {
  const polys = S.faceSelection.value.size > 0 ? targetFaces().map((t) => t.polygon) : [];
  viewer.setFaceOverlay("selected-faces", polys, 0xff3b30, 0.22);
}
highlightHooks.push(updateFaceHighlight);

function editable(): boolean {
  if (S.canEdit.value) return true;
  S.notify("info", S.session.value ? "You are watching this room; spectators cannot edit." : "Start a room with this map to edit it.");
  return false;
}

/** Writes changed faces as one undo step (or into the current step when `group` is set). */
function writeFaces(changed: Array<{ brushId: string; face: Face }>, group = false): void {
  const session = S.session.value;
  if (!session || changed.length === 0) return;
  const map = new Map<string, Map<string, FaceChange>>();
  for (const { brushId, face } of changed) {
    let per = map.get(brushId);
    if (!per) map.set(brushId, (per = new Map()));
    per.set(face.id, { texture: face.texture, uv: face.uv, rotation: face.rotation, scaleX: face.scaleX, scaleY: face.scaleY });
  }
  if (!group) session.undo.stopCapturing();
  setFaces(session.doc, map, { origin: LOCAL_ORIGIN });
  if (!group) session.undo.stopCapturing();
}

function mapFaces(fn: (t: TargetFace) => Face): boolean {
  if (!editable()) return false;
  const targets = targetFaces();
  if (targets.length === 0) {
    S.notify("info", "Select faces (Shift + click) or brushes first.");
    return false;
  }
  writeFaces(targets.map((t) => ({ brushId: t.brushId, face: fn(t) })));
  return true;
}

export function applyTextureToFaces(name: string): boolean {
  S.currentTexture.value = name;
  if (targetFaces().length === 0) return false;
  return mapFaces((t) => ({ ...t.face, texture: name }));
}

/** Sets attributes on every target face (the face inspector's fields). */
export function setAttributes(change: Partial<FaceAttributes>): void {
  mapFaces((t) => withAttributes(t.face, change));
}

/** Adds to an attribute on every face (the spin buttons). */
export function addToAttribute(field: keyof FaceAttributes, delta: number): void {
  mapFaces((t) => withAttributes(t.face, { [field]: faceAttributes(t.face)[field] + delta }));
}

export const resetFaces = (faceAligned: boolean): void => void mapFaces((t) => resetAlignment(t.face, faceAligned));
export const fitFaces = (): void => void mapFaces((t) => fitTexture(t.face, t.polygon, textures.sizeOf(t.face.texture)));
export const flipFaces = (horizontal: boolean): void => void mapFaces((t) => flipTexture(t.face, horizontal));

/** Arrow keys with faces selected: move textures the way you see them (grid; Shift 2× grid; Ctrl 1). */
export function nudgeFaces(key: "up" | "down" | "left" | "right", mod: "normal" | "coarse" | "fine"): void {
  const amount = mod === "fine" ? 1 : mod === "coarse" ? 2 * step() : step();
  const cam = viewer.camera3d;
  const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
  const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
  const dir = key === "up" ? up : key === "down" ? up.negate() : key === "right" ? right : right.negate();
  mapFaces((t) => nudgeTexture(t.face, [dir.x, dir.y, dir.z], amount));
}

/** Page Up / Down with faces selected: rotate textures 15° (Shift 90°, Ctrl 1°). */
export function rotateFaces(clockwise: boolean, mod: "normal" | "coarse" | "fine"): void {
  const deg = mod === "fine" ? 1 : mod === "coarse" ? 90 : 15;
  const d = viewer.lookDirection();
  mapFaces((t) => rotateTexture(t.face, clockwise ? -deg : deg, [d.x, d.y, d.z]));
}

/** Alt + click: copy texture and alignment from the one selected face to the clicked face (Alt+Ctrl: texture only). */
export function transferTo(brushId: string, faceId: string, textureOnly: boolean): void {
  const doc = S.currentDoc.value;
  if (!doc || !editable()) return;
  const sources = targetFaces();
  const brush = doc.entities.flatMap((e) => e.primitives).find((p) => p.id === brushId);
  const target = brush?.kind === "brush" ? brush.faces.find((f) => f.id === faceId) : undefined;
  if (!target) return;
  const source = sources.length === 1 && S.faceSelection.value.size === 1 ? sources[0]!.face : undefined;
  const result = source ? transferTexture(source, target, textureOnly) : { ...target, texture: S.currentTexture.value ?? target.texture };
  writeFaces([{ brushId, face: result }]);
}

export function hasFaceSelection(): boolean {
  return S.faceSelection.value.size > 0;
}
