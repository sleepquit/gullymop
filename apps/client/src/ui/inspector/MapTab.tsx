import type { JSX } from "preact";
import { ui } from "../../app/actions";
import { selectLocalMap, setLayerVisible } from "../../app/controller";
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
