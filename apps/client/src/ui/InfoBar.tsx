import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { formatNumber, type Vec3 } from "@gullymop/mapcore";
import { selectionBounds } from "../app/controller";
import { moveSelection } from "../app/edit";
import * as Sh from "../app/shape";
import * as S from "../app/store";
import { refreshToolOverlay, setTool, toolKey, toolTitle } from "../app/tools";
import { formatChord } from "../keymap";

/**
 * TrenchBroom's context-sensitive bar above the map views: what the active
 * tool does, and its options.
 */
export function InfoBar(): JSX.Element {
  const t = S.tool.value;
  void S.selection.value;
  void S.docTick.value;
  return (
    <div class="infobar" role="region" aria-label="Tool options">
      <strong>{t ? toolTitle(t) : "Select"}</strong>
      {t === null ? <MoveOptions /> : null}
      {t === "brush" ? <BrushOptions /> : null}
      {t === "clip" ? <ClipOptions /> : null}
      {t === "vertex" || t === "edge" || t === "face" ? <HandleOptions /> : null}
      {t === "rotate" ? <RotateOptions /> : null}
      {t === "scale" ? <ScaleOptions /> : null}
      {t === "shear" ? <span class="muted">Drag the middle of an edge of the box in a 2D view; the opposite edge stays put.</span> : null}
      {t ? (
        <button type="button" class="btn small end" onClick={() => setTool(null)} title={`Leave the tool (${formatChord("Shift+Esc")})`}>
          Done
        </button>
      ) : null}
    </div>
  );
}

function NumberField(props: { label: string; value: string; onChange: (v: string) => void; width?: number }): JSX.Element {
  return (
    <label class="row">
      {props.label}
      <input class="field mono" style={{ width: `${props.width ?? 64}px` }} value={props.value} onInput={(e) => props.onChange((e.currentTarget as HTMLInputElement).value)} />
    </label>
  );
}

function MoveOptions(): JSX.Element {
  const [d, setD] = useState<[string, string, string]>(["0", "0", "0"]);
  const has = S.selection.value.brushes.size + S.selection.value.entities.size > 0;
  return (
    <>
      <span class="muted">Drag to move · Shift + drag a face to extrude · Shift + click selects faces</span>
      <span class="sep" />
      <span>Move by</span>
      {(["X", "Y", "Z"] as const).map((l, i) => (
        <NumberField label={l} value={d[i]!} width={52} onChange={(v) => setD((old) => old.map((x, j) => (j === i ? v : x)) as [string, string, string])} />
      ))}
      <button
        type="button"
        class="btn small"
        disabled={!has || !S.canEdit.value}
        onClick={() => {
          const v = d.map(Number) as Vec3;
          if (v.every(Number.isFinite)) {
            S.session.value?.undo.stopCapturing();
            moveSelection(v);
          }
        }}
      >
        Apply
      </button>
    </>
  );
}

function BrushOptions(): JSX.Element {
  const n = S.brushPoints.value.length;
  return (
    <>
      <span class="muted">Click on faces in 3D or anywhere in 2D to place points ({n} placed). Enter builds their convex hull; Esc removes the last point.</span>
      <button type="button" class="btn small" disabled={n < 4} onClick={() => toolKey("enter")}>
        Create brush
      </button>
      <button type="button" class="btn small" disabled={n === 0} onClick={() => { S.brushPoints.value = []; refreshToolOverlay(); }}>
        Clear
      </button>
    </>
  );
}

function ClipOptions(): JSX.Element {
  const n = S.clipPoints.value.length;
  const side = S.clipSide.value;
  return (
    <>
      <span class="muted">
        {n === 0 ? "Click two points in a 2D view, or three on faces in 3D." : `${n} point${n === 1 ? "" : "s"} placed; drag them to adjust.`} Green shows what will be kept.
      </span>
      <button type="button" class="btn small" onClick={() => toolKey("toggle")} title={`Toggle clip side (${formatChord("Ctrl+Return")})`}>
        Keep: {side === "both" ? "both halves" : side === "front" ? "one side" : "other side"}
      </button>
      <button type="button" class="btn small primary" disabled={n < 2} onClick={() => toolKey("enter")} title={`Clip (${formatChord("Return")})`}>
        Clip
      </button>
      <button type="button" class="btn small" disabled={n === 0} onClick={() => { S.clipPoints.value = []; refreshToolOverlay(); }}>
        Reset
      </button>
    </>
  );
}

function HandleOptions(): JSX.Element {
  const n = S.handleSelection.value.size;
  const what = S.tool.value === "vertex" ? "corners" : S.tool.value === "edge" ? "edges" : "faces";
  return (
    <>
      <span class="muted">
        Drag a handle to move {what} (snaps to the grid; Alt moves up and down in 3D). Ctrl or Shift + click picks several. {n} selected.
      </span>
      <button type="button" class="btn small" disabled={n === 0} onClick={() => { S.handleSelection.value = new Set(); refreshToolOverlay(); }}>
        Deselect
      </button>
    </>
  );
}

function RotateOptions(): JSX.Element {
  const c = S.toolCenter.value ?? Sh.selectionCenter() ?? [0, 0, 0];
  const [angle, setAngle] = useState(String(S.rotateAngle.value));
  const axis = S.rotateAxis.value;
  const turn = (sign: 1 | -1): void => {
    const a = Number(angle);
    if (!Number.isFinite(a)) return;
    S.rotateAngle.value = a;
    Sh.rotateSelection(axis, sign * a, c);
  };
  return (
    <>
      <span class="muted">Drag in a 2D view (15° steps, Shift for 1°) or:</span>
      <span>Center</span>
      <span class="mono">{c.map((x) => formatNumber(x)).join(" ")}</span>
      <button type="button" class="btn small" onClick={() => { S.toolCenter.value = Sh.selectionCenter(); refreshToolOverlay(); }}>
        Reset center
      </button>
      <span class="sep" />
      <NumberField label="Angle" value={angle} width={48} onChange={setAngle} />
      <label class="row">
        Axis
        <select class="field" value={String(axis)} onChange={(e) => (S.rotateAxis.value = Number((e.currentTarget as HTMLSelectElement).value) as 0 | 1 | 2)}>
          <option value="0">X</option>
          <option value="1">Y</option>
          <option value="2">Z</option>
        </select>
      </label>
      <button type="button" class="btn small" onClick={() => turn(1)} title="Counter-clockwise">
        ⟲
      </button>
      <button type="button" class="btn small" onClick={() => turn(-1)} title="Clockwise">
        ⟳
      </button>
    </>
  );
}

function ScaleOptions(): JSX.Element {
  const b = selectionBounds();
  const size = b ? [0, 1, 2].map((i) => formatNumber(b.max[i]! - b.min[i]!)) : ["", "", ""];
  const [d, setD] = useState<string[]>(size);
  return (
    <>
      <span class="muted">Drag the box handles in a 2D view, or set the size:</span>
      {(["X", "Y", "Z"] as const).map((l, i) => (
        <NumberField label={l} value={d[i] ?? ""} width={56} onChange={(v) => setD((old) => old.map((x, j) => (j === i ? v : x)))} />
      ))}
      <button
        type="button"
        class="btn small"
        disabled={!b}
        onClick={() => {
          if (!b) return;
          const s = d.map(Number);
          if (!s.every((x) => Number.isFinite(x) && x > 0)) return;
          const c = [0, 1, 2].map((i) => (b.min[i]! + b.max[i]!) / 2);
          Sh.scaleSelectionTo({ min: [c[0]! - s[0]! / 2, c[1]! - s[1]! / 2, b.min[2]], max: [c[0]! + s[0]! / 2, c[1]! + s[1]! / 2, b.min[2] + s[2]!] });
        }}
      >
        Apply
      </button>
    </>
  );
}
