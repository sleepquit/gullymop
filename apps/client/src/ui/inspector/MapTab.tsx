import type { JSX } from "preact";
import { ui } from "../../app/actions";
import { selectLocalMap, setLayerVisible, setSelection } from "../../app/controller";
import { getProperty } from "@gullymop/mapcore";
import { linkIdOf } from "../../linked";
import * as O from "../../app/organize";
import * as S from "../../app/store";
import { openContextMenu } from "../ContextMenu";
import { SectionTitle } from "../widgets";

/** TrenchBroom's map inspector: layers, plus what is loaded. */
export function MapTab(): JSX.Element {
  const scene = S.built.value;
  const doc = S.currentDoc.value;
  const stats = scene?.stats;
  const hidden = S.hiddenLayers.value;
  const maps = S.localMaps.value;
  return (
    <>
      <SectionTitle
        count={scene?.layers.length ?? ""}
        end={
          <button
            type="button"
            class="btn"
            disabled={!S.canEdit.value}
            onClick={() => (S.prompt.value = { title: "New Layer", label: "Name", value: "", ok: (v) => O.addLayer(v) })}
          >
            New…
          </button>
        }
      >
        Layers
      </SectionTitle>
      {scene && scene.layers.length > 0 ? (
        <ul class="list layer-list" style={{ maxHeight: "240px" }}>
          {scene.layers.map((layer) => {
            const current = S.currentLayer.value === layer.id;
            const menu = (e: MouseEvent): void =>
              openContextMenu(e, [
                { label: "Make current", run: () => (S.currentLayer.value = layer.id), disabled: current },
                { label: "Move selection here", run: () => O.moveSelectionToLayer(layer.id), disabled: !S.canEdit.value },
                { separator: true, label: "" },
                {
                  label: "Rename…",
                  disabled: layer.id === "default" || !S.canEdit.value,
                  run: () => (S.prompt.value = { title: "Rename Layer", label: "Name", value: layer.name, ok: (v) => O.renameLayer(layer.id, v) }),
                },
                { label: layer.locked ? "Unlock" : "Lock (for everyone)", disabled: layer.id === "default" || !S.canEdit.value, run: () => O.setLayerLocked(layer.id, !layer.locked) },
                { label: "Delete (contents go to the default layer)", disabled: layer.id === "default" || !S.canEdit.value, run: () => O.deleteLayer(layer.id) },
              ]);
            return (
              <li class={current ? "selected" : "clickable"} onContextMenu={menu} title="Click to make it the layer new things go into; right click for more">
                <label class="check" title="Show or hide (just for you)">
                  <input type="checkbox" checked={!hidden.has(layer.id)} onChange={(e) => setLayerVisible(layer.id, (e.currentTarget as HTMLInputElement).checked)} />
                </label>
                <span class="grow" onClick={() => (S.currentLayer.value = layer.id)} onDblClick={() => layer.id !== "default" && S.canEdit.value && (S.prompt.value = { title: "Rename Layer", label: "Name", value: layer.name, ok: (v) => O.renameLayer(layer.id, v) })}>
                  {layer.name}
                </span>
                {current ? <span class="sub">current</span> : null}
                {layer.locked ? <span class="sub">locked</span> : null}
                <button type="button" class="btn small" aria-label={`More for ${layer.name}`} onClick={menu}>
                  ⋯
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p class="empty-note">No map loaded.</p>
      )}
      <p class="hint">New brushes and entities go into the current layer. Hiding is just for you; locking is shared with the room.</p>
      {S.openGroupId.value ? (
        <div class="row">
          <span class="grow">Editing a group.</span>
          <button type="button" class="btn small" onClick={O.closeGroups}>
            Close group
          </button>
        </div>
      ) : null}
      {S.hiddenObjects.value.size > 0 ? (
        <div class="row">
          <span class="grow">{S.hiddenObjects.value.size} objects hidden.</span>
          <button type="button" class="btn small" onClick={O.showAll}>
            Show all
          </button>
        </div>
      ) : null}

      <GroupList />

      <SectionTitle>Map</SectionTitle>
      {doc && stats ? (
        <dl class="kv">
          <dt>Name</dt>
          <dd>{S.mapLabel.value || "—"}</dd>
          <dt>Format</dt>
          <dd>{doc.format === "valve" ? "Valve 220" : "Standard"}</dd>
          <dt>Entities</dt>
          <dd>{stats.entities}</dd>
          <dt>Brushes</dt>
          <dd>
            {stats.brushes}
            {stats.invalidBrushes ? ` (${stats.invalidBrushes} invalid)` : ""}
          </dd>
          <dt>Faces</dt>
          <dd>{stats.faces}</dd>
          <dt>Textures</dt>
          <dd>
            {S.textureStats.value.found} of {S.textureStats.value.used} found
          </dd>
        </dl>
      ) : (
        <p class="empty-note">—</p>
      )}
      {!S.session.value && maps.length > 1 ? (
        <label class="stack">
          Map from your folder
          <select class="field" value={S.selectedMap.value ?? ""} onChange={(e) => void selectLocalMap((e.currentTarget as HTMLSelectElement).value)}>
            {maps.map((m) => (
              <option value={m}>{m}</option>
            ))}
          </select>
        </label>
      ) : null}

      <SectionTitle>Game</SectionTitle>
      <dl class="kv">
        <dt>Configuration</dt>
        <dd>{S.gameConfig.value?.name ?? "none"}</dd>
        <dt>Entity classes</dt>
        <dd>{S.fgdClassCount.value || "none"}</dd>
      </dl>
      <div class="row wrap">
        <button type="button" class="btn" onClick={() => ui.openFolder()}>
          Open game folder…
        </button>
        <button type="button" class="btn" onClick={() => ui.openFiles()}>
          Open files…
        </button>
      </div>
      <p class="hint">
        Game files and textures stay on your computer. In a room, your folder adds textures and entity definitions for you only;
        upload textures in the Room tab to share them.
      </p>
    </>
  );
}

/** The map's groups, nested; click selects, double click opens, right click renames. */
function GroupList(): JSX.Element | null {
  const doc = S.currentDoc.value;
  if (!doc) return null;
  const groups = doc.entities.filter((e) => getProperty(e, "_tb_type") === "_tb_group");
  if (groups.length === 0) return null;
  const byParent = new Map<string, typeof groups>();
  for (const g of groups) {
    const parent = getProperty(g, "_tb_group") ?? "";
    const list = byParent.get(parent) ?? [];
    list.push(g);
    byParent.set(parent, list);
  }
  const known = new Set(groups.map((g) => getProperty(g, "_tb_id") ?? ""));
  const sel = S.selection.value.entities;
  const rows: JSX.Element[] = [];
  const seen = new Set<string>();
  const walk = (parent: string, depth: number): void => {
    for (const g of byParent.get(parent) ?? []) {
      if (seen.has(g.id) || depth > 32) continue;
      seen.add(g.id);
      const name = getProperty(g, "_tb_name") || "Group";
      const linked = linkIdOf(g);
      const menu = (e: MouseEvent): void =>
        openContextMenu(e, [
          { label: "Select", run: () => setSelection({ entities: new Set([g.id]), brushes: new Set() }) },
          { label: "Open", run: () => O.openGroup(g) },
          { label: "Rename…", disabled: !S.canEdit.value, run: () => O.renameGroup(g) },
        ]);
      rows.push(
        <li
          class={sel.has(g.id) ? "selected" : "clickable"}
          style={{ paddingLeft: `${4 + depth * 12}px` }}
          onClick={() => setSelection({ entities: new Set([g.id]), brushes: new Set() })}
          onDblClick={() => S.canEdit.value && O.renameGroup(g)}
          onContextMenu={menu}
          title="Click to select, double click to rename, right click for more"
        >
          <span class="grow">{name}</span>
          {linked ? <span class="sub" title="Linked group">linked</span> : null}
          {S.openGroupId.value === getProperty(g, "_tb_id") ? <span class="sub">open</span> : null}
          <button type="button" class="btn small" aria-label={`More for ${name}`} onClick={(e) => { e.stopPropagation(); menu(e); }}>
            ⋯
          </button>
        </li>,
      );
      walk(getProperty(g, "_tb_id") ?? "\0", depth + 1);
    }
  };
  walk("", 0);
  // Groups whose parent is missing still show, at the top level.
  for (const [parent] of byParent) if (parent && !known.has(parent)) walk(parent, 0);
  return (
    <>
      <SectionTitle count={groups.length}>Groups</SectionTitle>
      <ul class="list layer-list" style={{ maxHeight: "200px" }}>
        {rows}
      </ul>
    </>
  );
}
