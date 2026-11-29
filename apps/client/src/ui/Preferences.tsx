import type { JSX } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import { ACTIONS, actionUsing, keysFor, resetAllKeys, setInfoPos, setKeys, setTabSide, setToolbarAlign, setToolbarPos } from "../app/actions";
import * as S from "../app/store";
import { eventKey, formatChord } from "../keymap";
import { Check, Dialog, Tabs } from "./widgets";

type Page = "layout" | "mouse" | "keyboard";

const TAB_LABELS: Record<S.InspectorTab, string> = { map: "Map", entity: "Entity", face: "Face", room: "Room" };

function setPref<T>(sig: { value: T }, key: string, value: T): void {
  sig.value = value;
  S.persist(key, value);
}

/** File › Preferences (Ctrl+,): layout, mouse and keyboard. */
export function Preferences(props: { onClose: () => void }): JSX.Element {
  const [page, setPage] = useState<Page>("layout");
  return (
    <Dialog title="Preferences" onClose={props.onClose} width={680} buttons={<button type="button" class="btn" onClick={props.onClose}>Close</button>}>
      <Tabs
        label="Preference pages"
        value={page}
        onChange={setPage}
        tabs={[
          { id: "layout", label: "Layout" },
          { id: "mouse", label: "Mouse & Camera" },
          { id: "keyboard", label: "Keyboard" },
        ]}
      />
      {page === "layout" ? <LayoutPage /> : page === "mouse" ? <MousePage /> : <KeyboardPage />}
    </Dialog>
  );
}

function LayoutPage(): JSX.Element {
  const sides = S.tabSide.value;
  return (
    <>
      <div class="group stack">
        <span class="group-title">Toolbar</span>
        <label class="check">
          <input type="radio" name="tb" checked={S.toolbarAlign.value === "center"} onChange={() => setToolbarAlign("center")} />
          Centered (gullymop)
        </label>
        <label class="check">
          <input type="radio" name="tb" checked={S.toolbarAlign.value === "left"} onChange={() => setToolbarAlign("left")} />
          Aligned left (TrenchBroom)
        </label>
        <label class="check">
          <input type="radio" name="tbpos" checked={S.toolbarPos.value === "top"} onChange={() => setToolbarPos("top")} />
          At the top (TrenchBroom)
        </label>
        <label class="check">
          <input type="radio" name="tbpos" checked={S.toolbarPos.value === "bottom"} onChange={() => setToolbarPos("bottom")} />
          At the bottom
        </label>
        <Check checked={S.showToolbar.value} onChange={(v) => setPref(S.showToolbar, "showToolbar", v)}>
          Show the toolbar
        </Check>
      </div>
      <div class="group stack">
        <span class="group-title">Inspector tabs</span>
        <p class="hint">Put each tab in the left or the right dock. All on one side, or some on each, as you like.</p>
        <table class="shortcut-table">
          <tbody>
            {S.TAB_IDS.map((t) => (
              <tr>
                <td>{TAB_LABELS[t]}</td>
                <td>
                  <label class="check">
                    <input type="radio" name={`side-${t}`} checked={sides[t] === "left"} onChange={() => setTabSide(t, "left")} />
                    Left
                  </label>
                </td>
                <td>
                  <label class="check">
                    <input type="radio" name={`side-${t}`} checked={sides[t] === "right"} onChange={() => setTabSide(t, "right")} />
                    Right
                  </label>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div class="row wrap">
          <button type="button" class="btn small" onClick={() => S.TAB_IDS.forEach((t) => setTabSide(t, "left"))}>
            All left
          </button>
          <button type="button" class="btn small" onClick={() => S.TAB_IDS.forEach((t) => setTabSide(t, "right"))}>
            All right (TrenchBroom)
          </button>
        </div>
      </div>
      <div class="group stack">
        <span class="group-title">Map views</span>
        <label class="row">
          Layout
          <select class="field" value={String(S.layout.value)} onChange={(e) => setPref(S.layout, "layout", Number((e.currentTarget as HTMLSelectElement).value) as 1 | 2 | 3 | 4)}>
            <option value="1">One view</option>
            <option value="2">Two views</option>
            <option value="3">Three views</option>
            <option value="4">Four views</option>
          </select>
        </label>
        <Check checked={S.showInfo.value} onChange={(v) => setPref(S.showInfo, "showInfo", v)}>
          Show the info panel (chat, console, issues)
        </Check>
        <Check checked={S.chatInViews.value} onChange={(v) => setPref(S.chatInViews, "chatInViews", v)}>
          Show new chat messages over the views for a few seconds
        </Check>
        <label class="check">
          <input type="radio" name="infopos" checked={S.infoPos.value === "bottom"} onChange={() => setInfoPos("bottom")} />
          Info panel below the views (TrenchBroom)
        </label>
        <label class="check">
          <input type="radio" name="infopos" checked={S.infoPos.value === "top"} onChange={() => setInfoPos("top")} />
          Info panel above the views
        </label>
      </div>
    </>
  );
}

function MousePage(): JSX.Element {
  return (
    <>
      <div class="group stack">
        <span class="group-title">Mouse look</span>
        <label class="row">
          Sensitivity
          <input type="range" min={0.25} max={3} step={0.05} value={S.lookSensitivity.value} onInput={(e) => setPref(S.lookSensitivity, "lookSensitivity", Number((e.currentTarget as HTMLInputElement).value))} />
          <span class="mono">{S.lookSensitivity.value.toFixed(2)}</span>
        </label>
        <Check checked={S.invertLook.value} onChange={(v) => setPref(S.invertLook, "invertLook", v)}>
          Invert up and down
        </Check>
      </div>
      <div class="group stack">
        <span class="group-title">3D camera</span>
        <label class="row">
          Field of view
          <input type="range" min={50} max={130} step={1} value={S.fov.value} onInput={(e) => setPref(S.fov, "fov", Number((e.currentTarget as HTMLInputElement).value))} />
          <span class="mono">{S.fov.value}°</span>
        </label>
        <Check checked={S.wheelTowardCursor.value} onChange={(v) => setPref(S.wheelTowardCursor, "wheelTowardCursor", v)}>
          The wheel moves the camera toward the cursor (instead of straight ahead)
        </Check>
        <p class="hint">Fly speed: turn the wheel while holding the right mouse button in the 3D view.</p>
      </div>
    </>
  );
}

const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta"]);

function chordFromEvent(e: KeyboardEvent): string | null {
  if (MODIFIERS.has(e.key)) return null;
  const key = eventKey(e);
  const names: Record<string, string> = { up: "Up", down: "Down", left: "Left", right: "Right", pgup: "PgUp", pgdown: "PgDown", space: "Space", esc: "Esc", return: "Return", delete: "Delete", backspace: "Backspace" };
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey && key !== "+") parts.push("Shift");
  parts.push(names[key] ?? (key.length === 1 ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1)));
  return parts.join("+");
}

function KeyboardPage(): JSX.Element {
  const [filter, setFilter] = useState("");
  const [recording, setRecording] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  void S.keyOverrides.value;

  useLayoutEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape" && !e.shiftKey) {
        setRecording(null);
        return;
      }
      const chord = chordFromEvent(e);
      if (!chord) return;
      const other = actionUsing(chord, recording);
      setKeys(recording, [chord]);
      setMessage(other ? `${formatChord(chord)} was used by “${other.label}”; it is now unbound there.` : "");
      setRecording(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording]);

  const actions = [...ACTIONS.values()].filter((a) => !filter || a.label.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <div class="row">
        <input class="field" style={{ flex: 1 }} placeholder="Filter commands" value={filter} onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)} aria-label="Filter commands" />
        <button type="button" class="btn small" onClick={() => { resetAllKeys(); setMessage("All shortcuts are back to TrenchBroom's defaults."); }}>
          Reset all
        </button>
      </div>
      {message ? <p class="hint">{message}</p> : null}
      <p class="hint">Click a shortcut, then press the new keys (Esc cancels). W A S D, Q and X fly the 3D camera and are not listed.</p>
      <div style={{ maxHeight: "48vh", overflow: "auto" }}>
        <table class="shortcut-table">
          <tbody>
            {actions.map((a) => {
              const keys = keysFor(a);
              const custom = S.keyOverrides.value[a.id] !== undefined;
              return (
                <tr>
                  <td>{a.label}</td>
                  <td class="keys">
                    <button type="button" class={`btn small${recording === a.id ? " pressed" : ""}`} onClick={() => setRecording(recording === a.id ? null : a.id)}>
                      {recording === a.id ? "Press keys…" : keys.length ? keys.map(formatChord).join(", ") : "—"}
                    </button>
                  </td>
                  <td>
                    {custom ? (
                      <button type="button" class="btn small" title="Back to the default" onClick={() => setKeys(a.id, null)}>
                        Default
                      </button>
                    ) : null}
                    {keys.length ? (
                      <button type="button" class="btn small" title="Remove the shortcut" onClick={() => setKeys(a.id, [])}>
                        Clear
                      </button>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
