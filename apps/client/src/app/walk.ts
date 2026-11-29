// View › Walk Mode ("groundwalk"): walk the map from the 3D camera with
// gravity, stairs and jumping. Which brushes are solid is decided per person:
// by default every brush is, except entities that are not solid by convention
// (trigger_*, *illusionary*, or an FGD description saying so). Entity classes
// can be switched on or off, and groups can be matched by name patterns
// (first matching rule wins; group rules beat class rules).
import { flattenEntityDef, getProperty, type MapDoc, type Vec3 } from "@gullymop/mapcore";
import { collidersFor as collide, solidByDefault, type GroupRule } from "../walkrules";
import { viewer } from "./controller";
import * as S from "./store";
import { EYE, HULL_MIN, blocked, stepWalk, type Collider, type WalkState } from "../walkphysics";

export { solidByDefault, type GroupRule };

/** Whether brushes of this class are solid for you (your own setting, else the default). */
export function classIsSolid(classname: string): boolean {
  const own = S.walkClassRules.value[classname];
  if (own !== undefined) return own;
  const defs = S.entityDefs.value;
  const def = defs ? flattenEntityDef(defs, classname) : undefined;
  return solidByDefault(classname, def?.description);
}


/** The solids for walking with your own settings. */
export function collidersFor(doc: MapDoc, groupRules: readonly GroupRule[], hiddenLayers: ReadonlySet<string>): ReturnType<typeof collide> {
  return collide(doc, groupRules, hiddenLayers, classIsSolid);
}

let state: WalkState | null = null;
let cache: { doc: MapDoc | undefined; key: string; colliders: Collider[] } = { doc: undefined, key: "", colliders: [] };

function currentColliders(): Collider[] {
  const doc = S.currentDoc.value;
  const key = JSON.stringify([S.walkGroupRules.value, S.walkClassRules.value, [...S.hiddenLayers.value]]);
  if (cache.doc !== doc || cache.key !== key) {
    cache = { doc, key, colliders: doc ? collide(doc, S.walkGroupRules.value, S.hiddenLayers.value, classIsSolid).colliders : [] };
  }
  return cache.colliders;
}

let fellFrom: Vec3 | null = null;

/** Whether there is something solid below a point (within the map's height). */
function groundBelow(colliders: readonly Collider[], p: Vec3, bottom: number): boolean {
  for (let z = p[2]; z >= bottom; z -= 16) if (blocked(colliders, [p[0], p[1], z])) return true;
  return false;
}

/**
 * Where walking starts: below the camera if there is ground there; else the
 * first info_player_start; else above the spot the camera looks at.
 */
function startPoint(doc: MapDoc): Vec3 | null {
  const colliders = currentColliders();
  const bottom = (S.built.value?.bounds?.min[2] ?? -4096) - 64;
  const eye = viewer.cameraPosition();
  const here: Vec3 = [eye[0], eye[1], eye[2] - EYE];
  if (groundBelow(colliders, here, bottom)) return here;
  const spawn = doc.entities.find((e) => getProperty(e, "classname") === "info_player_start");
  const at = spawn ? getProperty(spawn, "origin")?.split(/\s+/).map(Number) : undefined;
  if (at?.length === 3 && at.every(Number.isFinite)) return [at[0]!, at[1]!, at[2]! + 1 - HULL_MIN[2]];
  const hit = viewer.pick3dCenter();
  if (hit) {
    const p: Vec3 = [hit[0], hit[1], hit[2] + 64];
    if (groundBelow(colliders, p, bottom)) return p;
  }
  return null;
}

/** View › Walk Mode: walk from where the 3D camera is, or fly again. */
export function toggleWalk(): void {
  if (S.walking.value) {
    S.walking.value = false;
    viewer.walk = undefined;
    state = null;
    S.notify("info", "Flying again.");
    return;
  }
  const doc = S.currentDoc.value;
  if (!doc) return;
  const start = startPoint(doc);
  if (!start) {
    S.notify("info", "There is nothing to stand on below the camera. Move the camera over the map (or add an info_player_start) and try again.");
    return;
  }
  state = { origin: start, vz: 0, onGround: false };
  fellFrom = start;
  S.walking.value = true;
  viewer.walk = (dt, keys, yaw) => {
    if (!state) return null;
    const f: [number, number] = [Math.cos(yaw), Math.sin(yaw)];
    const r: [number, number] = [f[1], -f[0]];
    const wish: [number, number] = [0, 0];
    const add = (v: [number, number], sgn: number): void => {
      wish[0] += v[0] * sgn;
      wish[1] += v[1] * sgn;
    };
    if (keys.has("KeyW")) add(f, 1);
    if (keys.has("KeyS")) add(f, -1);
    if (keys.has("KeyD")) add(r, 1);
    if (keys.has("KeyA")) add(r, -1);
    const before = state.origin;
    // Fell out of the map: back to where walking started.
    const floor = S.built.value?.bounds?.min[2];
    if (floor !== undefined && state.origin[2] < floor - 2048 && fellFrom) {
      state = { origin: [...fellFrom], vz: 0, onGround: false };
      S.notify("info", "You fell out of the map; back to where you started walking.");
    }
    state = stepWalk(currentColliders(), state, { wish, jump: keys.has("Space"), run: keys.has("ShiftLeft") || keys.has("ShiftRight") }, dt);
    if (before[0] === state.origin[0] && before[1] === state.origin[1] && before[2] === state.origin[2]) return null;
    return [state.origin[0], state.origin[1], state.origin[2] + EYE];
  };
  const { passable } = collide(doc, S.walkGroupRules.value, S.hiddenLayers.value, classIsSolid);
  S.notify(
    "info",
    `Walking: W A S D to move, Space to jump, Shift to run, Alt+W to fly again.${passable ? ` ${passable} brush${passable === 1 ? " is" : "es are"} not solid (View › Walk Settings).` : ""}`,
  );
}
