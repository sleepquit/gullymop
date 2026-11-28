import type { JSX } from "preact";
import { ACTIONS, MENUS, keysFor, type MenuItem } from "../app/actions";
import * as S from "../app/store";
import { formatChord } from "../keymap";
import { Preferences } from "./Preferences";
import { Dialog } from "./widgets";

const MOUSE: Array<[string, string]> = [
  ["Select", "Left click (Ctrl adds or removes; click empty space to deselect)"],
  ["Select a whole entity", "Double click one of its brushes"],
  ["Paint select", "Ctrl + left drag over objects"],
  ["Move selection", "Left drag a selected object (Alt: up/down in 3D, Shift: one axis)"],
  ["Duplicate and move", "Ctrl + left drag a selected object"],
  ["Draw a brush", "Left drag in empty space with nothing selected"],
  ["Look around (3D)", "Right drag"],
  ["Orbit (3D)", "Alt + right drag around the point you clicked"],
  ["Pan", "Middle drag (2D: right drag too)"],
  ["Move forward / back (3D)", "Wheel"],
  ["Zoom (2D)", "Wheel, at the cursor"],
  ["Fly (3D)", "W A S D, Q up, X down (Shift faster)"],
  ["Fly speed (3D)", "Wheel while holding the right button"],
  ["Grid size", "Ctrl + Alt + wheel"],
];

function flatten(items: MenuItem[]): string[] {
  return items.flatMap((i) => (i === "-" ? [] : typeof i === "string" ? [i] : flatten(i.items)));
}

export function Dialogs(): JSX.Element | null {
  const d = S.dialog.value;
  const close = (): void => {
    S.dialog.value = null;
  };
  if (d === "shortcuts") {
    const inMenus = new Set(MENUS.flatMap((m) => flatten(m.items)));
    const mapControls = [...ACTIONS.values()].filter((a) => !inMenus.has(a.id) && keysFor(a).length);
    return (
      <Dialog title="Keyboard and Mouse" onClose={close} width={720} buttons={<button type="button" class="btn" onClick={close}>Close</button>}>
        <p class="hint">These follow TrenchBroom's defaults, so your hands already know them.</p>
        <table class="shortcut-table">
          <tbody>
            <tr>
              <th colSpan={2}>Mouse</th>
            </tr>
            {MOUSE.map(([what, how]) => (
              <tr>
                <td>{what}</td>
                <td>{how}</td>
              </tr>
            ))}
            <tr>
              <th colSpan={2}>Map views</th>
            </tr>
            {mapControls.map((a) => (
              <tr>
                <td>{a.label}</td>
                <td class="keys">{keysFor(a).map(formatChord).join(", ")}</td>
              </tr>
            ))}
            {MENUS.map((m) => {
              const ids = flatten(m.items).filter((id) => keysFor(ACTIONS.get(id)!).length);
              if (ids.length === 0) return null;
              return (
                <>
                  <tr>
                    <th colSpan={2}>{m.title}</th>
                  </tr>
                  {ids.map((id) => {
                    const a = ACTIONS.get(id)!;
                    return (
                      <tr>
                        <td>{a.label}</td>
                        <td class="keys">{keysFor(a).map(formatChord).join(", ")}</td>
                      </tr>
                    );
                  })}
                </>
              );
            })}
          </tbody>
        </table>
      </Dialog>
    );
  }
  if (d === "preferences") return <Preferences onClose={close} />;
  if (d === "about") {
    return (
      <Dialog title="About Gullymop" onClose={close} buttons={<button type="button" class="btn" onClick={close}>Close</button>}>
        <p>
          <strong>Gullymop</strong> is a browser-based, real-time collaborative map editor for people who build levels in TrenchBroom. The
          <code>.map</code> file is always yours to take away.
        </p>
        <p class="hint">Its layout, controls and shortcuts follow TrenchBroom, which is the editor it is made to sit next to.</p>
      </Dialog>
    );
  }
  return null;
}
