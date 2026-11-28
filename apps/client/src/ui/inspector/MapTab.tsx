import type { JSX } from "preact";
import { ui } from "../../app/actions";
import { selectLocalMap, setLayerVisible } from "../../app/controller";
import * as S from "../../app/store";
import { Check, SectionTitle } from "../widgets";

/** TrenchBroom's map inspector: layers, plus what is loaded. */
export function MapTab(): JSX.Element {
  const scene = S.built.value;
  const doc = S.currentDoc.value;
  const stats = scene?.stats;
  const hidden = S.hiddenLayers.value;
  const maps = S.localMaps.value;
  return (
    <>
      <SectionTitle count={scene?.layers.length ?? ""}>Layers</SectionTitle>
      {scene && scene.layers.length > 0 ? (
        <ul class="list" style={{ maxHeight: "220px" }}>
          {scene.layers.map((layer) => (
            <li>
              <Check checked={!hidden.has(layer.id)} onChange={(v) => setLayerVisible(layer.id, v)} title="Show or hide this layer">
                <span class="grow">{layer.name}</span>
              </Check>
              {layer.locked ? <span class="sub">locked</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p class="empty-note">No map loaded.</p>
      )}
      <p class="hint">Layers come from TrenchBroom and are kept as they are. Creating and editing layers comes later.</p>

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
