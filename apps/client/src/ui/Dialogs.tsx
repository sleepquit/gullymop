import type { JSX } from "preact";
import { ACTIONS, MENUS, keysFor, type MenuItem } from "../app/actions";
import * as S from "../app/store";
import { formatChord } from "../keymap";
import { useState } from "preact/hooks";
import { replaceTexture } from "../app/organize";
import { collectTextureNames } from "../meshbuild";
import { Preferences } from "./Preferences";
import { Dialog } from "./widgets";
import { reportRoom } from "../api";
import * as C from "../app/controller";
import { basename } from "../vfs";
import { classIsSolid, collidersFor, solidByDefault } from "../app/walk";
import { flattenEntityDef, getProperty } from "@gullymop/mapcore";

const MOUSE: Array<[string, string]> = [
  ["Select", "Left click (Ctrl adds or removes; click empty space to deselect)"],
  ["Select a whole entity", "Double click one of its brushes"],
  ["Paint select", "Ctrl + left drag over objects"],
  ["Move selection", "Left drag a selected object (Alt: up/down in 3D, Shift: one axis)"],
  ["Duplicate and move", "Ctrl + left drag a selected object"],
  ["Draw a brush", "Left drag in empty space with nothing selected"],
  ["Extrude a face", "Shift + left drag a face of a selected brush"],
  ["Extrude into a new brush", "Ctrl + Shift + left drag (inward splits the brush)"],
  ["Slide a face along itself", "Alt + Shift + left drag"],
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

function PromptDialog(): JSX.Element | null {
  const p = S.prompt.value;
  const [value, setValue] = useState(p?.value ?? "");
  if (!p) return null;
  const close = (): void => {
    S.prompt.value = null;
  };
  const ok = (): void => {
    p.ok(value);
    close();
  };
  return (
    <Dialog
      title={p.title}
      onClose={close}
      width={380}
      buttons={
        <>
          <button type="button" class="btn" onClick={close}>
            Cancel
          </button>
          <button type="button" class="btn primary" onClick={ok}>
            OK
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ok();
        }}
      >
        <label class="stack">
          {p.label}
          <input class="field" value={value} data-autofocus onInput={(e) => setValue((e.currentTarget as HTMLInputElement).value)} />
        </label>
      </form>
    </Dialog>
  );
}

function ReplaceTextureDialog(props: { onClose: () => void }): JSX.Element {
  const names = S.currentDoc.value ? collectTextureNames(S.currentDoc.value).sort() : [];
  const [from, setFrom] = useState(names[0] ?? "");
  const [to, setTo] = useState(S.currentTexture.value ?? "");
  const [result, setResult] = useState("");
  const scope = S.selection.value.brushes.size + S.selection.value.entities.size > 0 ? "the selection" : "the whole map";
  return (
    <Dialog
      title="Replace Texture"
      onClose={props.onClose}
      width={460}
      buttons={
        <>
          <button type="button" class="btn" onClick={props.onClose}>
            Close
          </button>
          <button
            type="button"
            class="btn primary"
            disabled={!from || !to.trim()}
            onClick={() => {
              const n = replaceTexture(from, to.trim());
              setResult(n ? `Replaced on ${n} face${n === 1 ? "" : "s"}.` : "No faces use that texture here.");
            }}
          >
            Replace
          </button>
        </>
      }
    >
      <p class="hint">Replaces a texture on every face in {scope}.</p>
      <label class="stack">
        Replace
        <select class="field" value={from} onChange={(e) => setFrom((e.currentTarget as HTMLSelectElement).value)}>
          {names.map((n) => (
            <option value={n}>{n}</option>
          ))}
        </select>
      </label>
      <label class="stack">
        With
        <input class="field mono" list="texture-names" value={to} data-autofocus onInput={(e) => setTo((e.currentTarget as HTMLInputElement).value)} />
        <datalist id="texture-names">
          {names.map((n) => (
            <option value={n} />
          ))}
        </datalist>
      </label>
      {result ? <p>{result}</p> : null}
    </Dialog>
  );
}

export function Dialogs(): JSX.Element | null {
  const d = S.dialog.value;
  if (S.prompt.value) return <PromptDialog key={`${S.prompt.value.title}:${S.prompt.value.value}`} />;
  if (S.dropOffer.value) return <DropOfferDialog />;
  const close = (): void => {
    S.dialog.value = null;
  };
  if (d === "walk") return <WalkSettings close={close} />;
  if (d === "shortcuts") {
    const inMenus = new Set(MENUS.flatMap((m) => flatten(m.items)));
    const mapControls = [...ACTIONS.values()].filter((a) => !inMenus.has(a.id) && keysFor(a).length);
    return (
      <Dialog title="Keyboard and Mouse" onClose={close} width={720} buttons={<button type="button" class="btn" onClick={close}>Close</button>}>
        <p class="hint">
          These follow TrenchBroom's defaults, so your hands already know them. Browsers keep a few keys for their tabs (Ctrl+T, Ctrl+Page Up/Down);
          where that matters a second binding is listed first, and in full screen (the button at the right of the title bar) the original keys work too.
          Change any of them in File › Preferences › Keyboard.
        </p>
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
  if (d === "replaceTexture") return <ReplaceTextureDialog onClose={close} />;
  if (d === "report") return <ReportDialog />;
  if (d === "about") {
    return (
      <Dialog title="About gullymop" onClose={close} buttons={<button type="button" class="btn" onClick={close}>Close</button>}>
        <p>
          <strong>gullymop</strong> is a browser-based, real-time collaborative map editor for people who build levels in TrenchBroom. The
          <code>.map</code> file is always yours to take away.
        </p>
        <p class="hint">Its layout, controls and shortcuts follow TrenchBroom, which is the editor it is made to sit next to.</p>
        <p class="hint">
          Free software under the GNU GPL, version 3 or later. Source code:{" "}
          <a href="https://github.com/sleepquit/gullymop" target="_blank" rel="noopener noreferrer">
            github.com/sleepquit/gullymop
          </a>
          . Parts are adapted from TrenchBroom (GPLv3).
        </p>
      </Dialog>
    );
  }
  return null;
}

function ReportDialog(): JSX.Element | null {
  const target = S.reportTarget.value;
  const [reason, setReason] = useState("content");
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | string>("idle");
  if (!target) return null;
  const close = (): void => {
    S.dialog.value = null;
    S.reportTarget.value = null;
  };
  const send = async (): Promise<void> => {
    setState("sending");
    try {
      await reportRoom(target.id, reason, text);
      setState("sent");
    } catch (e) {
      setState(e instanceof Error ? e.message : String(e));
    }
  };
  const sent = state === "sent";
  return (
    <Dialog
      title={`Report “${target.name}”`}
      onClose={close}
      width={420}
      buttons={
        sent ? (
          <button type="button" class="btn primary" onClick={close}>
            Close
          </button>
        ) : (
          <>
            <button type="button" class="btn" onClick={close}>
              Cancel
            </button>
            <button type="button" class="btn primary" disabled={state === "sending"} onClick={() => void send()}>
              Send report
            </button>
          </>
        )
      }
    >
      {sent ? (
        <p>Thanks. The people running this server will have a look.</p>
      ) : (
        <>
          <p class="hint">Reports go to the admins of this server, not to the room's owner.</p>
          <label class="row">
            What is wrong?
            <select class="field" value={reason} onChange={(e) => setReason((e.currentTarget as HTMLSelectElement).value)}>
              <option value="content">Offensive or illegal content</option>
              <option value="harassment">Harassment in chat</option>
              <option value="spam">Spam</option>
              <option value="other">Something else</option>
            </select>
          </label>
          <label class="col" style={{ marginTop: "8px" }}>
            Details (optional)
            <textarea class="field" rows={3} maxLength={500} value={text} data-autofocus onInput={(e) => setText((e.currentTarget as HTMLTextAreaElement).value)} />
          </label>
          {state !== "idle" && state !== "sending" ? <p class="error">{state}</p> : null}
        </>
      )}
    </Dialog>
  );
}

/** After files are dropped in a room: share the textures, and what to do with a map. */
function DropOfferDialog(): JSX.Element | null {
  const offer = S.dropOffer.value;
  const [confirmReplace, setConfirmReplace] = useState(false);
  if (!offer) return null;
  const close = (): void => {
    S.dropOffer.value = null;
  };
  const map = offer.maps[0];
  const used = S.currentDoc.value ? collectTextureNames(S.currentDoc.value).filter((n) => !n.startsWith("__")).length : 0;
  return (
    <Dialog
      title="Files added"
      onClose={close}
      width={440}
      buttons={
        <button type="button" class="btn" onClick={close}>
          Just for me
        </button>
      }
    >
      <p>
        You now see {offer.images > 0 ? "these textures" : "this map's files"} yourself. Others in the room only see what is uploaded.
      </p>
      {offer.images > 0 ? (
        <>
          <p class="sub">Textures</p>
          <div class="row wrap">
            <button type="button" class="btn primary" data-autofocus onClick={() => void C.shareDroppedTextures(false)} title="Upload the dropped textures this map uses">
              Upload the ones this map uses{used ? ` (up to ${used})` : ""}
            </button>
            <button type="button" class="btn" onClick={() => void C.shareDroppedTextures(true)} title="A room holds up to 500 textures and 64 MB">
              Upload all {offer.images}
            </button>
          </div>
        </>
      ) : null}
      {map ? (
        <>
          <p class="sub">Map: {basename(map)}</p>
          {offer.conversion ? (
            <p class="hint">
              It is in {offer.conversion.from} format and this room uses {offer.conversion.to}, so replacing converts it. Shapes, entities and
              textures carry over;{" "}
              {offer.conversion.approximated === 0
                ? "texture alignment converts exactly."
                : `${offer.conversion.approximated} of ${offer.conversion.faces} faces have texture alignment ${offer.conversion.to} cannot express (skewed, or projected along a slanted face) and get the nearest one instead. Those brushes are selected afterwards so you can check them.`}{" "}
              Starting a new room keeps its own format.
            </p>
          ) : null}
          <div class="row wrap">
            <button
              type="button"
              class={`btn${confirmReplace ? " danger" : ""}`}
              title="Make this room's map the dropped one, for everyone. A checkpoint of the current map is saved first, and Ctrl+Z undoes it."
              onClick={() => (confirmReplace ? void C.replaceRoomMap(map) : setConfirmReplace(true))}
            >
              {confirmReplace ? "Click again to replace it for everyone" : "Replace this room's map"}
            </button>
            <button type="button" class="btn" title="Leave this room and start a new one with the dropped map" onClick={() => void C.newRoomFromFile(map)}>
              Start a new room with it
            </button>
          </div>
        </>
      ) : null}
    </Dialog>
  );
}

/**
 * View › Walk Settings: which brushes are solid while walking, for you only.
 * Entity classes in this map can be switched on or off; group name rules
 * (regular expressions, first match wins) override the class.
 */
function WalkSettings(props: { close: () => void }): JSX.Element {
  const doc = S.currentDoc.value;
  const counts = new Map<string, number>();
  const groups: string[] = [];
  for (const e of doc?.entities ?? []) {
    const n = e.primitives.filter((p) => p.kind === "brush").length;
    const isGroup = getProperty(e, "_tb_type") === "_tb_group";
    if (isGroup) groups.push(getProperty(e, "_tb_name") ?? "");
    if (!n || getProperty(e, "_tb_type") === "_tb_layer") continue;
    const cls = isGroup ? "func_group" : (getProperty(e, "classname") ?? "");
    counts.set(cls, (counts.get(cls) ?? 0) + n);
  }
  const classes = [...counts.keys()].sort((a, b) => (a === "worldspawn" ? -1 : b === "worldspawn" ? 1 : a.localeCompare(b)));
  const rules = S.walkGroupRules.value;
  const setRules = (next: Array<{ pattern: string; collide: boolean }>): void => {
    S.walkGroupRules.value = next;
    S.persist("walkGroupRules", next);
  };
  const setClass = (cls: string, solid: boolean | undefined): void => {
    const next = { ...S.walkClassRules.value };
    if (solid === undefined) delete next[cls];
    else next[cls] = solid;
    S.walkClassRules.value = next;
    S.persist("walkClassRules", next);
  };
  const matches = (pattern: string): number | null => {
    try {
      const re = new RegExp(pattern, "i");
      return groups.filter((g) => re.test(g)).length;
    } catch {
      return null;
    }
  };
  const passable = doc ? collidersFor(doc, rules, S.hiddenLayers.value).passable : 0;
  const defs = S.entityDefs.value;
  return (
    <Dialog title="Walk Settings" onClose={props.close} width={560} buttons={<button type="button" class="btn" onClick={props.close}>Close</button>}>
      <p class="hint">
        Which brushes stop you in Walk Mode (Alt+W). These settings are yours only and stay in this browser. Right now {passable} brush
        {passable === 1 ? " is" : "es are"} not solid; hidden layers never are.
      </p>
      <div class="group stack">
        <span class="group-title">Entity classes in this map</span>
        {classes.map((cls) => {
          const own = S.walkClassRules.value[cls];
          const def = defs ? flattenEntityDef(defs, cls) : undefined;
          const usual = solidByDefault(cls, def?.description);
          return (
            <label class="check" key={cls}>
              <input type="checkbox" checked={classIsSolid(cls)} onChange={(e) => setClass(cls, (e.currentTarget as HTMLInputElement).checked)} />
              {cls} <span class="sub">({counts.get(cls)} brush{counts.get(cls) === 1 ? "" : "es"})</span>
              {own !== undefined && own !== usual ? (
                <button type="button" class="btn small" style={{ marginLeft: "6px" }} onClick={() => setClass(cls, undefined)} title={`Usually ${usual ? "solid" : "not solid"}`}>
                  Reset
                </button>
              ) : null}
            </label>
          );
        })}
      </div>
      <div class="group stack">
        <span class="group-title">Group rules (first match wins, over the class)</span>
        {rules.map((r, i) => {
          const n = matches(r.pattern);
          return (
            <div class="row" key={i}>
              <input
                class="field mono"
                style={{ flex: 1 }}
                value={r.pattern}
                placeholder="-nocol$"
                aria-label="Group name pattern"
                onInput={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, pattern: (e.currentTarget as HTMLInputElement).value } : x)))}
              />
              <select class="field" value={r.collide ? "1" : "0"} onChange={(e) => setRules(rules.map((x, j) => (j === i ? { ...x, collide: (e.currentTarget as HTMLSelectElement).value === "1" } : x)))}>
                <option value="0">not solid</option>
                <option value="1">solid</option>
              </select>
              <span class="sub" style={{ minWidth: "6em" }}>
                {n === null ? "bad pattern" : `${n} group${n === 1 ? "" : "s"}`}
              </span>
              <button type="button" class="btn small" aria-label="Remove rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          );
        })}
        <div class="row">
          <button type="button" class="btn small" onClick={() => setRules([...rules, { pattern: "", collide: false }])}>
            Add rule
          </button>
          <span class="hint">Patterns are regular expressions on group names, case ignored: <code>-nocol$</code>, <code>testfloor</code>.</span>
        </div>
      </div>
    </Dialog>
  );
}
