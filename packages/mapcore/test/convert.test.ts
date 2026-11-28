import { describe, expect, it } from "vitest";
import { convertMapFormat, createBoxBrush, faceTexCoords, facePolygons, getProperty, parseMap, serializeMap, type Brush, type MapDoc } from "../src";

function texAt(b: Brush): number[] {
  return facePolygons(b).flatMap(({ face, plane, vertices }) => vertices.flatMap((p) => faceTexCoords(face, plane.normal, p, { width: 64, height: 64 })));
}

function standardMap(): MapDoc {
  const brush = createBoxBrush([0, 0, 0], [64, 48, 32], "wall", { format: "standard" });
  brush.faces.forEach((f, i) => {
    if (f.uv.type !== "standard") throw new Error("expected standard");
    f.uv.offsetX = i * 3;
    f.uv.offsetY = -i * 5;
    f.rotation = [0, 15, 90, 180, 270, 33][i]!;
    f.scaleX = [1, 0.5, 2, -1, 1.5, 0.25][i]!;
    f.scaleY = [1, 2, -0.5, 1, 0.75, 4][i]!;
  });
  return { format: "standard", entities: [{ id: "w", properties: [["classname", "worldspawn"]], primitives: [brush] }] };
}

describe("format conversion", () => {
  it("turns Standard into Valve exactly, and back", () => {
    const std = standardMap();
    const { doc: valve, report } = convertMapFormat(std, "valve");
    expect(valve.format).toBe("valve");
    expect(getProperty(valve.entities[0]!, "mapversion")).toBe("220");
    expect(report).toMatchObject({ faces: 6, approximated: 0 });
    const before = texAt(std.entities[0]!.primitives[0] as Brush);
    const after = texAt(valve.entities[0]!.primitives[0] as Brush);
    after.forEach((x, i) => expect(x).toBeCloseTo(before[i]!, 4));
    const { doc: back, report: r2 } = convertMapFormat(valve, "standard");
    expect(r2.approximated).toBe(0);
    expect(getProperty(back.entities[0]!, "mapversion")).toBeUndefined();
    texAt(back.entities[0]!.primitives[0] as Brush).forEach((x, i) => expect(x).toBeCloseTo(before[i]!, 4));
  });

  it("reports Valve alignments Standard cannot express", () => {
    const text = `// Format: Valve
{
"classname" "worldspawn"
"mapversion" "220"
{
( 0 0 0 ) ( 0 1 0 ) ( 0 0 1 ) wall [ 0 1 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 64 0 0 ) ( 64 0 1 ) ( 64 1 0 ) wall [ 0 1 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 0 0 0 ) ( 0 0 1 ) ( 1 0 0 ) wall [ 0.7071 0 0.7071 0 ] [ 0 0 -1 0 ] 0 1 1
( 0 64 0 ) ( 1 64 0 ) ( 0 64 1 ) wall [ 1 0 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 0 0 0 ) ( 1 0 0 ) ( 0 1 0 ) wall [ 1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1
( 0 0 64 ) ( 0 1 64 ) ( 1 0 64 ) wall [ 1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1
}
}
`;
    const { doc, report } = convertMapFormat(parseMap(text), "standard");
    expect(report.faces).toBe(6);
    expect(report.approximated).toBe(1);
    expect(serializeMap(doc)).not.toContain("[");
  });
});
