import type { JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { classname, flattenEntityDef, getProperty, isPointEntity, type Entity, type EntityDef, type PropertyDef } from "@gullymop/mapcore";
import { createPointEntity, makeBrushEntity, removeEntityProperty, setEntityProperty } from "../../app/edit";
import * as C from "../../app/controller";
import * as S from "../../app/store";
import { isContainerEntity } from "../../selection";
import { ENTITY_DRAG_TYPE } from "../ViewArea";
import { SectionTitle } from "../widgets";
import { PROTECTED_KEY, formatProtected, isGroup, linkIdOf, protectedKeys } from "../../linked";

/** Whether an entity sits inside a linked group (at any depth). */
function inLinkedGroup(e: Entity): boolean {
  const doc = S.currentDoc.value;
  if (!doc) return false;
  let parent = getProperty(e, "_tb_group");
  for (let depth = 0; parent && depth < 32; depth++) {
    const g = doc.entities.find((x) => isGroup(x) && getProperty(x, "_tb_id") === parent);
    if (!g) return false;
    if (linkIdOf(g)) return true;
    parent = getProperty(g, "_tb_group");
  }
  return false;
}

/** The entity whose properties to show: the selected one, else the worldspawn (as TrenchBroom does). */
function targetEntity(): { entity: Entity; note: string } | null {
  const doc = S.currentDoc.value;
  if (!doc) return null;
  const sel = S.selection.value;
  const picked = doc.entities.filter((e) => sel.entities.has(e.id) && !isContainerEntity(doc, e.id));
  if (picked.length > 0) {
    return { entity: picked[0]!, note: picked.length > 1 ? `${picked.length} entities selected; showing the first.` : "" };
  }
  const world = doc.entities.find((e) => classname(e) === "worldspawn");
  return world ? { entity: world, note: sel.brushes.size > 0 ? "Brushes belong to the world; showing its properties." : "" } : null;
}

function ValueEditor(props: { entity: Entity; prop?: PropertyDef; keyName: string; value: string | undefined; disabled: boolean }): JSX.Element {
  const { entity, prop, keyName, value, disabled } = props;
  const commit = (v: string): void => {
    if (v === (value ?? "")) return;
    setEntityProperty(entity.id, keyName, v);
  };
  if (prop?.type === "flags" && prop.options?.length) {
    // spawnflags and friends: one checkbox per bit, as TrenchBroom's smart flags editor.
    const fallback = prop.options.reduce((sum, o) => sum + (o.defaultOn ? Number(o.value) : 0), 0);
    const bits = value !== undefined && value.trim() !== "" ? Number(value) || 0 : fallback;
    return (
      <div class="flags">
        {prop.options.map((o) => {
          const bit = Number(o.value);
          return (
            <label class="check" title={`${o.label} (${bit})`}>
              <input type="checkbox" disabled={disabled} checked={(bits & bit) !== 0} onChange={(e) => commit(String((e.currentTarget as HTMLInputElement).checked ? bits | bit : bits & ~bit))} />
              {o.label}
            </label>
          );
        })}
      </div>
    );
  }
  if (prop?.type === "color255" || prop?.type === "color1" || keyName === "_color" || keyName === "color") {
    return <ColorValue value={value ?? ""} placeholder={prop?.defaultValue ?? ""} disabled={disabled} label={`Value of ${keyName}`} unit={prop?.type === "color1" ? 1 : prop?.type === "color255" ? 255 : 0} onCommit={commit} />;
  }
  if (prop?.type === "choices" && prop.options?.length) {
    return (
      <select class="field" disabled={disabled} value={value ?? ""} onChange={(e) => commit((e.currentTarget as HTMLSelectElement).value)}>
        {value === undefined ? <option value="">{`(default${prop.defaultValue !== undefined ? `: ${prop.defaultValue}` : ""})`}</option> : null}
        {prop.options.map((o) => (
          <option value={String(o.value)}>
            {o.value} · {o.label}
          </option>
        ))}
      </select>
    );
  }
  return <TextValue value={value ?? ""} placeholder={prop?.defaultValue ?? ""} disabled={disabled} label={`Value of ${keyName}`} onCommit={commit} />;
}

/** A color as text ("r g b") with a picker beside it. `unit` 255 or 1; 0 guesses from the numbers. */
function ColorValue(props: { value: string; placeholder: string; disabled: boolean; label: string; unit: number; onCommit: (v: string) => void }): JSX.Element {
  const shown = props.value || props.placeholder;
  const n = shown.trim().split(/\s+/).map(Number);
  const unit = props.unit || (n.slice(0, 3).some((x) => x > 1) ? 255 : 1);
  const hex =
    n.length >= 3 && n.slice(0, 3).every(Number.isFinite)
      ? `#${n.slice(0, 3).map((x) => Math.max(0, Math.min(255, Math.round((x / unit) * 255))).toString(16).padStart(2, "0")).join("")}`
      : "#ffffff";
  return (
    <div class="row">
      <input
        type="color"
        value={hex}
        disabled={props.disabled}
        aria-label={`Pick ${props.label}`}
        onChange={(e) => {
          const h = (e.currentTarget as HTMLInputElement).value;
          const rgb = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
          const out = unit === 255 ? rgb.map(String) : rgb.map((x) => String(Math.round((x / 255) * 1000) / 1000));
          // Keep a fourth number (brightness) if there was one.
          props.onCommit([...out, ...(n.length > 3 ? [String(n[3])] : [])].join(" "));
        }}
      />
      <TextValue value={props.value} placeholder={props.placeholder} disabled={props.disabled} label={props.label} onCommit={props.onCommit} />
    </div>
  );
}

/** A text field that keeps what you are typing even if someone else edits the map meanwhile. */
function TextValue(props: { value: string; placeholder: string; disabled: boolean; label: string; onCommit: (v: string) => void }): JSX.Element {
  const [text, setText] = useState(props.value);
  const focused = useRef(false);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(props.value);
  }, [props.value]);
  return (
    <input
      class="field"
      type="text"
      value={text}
      placeholder={props.placeholder}
      disabled={props.disabled}
      aria-label={props.label}
      onFocus={() => {
        focused.current = true;
        cancelled.current = false;
      }}
      onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          setText(props.value);
        }
      }}
      onBlur={() => {
        focused.current = false;
        if (!cancelled.current) props.onCommit(text);
      }}
    />
  );
}

export function EntityTab(): JSX.Element {
  void S.docTick.value;
  const target = targetEntity();
  const defs = S.entityDefs.value;
  const canEdit = S.canEdit.value;
  const [newKey, setNewKey] = useState("");
  const [newValue, setNewValue] = useState("");
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<string | undefined>(undefined);

  // Inside a linked group, properties can be protected from the linked copies.
  const linked = target ? inLinkedGroup(target.entity) : false;
  const guarded = new Set(target ? protectedKeys(target.entity) : []);
  const toggleProtected = (key: string): void => {
    if (!target) return;
    const next = new Set(guarded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    if (next.size) setEntityProperty(target.entity.id, PROTECTED_KEY, formatProtected([...next]));
    else removeEntityProperty(target.entity.id, PROTECTED_KEY);
  };

  const def: EntityDef | undefined = target && defs ? flattenEntityDef(defs, classname(target.entity) ?? "") : undefined;
  const shown = target ? target.entity.properties.filter(([k]) => !k.startsWith("_tb_")) : [];
  const shownKeys = new Set(shown.map(([k]) => k));
  const defaults = def ? def.properties.filter((p) => !shownKeys.has(p.name) && !p.readonly) : [];

  const classes = useMemo(() => {
    if (!defs) return [];
    const all = [...defs.values()].filter((d) => d.kind !== "baseclass");
    return all.sort((a, b) => a.classname.localeCompare(b.classname));
  }, [defs]);
  const visible = classes.filter((d) => !filter || d.classname.toLowerCase().includes(filter.toLowerCase()));

  return (
    <>
      <SectionTitle>{target ? `${classname(target.entity) ?? "entity"} · Properties` : "Properties"}</SectionTitle>
      {target ? (
        <>
          {target.note ? <p class="hint">{target.note}</p> : null}
          {def?.description ? <p class="hint">{def.description}</p> : null}
          <table class="props">
            <thead>
              <tr>
                {linked ? <th title="Protected: not changed by, and not passed on to, the linked copies">🛡</th> : null}
                <th>Key</th>
                <th>Value</th>
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {shown.map(([k, v]) => {
                const prop = def?.properties.find((p) => p.name === k);
                return (
                  <tr key={k}>
                    {linked ? (
                      <td>
                        {k !== "classname" ? (
                          <input
                            type="checkbox"
                            checked={guarded.has(k)}
                            disabled={!canEdit}
                            title="Protect this property from the linked copies"
                            aria-label={`Protect ${k}`}
                            onChange={() => toggleProtected(k)}
                          />
                        ) : null}
                      </td>
                    ) : null}
                    <td class="key" title={prop?.title ? `${k} — ${prop.title}` : k}>
                      {k}
                    </td>
                    <td>
                      {k === "classname" ? <span class="mono">{v}</span> : <ValueEditor entity={target.entity} prop={prop} keyName={k} value={v} disabled={!canEdit} />}
                    </td>
                    <td>
                      {k !== "classname" && canEdit ? (
                        <button type="button" class="btn small" title={`Remove ${k}`} aria-label={`Remove ${k}`} onClick={() => removeEntityProperty(target.entity.id, k)}>
                          ×
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
              {defaults.map((p) => (
                <tr key={`d:${p.name}`}>
                  {linked ? <td /> : null}
                  <td class="key default" title={p.title ? `${p.name} — ${p.title} (default)` : `${p.name} (default)`}>
                    {p.name}
                  </td>
                  <td>
                    <ValueEditor entity={target.entity} prop={p} keyName={p.name} value={undefined} disabled={!canEdit} />
                  </td>
                  <td />
                </tr>
              ))}
            </tbody>
          </table>
          {canEdit ? (
            <form
              class="row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newKey.trim()) return;
                setEntityProperty(target.entity.id, newKey, newValue);
                setNewKey("");
                setNewValue("");
              }}
            >
              <input class="field" style={{ width: "38%" }} placeholder="New key" value={newKey} onInput={(e) => setNewKey((e.currentTarget as HTMLInputElement).value)} aria-label="New property key" />
              <input class="field" style={{ flex: 1 }} placeholder="Value" value={newValue} onInput={(e) => setNewValue((e.currentTarget as HTMLInputElement).value)} aria-label="New property value" />
              <button type="submit" class="btn small">
                Add
              </button>
            </form>
          ) : null}
          {defaults.length > 0 ? <p class="hint">Keys in italics are the entity definition's defaults; typing a value sets them.</p> : null}
        </>
      ) : (
        <p class="empty-note">No map loaded.</p>
      )}

      <SectionTitle count={classes.length || ""}>Entity browser</SectionTitle>
      {defs ? (
        <>
          <input class="field" placeholder="Filter classes" value={filter} onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)} aria-label="Filter entity classes" />
          <ul class="list entity-list" style={{ maxHeight: "260px", minHeight: "120px" }}>
            {visible.map((d) => {
              const point = isPointEntity(d);
              const c = d.color ?? [0.6, 0.6, 0.6];
              return (
                <li
                  key={d.classname}
                  class={`clickable${picked === d.classname ? " selected" : ""}`}
                  draggable={point && canEdit}
                  title={d.description ?? d.classname}
                  onClick={() => setPicked(d.classname)}
                  onDblClick={() => (point ? createPointEntity(d.classname) : makeBrushEntity(d.classname))}
                  onDragStart={(e) => e.dataTransfer?.setData(ENTITY_DRAG_TYPE, d.classname)}
                >
                  <ClassIcon classname={d.classname} color={c} />
                  <span class="grow mono">{d.classname}</span>
                  <span class="sub">{point ? "point" : "brush"}</span>
                </li>
              );
            })}
          </ul>
          {picked && C.classThumbnail(picked, 96) ? <img class="entity-preview" src={C.classThumbnail(picked, 96)!} alt={`Model of ${picked}`} width={96} height={96} /> : null}
          {picked ? (
            <div class="row wrap">
              {defs && isPointEntity(flattenEntityDef(defs, picked) ?? ({ kind: "pointclass" } as EntityDef)) ? (
                <button type="button" class="btn" disabled={!canEdit} onClick={() => createPointEntity(picked)}>
                  Place {picked}
                </button>
              ) : (
                <button type="button" class="btn" disabled={!canEdit} onClick={() => makeBrushEntity(picked)}>
                  Make selected brushes a {picked}
                </button>
              )}
            </div>
          ) : null}
          <p class="hint">Drag a point entity into a view to place it there, or double click to place it where the 3D view is looking.</p>
        </>
      ) : (
        <>
          <p class="hint">Open a game folder with an <code>.fgd</code> file to browse entity classes. You can still place an entity by name:</p>
          <form
            class="row"
            onSubmit={(e) => {
              e.preventDefault();
              const input = (e.currentTarget as HTMLFormElement).elements.namedItem("cls") as HTMLInputElement;
              if (input.value.trim()) createPointEntity(input.value.trim());
            }}
          >
            <input name="cls" class="field" style={{ flex: 1 }} placeholder="Class name, e.g. light" aria-label="Entity class name" disabled={!canEdit} />
            <button type="submit" class="btn small" disabled={!canEdit}>
              Place
            </button>
          </form>
        </>
      )}
      {target && getProperty(target.entity, "classname") === "worldspawn" && !canEdit && S.currentDoc.value && !S.session.value ? (
        <p class="hint">This map is only being viewed here. Start a room with it to edit.</p>
      ) : null}
    </>
  );
}

/** The class's model as a small picture when it has one, else its color. */
function ClassIcon(props: { classname: string; color: [number, number, number] }): JSX.Element {
  const thumb = C.classThumbnail(props.classname, 40);
  if (thumb) return <img class="tile swatch model-thumb" src={thumb} alt="" width={20} height={20} />;
  return <span class="tile swatch" style={{ background: `rgb(${props.color.map((x) => Math.round(x * 255)).join(",")})` }} />;
}
