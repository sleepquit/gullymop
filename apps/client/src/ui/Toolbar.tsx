import type { JSX } from "preact";
import { action, setToolbarAlign, setToolbarPos } from "../app/actions";
import { setTool } from "../app/tools";
import { openContextMenu } from "./ContextMenu";
import { exportMap } from "../app/controller";
import { setGrid } from "../app/edit";
import * as S from "../app/store";
import { formatChord } from "../keymap";
import { GRID_SIZES } from "../views";
import { ICONS } from "./icons";
import { ActionButton } from "./widgets";

const TOOLS: Array<[id: string, icon: string, key: string]> = [
  ["tool.brush", "brush", "B"],
  ["tool.clip", "clip", "C"],
  ["tool.vertex", "vertex", "V"],
  ["tool.edge", "edge", "E"],
  ["tool.face", "face", "F"],
];
const TRANSFORMS: Array<[id: string, icon: string, key: string]> = [
  ["tool.rotate", "rotate", "R"],
  ["tool.scale", "scale", "T"],
  ["tool.shear", "shear", "G"],
  ["tool.sweep", "sweep", "Y"],
];

function ToolButton(props: { id: string; icon: string; letter: string }): JSX.Element {
  const a = action(props.id);
  const Icon = ICONS[props.icon]!;
  void S.tool.value;
  void S.canEdit.value;
  const on = a.checked?.() ?? false;
  const enabled = a.enabled ? a.enabled() : true;
  const built = props.id !== "tool.sweep";
  return (
    <button
      type="button"
      class={`btn icon${on ? " pressed" : ""}`}
      aria-label={`${a.label} (${props.letter})`}
      aria-pressed={on}
      title={`${a.label} (${props.letter})${a.hint ? ` — ${a.hint}` : ""}${built ? "" : " — not built yet"}`}
      disabled={!enabled && built}
      onClick={() => a.run(S.focusedPane.value)}
      style={built ? undefined : { opacity: 0.55 }}
    >
      <Icon />
      {props.letter}
    </button>
  );
}

export function Toolbar(): JSX.Element {
  const session = S.session.value;
  const align = S.toolbarAlign.value;
  return (
    <div
      class={`toolbar ${align} at-${S.toolbarPos.value}`}
      role="toolbar"
      aria-label="Tools"
      onContextMenu={(e) =>
        openContextMenu(e, [
          { label: "Center the toolbar", checked: align === "center", run: () => setToolbarAlign("center") },
          { label: "Align left (TrenchBroom)", checked: align === "left", run: () => setToolbarAlign("left") },
          { separator: true, label: "" },
          { label: "Toolbar at the top", checked: S.toolbarPos.value === "top", run: () => setToolbarPos("top") },
          { label: "Toolbar at the bottom", checked: S.toolbarPos.value === "bottom", run: () => setToolbarPos("bottom") },
        ])
      }
    >
      {align === "center" ? <div aria-hidden="true" /> : null}
      <div class="tools">
      <div class="toolgroup">
        <button
          type="button"
          class={`btn icon${S.tool.value === null ? " pressed" : ""}`}
          aria-label="Select and move (no tool active)"
          aria-pressed={S.tool.value === null}
          title={`Select, move, draw and extrude: no tool active (${formatChord("Shift+Esc")})`}
          onClick={() => setTool(null)}
        >
          {ICONS["select"]!()}
        </button>
        {TOOLS.map(([id, icon, k]) => (
          <ToolButton id={id} icon={icon} letter={k} />
        ))}
      </div>
      <div class="toolgroup">
        {TRANSFORMS.map(([id, icon, k]) => (
          <ToolButton id={id} icon={icon} letter={k} />
        ))}
      </div>
      <ActionButton id="edit.duplicate">Duplicate</ActionButton>
      <ActionButton id="edit.flipH">Flip ↔</ActionButton>
      <ActionButton id="edit.flipV">Flip ↕</ActionButton>
      <ActionButton id="edit.textureLock">Tex lock</ActionButton>
      <label class="row" title="Grid size (1–9, + and −)">
        Grid
        <select
          class="field"
          value={String(S.grid.value)}
          onChange={(e) => setGrid(Number((e.currentTarget as HTMLSelectElement).value))}
          aria-label="Grid size"
        >
          {GRID_SIZES.map((g) => (
            <option value={String(g)}>{g}</option>
          ))}
        </select>
      </label>
      </div>
      <div class="end">
        {session ? (
          <div class="presence" aria-label="People in this room">
            {S.peers.value.map((p) => (
              <span class="row" title={p.name}>
                <span class="swatch" style={{ background: p.color }} />
                {p.name}
              </span>
            ))}
            <span class="row" title="You">
              <span class="swatch" style={{ background: session.user.color }} />
              {session.user.name} (you)
            </span>
          </div>
        ) : null}
        <button type="button" class="btn primary" onClick={exportMap} disabled={!S.currentDoc.value} title={`Download .map (${formatChord("Ctrl+S")})`}>
          Download .map
        </button>
      </div>
    </div>
  );
}
