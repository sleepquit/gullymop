import { createBoxBrush, type Entity, type MapDoc } from "@gullymop/mapcore";

/** A tiny new map: a floor slab and a player start, in Valve 220 format. */
export function createStarterMap(idFactory: () => string = () => globalThis.crypto.randomUUID()): MapDoc {
  const world: Entity = {
    id: idFactory(),
    properties: [
      ["classname", "worldspawn"],
      ["mapversion", "220"],
    ],
    primitives: [createBoxBrush([-256, -256, -16], [256, 256, 0], "__TB_empty", { idFactory })],
  };
  const start: Entity = {
    id: idFactory(),
    properties: [
      ["classname", "info_player_start"],
      ["origin", "0 0 24"],
    ],
    primitives: [],
  };
  return { format: "valve", game: "Generic", formatHeader: "Valve", entities: [world, start] };
}
