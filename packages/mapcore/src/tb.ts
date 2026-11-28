import { getProperty } from "./entity";
import type { MapDoc } from "./types";

/**
 * Helpers for TrenchBroom's layer and group conventions, which it stores as
 * ordinary entities with `_tb_*` properties:
 *
 * - layer: `_tb_type "_tb_layer"`, `_tb_id`, `_tb_name` (its brushes belong to it)
 * - group: `_tb_type "_tb_group"`, `_tb_id`, `_tb_name`, and `_tb_layer` or
 *   `_tb_group` (parent group)
 * - anything else: `_tb_layer` or `_tb_group` says where it lives
 * - no such property: the default layer (worldspawn's own brushes included)
 */

export const DEFAULT_LAYER_ID = "default";

export interface TbLayer {
  id: string;
  name: string;
  /** Index in `doc.entities` of the layer entity; -1 for the default layer. */
  entityIndex: number;
  hidden: boolean;
  locked: boolean;
  sortIndex: number;
}

export interface TbLayerInfo {
  /** Default layer first, then the rest in TrenchBroom's sort order. */
  layers: TbLayer[];
  /** For each entity (by index), the id of the layer it belongs to. */
  entityLayer: string[];
}

export function resolveTbLayers(doc: MapDoc): TbLayerInfo {
  const layers: TbLayer[] = [
    {
      id: DEFAULT_LAYER_ID,
      name: "Default Layer",
      entityIndex: -1,
      hidden: false,
      locked: false,
      sortIndex: -1,
    },
  ];
  const groupParent = new Map<string, { layer?: string; group?: string }>();

  doc.entities.forEach((e, i) => {
    const type = getProperty(e, "_tb_type");
    const id = getProperty(e, "_tb_id");
    if (type === "_tb_layer" && id !== undefined) {
      layers.push({
        id,
        name: getProperty(e, "_tb_name") ?? `Layer ${id}`,
        entityIndex: i,
        hidden: getProperty(e, "_tb_layer_hidden") === "1",
        locked: getProperty(e, "_tb_layer_locked") === "1",
        sortIndex: Number(getProperty(e, "_tb_layer_sort_index") ?? i) || 0,
      });
    } else if (type === "_tb_group" && id !== undefined) {
      const parent: { layer?: string; group?: string } = {};
      const layer = getProperty(e, "_tb_layer");
      const group = getProperty(e, "_tb_group");
      if (layer !== undefined) parent.layer = layer;
      if (group !== undefined) parent.group = group;
      groupParent.set(id, parent);
    }
  });

  const known = new Set(layers.map((l) => l.id));
  const layerOfGroup = (groupId: string, depth = 0): string => {
    const parent = groupParent.get(groupId);
    if (!parent || depth > 64) return DEFAULT_LAYER_ID;
    if (parent.layer !== undefined && known.has(parent.layer)) return parent.layer;
    if (parent.group !== undefined) return layerOfGroup(parent.group, depth + 1);
    return DEFAULT_LAYER_ID;
  };

  const entityLayer = doc.entities.map((e) => {
    if (getProperty(e, "_tb_type") === "_tb_layer") return getProperty(e, "_tb_id") ?? DEFAULT_LAYER_ID;
    const layer = getProperty(e, "_tb_layer");
    if (layer !== undefined && known.has(layer)) return layer;
    const group = getProperty(e, "_tb_group");
    if (group !== undefined) return layerOfGroup(group);
    if (getProperty(e, "_tb_type") === "_tb_group") {
      const id = getProperty(e, "_tb_id");
      return id !== undefined ? layerOfGroup(id) : DEFAULT_LAYER_ID;
    }
    return DEFAULT_LAYER_ID;
  });

  const [defaultLayer, ...rest] = layers;
  rest.sort((a, b) => a.sortIndex - b.sortIndex);
  return { layers: [defaultLayer!, ...rest], entityLayer };
}
