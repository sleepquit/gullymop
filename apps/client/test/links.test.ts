import { describe, expect, it } from "vitest";
import { parseMap } from "@gullymop/mapcore";
import { entityLinks, linkSegments, linksConnectedTo } from "../src/links";

const map = parseMap(`{
"classname" "worldspawn"
}
{
"classname" "trigger_once"
"target" "door1"
"killtarget" "lamp"
}
{
"classname" "func_door"
"targetname" "door1"
"target2" "relay"
}
{
"classname" "light"
"targetname" "lamp"
}
{
"classname" "trigger_relay"
"targetname" "relay"
}
{
"classname" "info_null"
"targetname" "alone"
"target" "nowhere"
}
`);

describe("entity links", () => {
  it("links target, killtarget and numbered keys to targetname", () => {
    expect(entityLinks(map)).toEqual([
      { from: 1, to: 2, kind: "target" },
      { from: 1, to: 3, kind: "kill" },
      { from: 2, to: 4, kind: "target" },
    ]);
  });

  it("follows links both ways from the selection", () => {
    const links = entityLinks(map);
    // From the relay at the end of the chain, everything connected is reached.
    expect(linksConnectedTo(links, [4])).toHaveLength(3);
    expect(linksConnectedTo(links, [5])).toEqual([]);
  });

  it("draws a line and an arrowhead pointing at the target", () => {
    const centers: Record<number, [number, number, number]> = { 1: [0, 0, 0], 2: [100, 0, 0] };
    const segs = linkSegments([{ from: 1, to: 2, kind: "target" }], (i) => centers[i]).get("target")!;
    expect(segs.slice(0, 2)).toEqual([
      [0, 0, 0],
      [100, 0, 0],
    ]);
    expect(segs).toHaveLength(2 + 8); // line + four arrowhead strokes
    // Arrowhead strokes start at the middle and lean back toward the source.
    expect(segs[2]).toEqual([50, 0, 0]);
    expect(segs[3]![0]).toBeLessThan(50);
  });
});
