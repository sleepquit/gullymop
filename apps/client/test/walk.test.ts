import { describe, expect, it } from "vitest";
import { createBoxBrush, facePlane, type Vec3 } from "@gullymop/mapcore";
import { EYE, HULL_MIN, blocked, stepWalk, type Collider, type WalkState } from "../src/walkphysics";

function box(min: Vec3, max: Vec3): Collider {
  const b = createBoxBrush(min, max, "x");
  return { planes: b.faces.map((f) => facePlane(f)!), min, max };
}

const floor = box([-512, -512, -16], [512, 512, 0]);
const stair = box([64, -512, 0], [512, 512, 16]);
const wall = box([256, -512, 0], [288, 512, 128]);
const world = [floor, stair, wall];
const standing = (x: number, z = -HULL_MIN[2]): WalkState => ({ origin: [x, 0, z], vz: 0, onGround: true });
const run = (s: WalkState, seconds: number, wish: [number, number] = [1, 0], jump = false): WalkState => {
  for (let t = 0; t < seconds; t += 1 / 60) s = stepWalk(world, s, { wish, jump, run: false }, 1 / 60);
  return s;
};

describe("groundwalk", () => {
  it("stands on the floor and falls onto it", () => {
    expect(blocked(world, [0, 0, 24])).toBe(false);
    expect(blocked(world, [0, 0, 20])).toBe(true);
    const s = run({ origin: [0, 0, 200], vz: 0, onGround: false }, 2, [0, 0]);
    expect(s.onGround).toBe(true);
    expect(s.origin[2]).toBeCloseTo(24, 0);
  });

  it("walks up a step and stops at a wall", () => {
    const s = run(standing(0), 2);
    expect(s.origin[2]).toBeCloseTo(40, 0); // on top of the 16-unit step
    expect(s.origin[0]).toBeLessThan(256 - 16 + 0.5);
    expect(s.origin[0]).toBeGreaterThan(200);
  });

  it("jumps", () => {
    let s = standing(0);
    s = stepWalk(world, s, { wish: [0, 0], jump: true, run: false }, 1 / 60);
    s = run(s, 0.2, [0, 0]);
    expect(s.origin[2]).toBeGreaterThan(60);
    s = run(s, 1.5, [0, 0]);
    expect(s.origin[2]).toBeCloseTo(24, 0);
    expect(EYE).toBe(22);
  });

  it("moves freely while stuck inside a solid", () => {
    const s = stepWalk(world, { origin: [270, 0, 50], vz: 0, onGround: false }, { wish: [1, 0], jump: false, run: false }, 0.1);
    expect(s.origin[0]).toBeGreaterThan(270);
  });
});

describe("walk collision rules", () => {
  it("skips non-solid classes and follows group rules", async () => {
    const { parseMap } = await import("@gullymop/mapcore");
    const { collidersFor, solidByDefault } = await import("../src/walkrules");
    const brush = (x: number) =>
      `{\n( ${x} 0 0 ) ( ${x} 1 0 ) ( ${x} 0 1 ) a 0 0 0 1 1\n( ${x + 16} 0 0 ) ( ${x + 16} 0 1 ) ( ${x + 16} 1 0 ) a 0 0 0 1 1\n( 0 0 0 ) ( 0 0 1 ) ( 1 0 0 ) a 0 0 0 1 1\n( 0 16 0 ) ( 1 16 0 ) ( 0 16 1 ) a 0 0 0 1 1\n( 0 0 0 ) ( 1 0 0 ) ( 0 1 0 ) a 0 0 0 1 1\n( 0 0 16 ) ( 0 1 16 ) ( 1 0 16 ) a 0 0 0 1 1\n}`;
    const doc = parseMap(
      `{\n"classname" "worldspawn"\n${brush(0)}\n}\n` +
        `{\n"classname" "trigger_once"\n${brush(32)}\n}\n` +
        `{\n"classname" "func_illusionary"\n${brush(64)}\n}\n` +
        `{\n"classname" "func_group"\n"_tb_type" "_tb_group"\n"_tb_name" "bridge-nocol"\n"_tb_id" "1"\n${brush(96)}\n}\n` +
        `{\n"classname" "func_group"\n"_tb_type" "_tb_group"\n"_tb_name" "testfloor"\n"_tb_id" "2"\n${brush(128)}\n}\n`,
    );
    expect(collidersFor(doc, [], new Set()).colliders).toHaveLength(3);
    const r = collidersFor(doc, [{ pattern: "-nocol$", collide: false }, { pattern: "illusion", collide: true }], new Set());
    expect(r.colliders).toHaveLength(2);
    expect(r.passable).toBe(3);
    expect(solidByDefault("func_lightzone", "Doom-lighting sector (invisible, not solid)")).toBe(false);
    expect(solidByDefault("func_wall")).toBe(true);
  });
});
