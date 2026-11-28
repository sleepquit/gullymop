import type { JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { textures } from "../../app/controller";
import { applyTexture, newBrushTexture } from "../../app/edit";
import * as S from "../../app/store";
import { collectTextureNames } from "../../meshbuild";
import { SectionTitle } from "../widgets";

type Source = "map" | "room" | "folder";

/** One thumbnail; loads its texture on first sight. */
function TextureCell(props: { name: string; current: boolean; onPick: () => void; onApply: () => void }): JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null);
  void S.textureVersion.value;
  useEffect(() => {
    let alive = true;
    const canvas = ref.current!;
    const draw = (): void => {
      if (!alive) return;
      textures.drawThumbnail(props.name, canvas);
    };
    if (!textures.drawThumbnail(props.name, canvas)) {
      const io = new IntersectionObserver((entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        void textures.load([props.name]).then(draw);
      });
      io.observe(canvas);
      return () => {
        alive = false;
        io.disconnect();
      };
    }
    return () => {
      alive = false;
    };
  }, [props.name, S.textureVersion.value]);
  return (
    <button
      type="button"
      class={`cell${props.current ? " current" : ""}`}
      title={`${props.name} — click to make current, double click to apply to the selection`}
      onClick={props.onPick}
      onDblClick={props.onApply}
    >
      <canvas ref={ref} width={64} height={64} />
      <span class="name">{props.name}</span>
    </button>
  );
}

/** TrenchBroom's face inspector; for now the texture browser and the current material. */
export function FaceTab(): JSX.Element {
  void S.textureVersion.value;
  const doc = S.currentDoc.value;
  const inRoom = S.session.value !== undefined;
  const [source, setSource] = useState<Source>("map");
  const [filter, setFilter] = useState("");
  const current = S.currentTexture.value ?? (doc ? newBrushTexture() : undefined);

  const names = useMemo(() => {
    if (source === "map") return doc ? collectTextureNames(doc).sort() : [];
    if (source === "room") return S.roomTextures.value.map(([n]) => n);
    return textures.localNames();
  }, [source, doc, S.roomTextures.value, S.textureVersion.value]);
  const shown = names.filter((n) => !filter || n.toLowerCase().includes(filter.toLowerCase())).slice(0, 400);
  const size = current ? textures.loadedSize(current) : undefined;
  const hasSelection = S.selection.value.brushes.size + S.selection.value.entities.size > 0;

  return (
    <>
      <SectionTitle>Current texture</SectionTitle>
      <div class="row">
        <span class="grow mono" style={{ fontWeight: 600 }}>
          {current ?? "—"}
        </span>
        {size ? <span class="mono muted">{size.placeholder ? "placeholder" : `${size.width} × ${size.height}`}</span> : null}
      </div>
      <div class="row wrap">
        <button type="button" class="btn" disabled={!current || !hasSelection || !S.canEdit.value} onClick={() => current && applyTexture(current)}>
          Apply to selection
        </button>
      </div>
      <p class="hint">New brushes get the current texture. Selecting single faces and aligning textures (offset, scale, rotation) are next on the list.</p>

      <SectionTitle count={names.length}>Texture browser</SectionTitle>
      <div class="row">
        <select class="field" value={source} onChange={(e) => setSource((e.currentTarget as HTMLSelectElement).value as Source)} aria-label="Texture source">
          <option value="map">Used in this map</option>
          {inRoom ? <option value="room">Room uploads</option> : null}
          <option value="folder">My folder</option>
        </select>
        <input class="field" style={{ flex: 1 }} placeholder="Filter" value={filter} onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)} aria-label="Filter textures" />
      </div>
      <div class="browser" style={{ flex: 1 }}>
        {shown.map((n) => (
          <TextureCell
            key={`${source}:${n}`}
            name={n}
            current={n === current}
            onPick={() => (S.currentTexture.value = n)}
            onApply={() => applyTexture(n)}
          />
        ))}
        {shown.length === 0 ? (
          <p class="empty-note" style={{ gridColumn: "1 / -1" }}>
            {source === "folder" ? "No images in your folder yet. Open a game folder (File › Open Game Folder…)." : source === "room" ? "No textures uploaded to this room yet (Room tab)." : "No textures."}
          </p>
        ) : null}
      </div>
      {names.length > shown.length ? <p class="hint">Showing {shown.length} of {names.length}; type to filter.</p> : null}
    </>
  );
}
