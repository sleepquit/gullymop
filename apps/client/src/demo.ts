import { createBoxBrush, type Entity, type MapDoc, type Vec3 } from "@gullymop/mapcore";

/** A small built-in map so the viewer can be tried without any files. */
export function createDemoMap(): MapDoc {
  const brush = (min: Vec3, max: Vec3, texture: string) => createBoxBrush(min, max, texture);
  let n = 0;
  const entity = (props: Array<[string, string]>, primitives: Entity["primitives"] = []): Entity => ({
    id: `demo-${n++}`,
    properties: props,
    primitives,
  });

  const world = entity(
    [
      ["classname", "worldspawn"],
      ["mapversion", "220"],
    ],
    [
      brush([-272, -272, -16], [272, 272, 0], "demo/floor"),
      brush([-272, -272, 192], [272, 272, 208], "demo/ceiling"),
      brush([-272, -272, 0], [-256, 272, 192], "demo/wall"),
      brush([256, -272, 0], [272, 272, 192], "demo/wall"),
      brush([-256, -272, 0], [256, -256, 192], "demo/wall"),
      brush([-256, 256, 0], [256, 272, 192], "demo/wall"),
    ],
  );

  const layer = entity(
    [
      ["classname", "func_group"],
      ["_tb_type", "_tb_layer"],
      ["_tb_name", "Details"],
      ["_tb_id", "1"],
    ],
    [brush([-32, -32, 0], [32, 32, 192], "demo/pillar")],
  );

  const door = entity(
    [
      ["classname", "func_door"],
      ["speed", "100"],
    ],
    [brush([192, -128, 0], [224, -64, 96], "demo/door")],
  );

  return {
    format: "valve",
    game: "Demo",
    formatHeader: "Valve",
    entities: [
      world,
      layer,
      door,
      entity([
        ["classname", "info_player_start"],
        ["origin", "0 -200 24"],
        ["angle", "90"],
      ]),
      entity([
        ["classname", "light"],
        ["origin", "-150 150 160"],
        ["light", "300"],
      ]),
      entity([
        ["classname", "light"],
        ["origin", "150 150 160"],
        ["light", "300"],
      ]),
      entity([
        ["classname", "item_health"],
        ["origin", "120 -120 8"],
      ]),
    ],
  };
}
