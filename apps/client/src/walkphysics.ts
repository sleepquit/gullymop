// Groundwalk: a Quake-like player that walks the map with gravity, stairs
// and jumping, colliding with brushes. Pure functions (no three.js), so the
// physics can be tested on their own.
import type { Vec3 } from "@gullymop/mapcore";

/** A convex solid: inside where dot(normal, p) < dist for every plane (normals point out). */
export interface Collider {
  planes: Array<{ normal: Vec3; dist: number }>;
  min: Vec3;
  max: Vec3;
}

/** The player's box around its origin, as in Quake (32 × 32 × 56). */
export const HULL_MIN: Vec3 = [-16, -16, -24];
export const HULL_MAX: Vec3 = [16, 16, 32];
/** Eye height above the origin. */
export const EYE = 22;
export const WALK_SPEED = 320;
export const GRAVITY = 800;
export const JUMP_SPEED = 270;
export const STEP_HEIGHT = 18;
const EPS = 0.03125;

export interface WalkState {
  origin: Vec3;
  /** Vertical speed (units per second). */
  vz: number;
  onGround: boolean;
}

export interface WalkInput {
  /** Wanted horizontal direction (not normalized; zero for none). */
  wish: [number, number];
  jump: boolean;
  run: boolean;
}

/** Whether the player box at `origin` overlaps any solid. */
export function blocked(colliders: readonly Collider[], origin: Vec3): boolean {
  const lo: Vec3 = [origin[0] + HULL_MIN[0], origin[1] + HULL_MIN[1], origin[2] + HULL_MIN[2]];
  const hi: Vec3 = [origin[0] + HULL_MAX[0], origin[1] + HULL_MAX[1], origin[2] + HULL_MAX[2]];
  outer: for (const c of colliders) {
    // The box's own faces work as Quake's "bevel" planes.
    for (let k = 0; k < 3; k++) if (hi[k]! <= c.min[k]! + EPS || lo[k]! >= c.max[k]! - EPS) continue outer;
    for (const { normal: n, dist } of c.planes) {
      // The point of the player box furthest into the solid along -n.
      const near = n[0] * (n[0] > 0 ? lo[0] : hi[0]) + n[1] * (n[1] > 0 ? lo[1] : hi[1]) + n[2] * (n[2] > 0 ? lo[2] : hi[2]);
      if (near >= dist - EPS) continue outer;
    }
    return true;
  }
  return false;
}

/** Moves along one axis as far as possible (whole move, else none, then bisection to the contact). */
function slide(colliders: readonly Collider[], o: Vec3, axis: 0 | 1 | 2, by: number): { origin: Vec3; hit: boolean } {
  const to: Vec3 = [...o];
  to[axis] += by;
  if (!blocked(colliders, to)) return { origin: to, hit: false };
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    const p: Vec3 = [...o];
    p[axis] += by * mid;
    if (blocked(colliders, p)) hi = mid;
    else lo = mid;
  }
  const at: Vec3 = [...o];
  at[axis] += by * lo;
  return { origin: at, hit: true };
}

/** One horizontal move, stepping up stairs (up to STEP_HEIGHT) when walking on the ground. */
function moveHorizontal(colliders: readonly Collider[], s: WalkState, dx: number, dy: number): Vec3 {
  let o = s.origin;
  const plain = slide(colliders, o, 0, dx);
  const plain2 = slide(colliders, plain.origin, 1, dy);
  if (!(plain.hit || plain2.hit) || !s.onGround) return plain2.origin;
  // Blocked: try the same move from higher up, then settle back down onto the step.
  const up = slide(colliders, o, 2, STEP_HEIGHT);
  o = up.origin;
  const a = slide(colliders, o, 0, dx);
  const b = slide(colliders, a.origin, 1, dy);
  const down = slide(colliders, b.origin, 2, -(STEP_HEIGHT + 1));
  const gainedPlain = Math.hypot(plain2.origin[0] - s.origin[0], plain2.origin[1] - s.origin[1]);
  const gainedStep = Math.hypot(down.origin[0] - s.origin[0], down.origin[1] - s.origin[1]);
  // Only take the step if it got further and ended standing on something.
  return gainedStep > gainedPlain + 0.01 && down.hit ? down.origin : plain2.origin;
}

/**
 * Advances the player by dt seconds. A player that starts inside a solid
 * (say, the camera was in a wall) moves freely until it is out.
 */
export function stepWalk(colliders: readonly Collider[], s: WalkState, input: WalkInput, dt: number): WalkState {
  const speed = WALK_SPEED * (input.run ? 2 : 1);
  const len = Math.hypot(input.wish[0], input.wish[1]);
  const vx = len > 0 ? (input.wish[0] / len) * speed : 0;
  const vy = len > 0 ? (input.wish[1] / len) * speed : 0;
  if (blocked(colliders, s.origin)) {
    return { origin: [s.origin[0] + vx * dt, s.origin[1] + vy * dt, s.origin[2] + (input.jump ? JUMP_SPEED * dt : 0)], vz: 0, onGround: false };
  }
  let state: WalkState = { ...s, origin: [...s.origin] };
  if (state.onGround && input.jump) {
    state.vz = JUMP_SPEED;
    state.onGround = false;
  }
  // Small sub-steps so fast moves do not pass through thin walls.
  const steps = Math.max(1, Math.ceil((Math.max(Math.abs(vx), Math.abs(vy), Math.abs(state.vz) + GRAVITY * dt) * dt) / 8));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    state.origin = moveHorizontal(colliders, state, vx * h, vy * h);
    state.vz -= GRAVITY * h;
    const v = slide(colliders, state.origin, 2, state.vz * h);
    state.origin = v.origin;
    if (v.hit) {
      if (state.vz < 0) state.onGround = true;
      state.vz = 0;
    } else {
      // Still standing if there is ground right below.
      const below: Vec3 = [state.origin[0], state.origin[1], state.origin[2] - 1];
      state.onGround = state.vz <= 0 && blocked(colliders, below);
    }
    state = { ...state };
  }
  return state;
}
