import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_LAYER_ID, parseMap, resolveTbLayers } from "../src";

describe("resolveTbLayers", () => {
  it("finds layers and assigns entities and groups to them", () => {
    const doc = parseMap(readFileSync(join(__dirname, "fixtures", "valve-layers.map"), "utf8"));
    const info = resolveTbLayers(doc);
    expect(info.layers.map((l) => [l.id, l.name])).toEqual([
      [DEFAULT_LAYER_ID, "Default Layer"],
      ["1", "Details"],
    ]);
    // worldspawn, layer entity, point entity in layer, group in layer
    expect(info.entityLayer).toEqual([DEFAULT_LAYER_ID, "1", "1", "1"]);
  });

  it("follows nested groups up to their layer and reads hidden/locked flags", () => {
    const doc = parseMap(`{
"classname" "worldspawn"
}
{
"classname" "func_group"
"_tb_type" "_tb_layer"
"_tb_name" "B"
"_tb_id" "7"
"_tb_layer_sort_index" "1"
"_tb_layer_hidden" "1"
}
{
"classname" "func_group"
"_tb_type" "_tb_layer"
"_tb_name" "A"
"_tb_id" "3"
"_tb_layer_sort_index" "0"
"_tb_layer_locked" "1"
}
{
"classname" "func_group"
"_tb_type" "_tb_group"
"_tb_id" "10"
"_tb_layer" "7"
}
{
"classname" "func_group"
"_tb_type" "_tb_group"
"_tb_id" "11"
"_tb_group" "10"
}
{
"classname" "light"
"_tb_group" "11"
}
{
"classname" "light"
"_tb_layer" "999"
}`);
    const info = resolveTbLayers(doc);
    expect(info.layers.map((l) => l.id)).toEqual([DEFAULT_LAYER_ID, "3", "7"]);
    expect(info.layers[1]).toMatchObject({ locked: true, hidden: false });
    expect(info.layers[2]).toMatchObject({ locked: false, hidden: true });
    // nested group 11 -> group 10 -> layer 7; light in group 11 -> layer 7;
    // unknown layer falls back to default
    expect(info.entityLayer).toEqual([DEFAULT_LAYER_ID, "7", "3", "7", "7", "7", DEFAULT_LAYER_ID]);
  });
});
