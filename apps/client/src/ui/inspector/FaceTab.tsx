import { UVEditor } from "./UVEditor";
import type { JSX } from "preact";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import { textures } from "../../app/controller";
import { applyTexture, newBrushTexture, step } from "../../app/edit";
import * as F from "../../app/faces";
import { common, faceAttributes, type FaceAttributes } from "@gullymop/mapcore";
import * as S from "../../app/store";
import { collectTextureNames } from "../../meshbuild";
import { SectionTitle, Splitter } from "../widgets";

type Source = "map" | "room" | "folder";

/** One thumbnail; loads its texture on first sight. */
function TextureCell(props: {
  name: string;
  current: boolean;
  onPick: () => void;
  onApply: () => void;
}): JSX.Element {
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
      title={`${props.name} — click to apply to the selection and make it current`}
      onClick={props.onPick}
      onDblClick={props.onApply}
    >
      <canvas ref={ref} width={64} height={64} />
      <span class="name">{props.name}</span>
    </button>
  );
}

const DELTAS: Record<
  keyof FaceAttributes,
  (mod: "normal" | "coarse" | "fine") => number
> = {
  offsetX: (m) => (m === "fine" ? 1 : m === "coarse" ? 2 * step() : step()),
  offsetY: (m) => (m === "fine" ? 1 : m === "coarse" ? 2 * step() : step()),
  scaleX: (m) => (m === "fine" ? 0.01 : m === "coarse" ? 0.25 : 0.1),
  scaleY: (m) => (m === "fine" ? 0.01 : m === "coarse" ? 0.25 : 0.1),
  rotation: (m) => (m === "fine" ? 1 : m === "coarse" ? 90 : 15),
};

const fmt = (v: number | null): string =>
  v === null ? "" : String(Math.round(v * 10000) / 10000);

/** One numeric attribute with TrenchBroom's spin deltas (Shift: coarse, Ctrl: fine). Shows "multi" when faces differ. */
function AttrField(props: {
  label: string;
  field: keyof FaceAttributes;
  value: number | null;
  disabled: boolean;
}): JSX.Element {
  const [text, setText] = useState(fmt(props.value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(fmt(props.value));
  }, [props.value]);
  const mod = (e: MouseEvent | KeyboardEvent): "normal" | "coarse" | "fine" =>
    e.ctrlKey || e.metaKey ? "fine" : e.shiftKey ? "coarse" : "normal";
  const commit = (): void => {
    const v = Number(text);
    if (text.trim() !== "" && Number.isFinite(v) && v !== props.value)
      F.setAttributes({ [props.field]: v });
  };
  return (
    <>
      <label for={`attr-${props.field}`}>{props.label}</label>
      <input
        id={`attr-${props.field}`}
        class="field"
        value={text}
        placeholder={props.value === null ? "multi" : ""}
        disabled={props.disabled}
        onFocus={() => (focused.current = true)}
        onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)}
        onBlur={() => {
          focused.current = false;
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            F.addToAttribute(
              props.field,
              (e.key === "ArrowUp" ? 1 : -1) * DELTAS[props.field](mod(e)),
            );
          }
        }}
      />
      <span class="spin">
        <button
          type="button"
          class="btn"
          aria-label={`Increase ${props.label}`}
          disabled={props.disabled}
          onClick={(e) =>
            F.addToAttribute(props.field, DELTAS[props.field](mod(e)))
          }
        >
          ▲
        </button>
        <button
          type="button"
          class="btn"
          aria-label={`Decrease ${props.label}`}
          disabled={props.disabled}
          onClick={(e) =>
            F.addToAttribute(props.field, -DELTAS[props.field](mod(e)))
          }
        >
          ▼
        </button>
      </span>
    </>
  );
}

function AttributeEditor(): JSX.Element | null {
  void S.docTick.value;
  void S.faceSelection.value;
  void S.selection.value;
  const targets = F.targetFaces();
  if (targets.length === 0) return null;
  const attrs = targets.map((t) => faceAttributes(t.face));
  const pick = (k: keyof FaceAttributes): number | null =>
    common(attrs.map((a) => a[k]));
  const texture = common(targets.map((t) => t.face.texture));
  const locked = !S.canEdit.value;
  return (
    <>
      <SectionTitle count={targets.length}>
        {S.faceSelection.value.size > 0
          ? "Selected faces"
          : "Faces of the selection"}
      </SectionTitle>
      <div class="row">
        <span class="grow mono" style={{ fontWeight: 600 }}>
          {texture ?? "multi"}
        </span>
      </div>
      <UVEditor />
      <div class="attrs">
        <AttrField
          label="X offset"
          field="offsetX"
          value={pick("offsetX")}
          disabled={locked}
        />
        <AttrField
          label="Y offset"
          field="offsetY"
          value={pick("offsetY")}
          disabled={locked}
        />
        <AttrField
          label="X scale"
          field="scaleX"
          value={pick("scaleX")}
          disabled={locked}
        />
        <AttrField
          label="Y scale"
          field="scaleY"
          value={pick("scaleY")}
          disabled={locked}
        />
        <AttrField
          label="Angle"
          field="rotation"
          value={pick("rotation")}
          disabled={locked}
        />
      </div>
      <div class="row wrap">
        <button
          type="button"
          class="btn small"
          disabled={locked}
          title="Reset alignment (Shift+R)"
          onClick={() => F.resetFaces(false)}
        >
          Reset
        </button>
        <button
          type="button"
          class="btn small"
          disabled={locked}
          title="Reset aligned to the face (Alt+Shift+R)"
          onClick={() => F.resetFaces(true)}
        >
          Face align
        </button>
        <button
          type="button"
          class="btn small"
          disabled={locked}
          title="Fit the texture once across each face"
          onClick={() => F.fitFaces()}
        >
          Fit
        </button>
        <button
          type="button"
          class="btn small"
          disabled={locked}
          title="Flip horizontally (Ctrl+F)"
          onClick={() => F.flipFaces(true)}
        >
          Flip ↔
        </button>
        <button
          type="button"
          class="btn small"
          disabled={locked}
          title="Flip vertically (Ctrl+Alt+F)"
          onClick={() => F.flipFaces(false)}
        >
          Flip ↕
        </button>
      </div>
      <p class="hint">
        Arrows move textures and Page Up/Down turn them while faces are selected
        (Shift coarse, Ctrl fine). Alt + click a face copies this texture and
        alignment onto it.
      </p>
    </>
  );
}

/** TrenchBroom's face inspector: face attributes, the current material and the texture browser. */
export function FaceTab(): JSX.Element {
  void S.textureVersion.value;
  const doc = S.currentDoc.value;
  const inRoom = S.session.value !== undefined;
  const [source, setSource] = useState<Source>("map");
  const [filter, setFilter] = useState("");
  // As in TrenchBroom, the face settings and the texture browser share the tab:
  // the settings take at most this much height (drag the bar between them) and
  // scroll inside it, and the browser always gets the rest.
  const [topHeight, setTopHeight] = useState(
    () => Number(localStorage.getItem("gullymop.faceSettingsHeight")) || 360,
  );
  const dragBrowser = useCallback((delta: number) => {
    setTopHeight((h) => {
      const next = Math.max(80, Math.min(1600, h + delta));
      localStorage.setItem("gullymop.faceSettingsHeight", String(next));
      return next;
    });
  }, []);
  const current =
    S.currentTexture.value ?? (doc ? newBrushTexture() : undefined);

  const names = useMemo(() => {
    if (source === "map") return doc ? collectTextureNames(doc).sort() : [];
    if (source === "room") return S.roomTextures.value.map(([n]) => n);
    return textures.localNames();
  }, [source, doc, S.roomTextures.value, S.textureVersion.value]);
  const shown = names
    .filter((n) => !filter || n.toLowerCase().includes(filter.toLowerCase()))
    .slice(0, 400);
  const size = current ? textures.loadedSize(current) : undefined;
  const hasSelection =
    S.selection.value.brushes.size +
      S.selection.value.entities.size +
      S.faceSelection.value.size >
    0;

  return (
    <>
      <div class="face-settings" style={{ maxHeight: `${topHeight}px` }}>
        <AttributeEditor />
        <SectionTitle>Current texture</SectionTitle>
        <div class="row">
          <span class="grow mono" style={{ fontWeight: 600 }}>
            {current ?? "—"}
          </span>
          {size ? (
            <span class="mono muted">
              {size.placeholder
                ? "placeholder"
                : `${size.width} × ${size.height}`}
            </span>
          ) : null}
        </div>
        <div class="row wrap">
          <button
            type="button"
            class="btn"
            disabled={!current || !hasSelection || !S.canEdit.value}
            onClick={() => current && applyTexture(current)}
          >
            Apply to selection
          </button>
        </div>
        <p class="hint">
          New brushes get the current texture. Shift + click selects single
          faces in the 3D view.
        </p>
      </div>
      <Splitter
        direction="h"
        onDrag={dragBrowser}
        label="Resize texture browser"
      />
      <SectionTitle count={names.length}>Texture browser</SectionTitle>
      <div class="row">
        <select
          class="field"
          value={source}
          onChange={(e) =>
            setSource((e.currentTarget as HTMLSelectElement).value as Source)
          }
          aria-label="Texture source"
        >
          <option value="map">Used in this map</option>
          {inRoom ? <option value="room">Room uploads</option> : null}
          <option value="folder">My folder</option>
        </select>
        <input
          class="field"
          style={{ flex: 1 }}
          placeholder="Filter"
          value={filter}
          onInput={(e) =>
            setFilter((e.currentTarget as HTMLInputElement).value)
          }
          aria-label="Filter textures"
        />
      </div>
      <div class="browser" style={{ flex: "1 1 0", minHeight: "160px" }}>
        {shown.map((n) => (
          <TextureCell
            key={`${source}:${n}`}
            name={n}
            current={n === current}
            onPick={() => {
              // As in TrenchBroom, a click applies to the selection (if any) and makes it current.
              S.currentTexture.value = n;
              if (hasSelection && S.canEdit.value) applyTexture(n);
            }}
            onApply={() => applyTexture(n)}
          />
        ))}
        {shown.length === 0 ? (
          <p class="empty-note" style={{ gridColumn: "1 / -1" }}>
            {source === "folder"
              ? "No images in your folder yet. Open a game folder (File › Open Game Folder…)."
              : source === "room"
                ? "No textures uploaded to this room yet (Room tab)."
                : "No textures."}
          </p>
        ) : null}
      </div>
      {names.length > shown.length ? (
        <p class="hint">
          Showing {shown.length} of {names.length}; type to filter.
        </p>
      ) : null}
    </>
  );
}
