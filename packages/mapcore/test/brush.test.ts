import { describe, expect, it } from "vitest";
import {
  computeBrushGeometry,
  createBoxBrush,
  faceTexCoords,
  translateBrush,
  type Brush,
  type MapFormat,
  type Vec3,
} from "../src";

const size = { width: 64, height: 128 };

/** Texture coordinates keyed by corner position, optionally measured relative to `origin`. */
function coords(brush: Brush, origin: Vec3 = [0, 0, 0]): Map<string, [number, number]> {
  const g = computeBrushGeometry(brush);
  const out = new Map<string, [number, number]>();
  g.faces.forEach((fg, i) => {
    for (const v of fg.vertices) {
      const key = `${i}:${(v[0] - origin[0]).toFixed(3)},${(v[1] - origin[1]).toFixed(3)},${(v[2] - origin[2]).toFixed(3)}`;
      out.set(key, faceTexCoords(brush.faces[i]!, fg.plane!.normal, v, size));
    }
  });
  return out;
}

function styled(format: MapFormat): Brush {
  const b = createBoxBrush([-32, -16, 0], [32, 16, 64], "t", { format });
  b.faces.forEach((f, i) => {
    f.rotation = format === "standard" ? 15 * i : 0;
    f.scaleX = 0.5 + i * 0.25;
    f.scaleY = 2 - i * 0.2;
    if (f.uv.type === "standard") {
      f.uv = { type: "standard", offsetX: 3 * i, offsetY: -5 * i };
    } else {
      f.uv.uAxis.offset = 4 * i;
      f.uv.vAxis.offset = -2 * i;
    }
  });
  return b;
}

describe("translateBrush", () => {
  const delta: Vec3 = [16, -8, 24];

  for (const format of ["valve", "standard"] as const) {
    describe(format, () => {
      it("moves the points and keeps ids", () => {
        const b = styled(format);
        const moved = translateBrush(b, delta);
        expect(moved.id).toBe(b.id);
        expect(moved.faces.map((f) => f.id)).toEqual(b.faces.map((f) => f.id));
        expect(moved.faces[0]!.points[0]).toEqual([b.faces[0]!.points[0][0] + 16, b.faces[0]!.points[0][1] - 8, b.faces[0]!.points[0][2] + 24]);
        expect(computeBrushGeometry(moved).bounds).toEqual({ min: [-16, -24, 24], max: [48, 8, 88] });
      });

      it("does not mutate its input", () => {
        const b = styled(format);
        const before = JSON.stringify(b);
        translateBrush(b, delta);
        expect(JSON.stringify(b)).toBe(before);
      });

      it("with texture lock, textures stay fixed to the surface", () => {
        const b = styled(format);
        const before = coords(b);
        const after = coords(translateBrush(b, delta, true), delta);
        expect(after.size).toBe(before.size);
        for (const [key, uv] of after) {
          const old = before.get(key)!;
          expect(old, key).toBeDefined();
          expect(uv[0]).toBeCloseTo(old[0], 9);
          expect(uv[1]).toBeCloseTo(old[1], 9);
        }
      });

      it("without texture lock, textures slide with the brush", () => {
        const b = styled(format);
        const before = coords(b);
        const after = coords(translateBrush(b, delta, false), delta);
        let differing = 0;
        for (const [key, uv] of after) {
          const old = before.get(key)!;
          if (Math.abs(uv[0] - old[0]) > 1e-6 || Math.abs(uv[1] - old[1]) > 1e-6) differing++;
        }
        expect(differing).toBeGreaterThan(0);
      });
    });
  }
});
