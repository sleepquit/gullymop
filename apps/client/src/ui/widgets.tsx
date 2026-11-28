import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import { formatChord } from "../keymap";
import { action as findAction, keysFor } from "../app/actions";
import * as S from "../app/store";

/** A CDE window frame: rose title bar, raised body. */
export function Window(props: {
  title: string;
  children: ComponentChildren;
  onClose?: () => void;
  buttons?: ComponentChildren;
  style?: Record<string, string | number>;
  labelledBy?: string;
}): JSX.Element {
  const id = props.labelledBy ?? `w-${props.title.replace(/\W+/g, "-")}`;
  return (
    <div class="window" style={props.style} role="dialog" aria-labelledby={id}>
      <div class="titlebar">
        <button type="button" aria-label="Window menu" title="Close" onClick={props.onClose} disabled={!props.onClose}>
          <span class="window-menu-glyph" />
        </button>
        <div class="title" id={id}>
          {props.title}
        </div>
        <span aria-hidden="true" />
      </div>
      <div class="window-body">{props.children}</div>
      {props.buttons ? <div class="window-buttons">{props.buttons}</div> : null}
    </div>
  );
}

export function Dialog(props: { title: string; children: ComponentChildren; onClose: () => void; buttons?: ComponentChildren; width?: number }): JSX.Element {
  // Browsers honor the autofocus attribute only once per page, so focus by hand.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLInputElement>("[data-autofocus]");
    if (!el) return;
    el.focus();
    if (typeof el.select === "function") el.select();
  }, []);
  return (
    <div
      ref={ref}
      class="backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <Window title={props.title} onClose={props.onClose} buttons={props.buttons} style={{ width: `min(${props.width ?? 560}px, 94vw)` }}>
        {props.children}
      </Window>
    </div>
  );
}

/** A button bound to an action from the table: label, shortcut tooltip, enabled and pressed state. */
export function ActionButton(props: { id: string; children?: ComponentChildren; class?: string; label?: string }): JSX.Element {
  const a = findAction(props.id);
  // Read signals the action depends on so the button re-renders.
  void S.docTick.value;
  void S.selection.value;
  void S.canEdit.value;
  const enabled = a.enabled ? a.enabled() : true;
  const checked = a.checked?.() ?? false;
  const first = keysFor(a)[0];
  const keys = first ? ` (${formatChord(first)})` : "";
  return (
    <button
      type="button"
      class={`btn ${props.class ?? ""}${checked ? " pressed" : ""}`}
      title={`${a.label}${keys}${a.hint ? ` — ${a.hint}` : ""}`}
      aria-label={props.label ?? a.label}
      aria-pressed={a.checked ? checked : undefined}
      disabled={!enabled}
      onClick={() => a.run(S.focusedPane.value)}
    >
      {props.children ?? a.label}
    </button>
  );
}

export function Tabs<T extends string>(props: {
  value: T;
  tabs: Array<{ id: T; label: string; badge?: number; hidden?: boolean }>;
  onChange: (id: T) => void;
  label: string;
}): JSX.Element {
  return (
    <div class="tabs" role="tablist" aria-label={props.label}>
      {props.tabs
        .filter((t) => !t.hidden)
        .map((t) => (
          <button
            type="button"
            role="tab"
            data-tab={t.id}
            aria-selected={props.value === t.id}
            class={`tab${props.value === t.id ? " active" : ""}`}
            onClick={() => props.onChange(t.id)}
          >
            {t.label}
            {t.badge ? <span class="badge">{t.badge}</span> : null}
          </button>
        ))}
    </div>
  );
}

export function SectionTitle(props: { children: ComponentChildren; count?: number | string; end?: ComponentChildren }): JSX.Element {
  return (
    <div class="section-title">
      <span>{props.children}</span>
      {props.count !== undefined && props.count !== "" ? <span class="count">({props.count})</span> : null}
      {props.end ? <span class="end">{props.end}</span> : null}
    </div>
  );
}

export function Check(props: { checked: boolean; onChange: (v: boolean) => void; children: ComponentChildren; disabled?: boolean; title?: string }): JSX.Element {
  return (
    <label class="check" title={props.title}>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange((e.currentTarget as HTMLInputElement).checked)}
      />
      {props.children}
    </label>
  );
}

/** A draggable divider; reports the new size of the panel it controls. */
export function Splitter(props: { direction: "v" | "h"; onDrag: (delta: number) => void; label: string }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    let last = 0;
    const move = (e: PointerEvent): void => {
      const pos = props.direction === "v" ? e.clientX : e.clientY;
      props.onDrag(pos - last);
      last = pos;
    };
    const up = (e: PointerEvent): void => {
      el.releasePointerCapture(e.pointerId);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
    };
    const down = (e: PointerEvent): void => {
      last = props.direction === "v" ? e.clientX : e.clientY;
      el.setPointerCapture(e.pointerId);
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    };
    el.addEventListener("pointerdown", down);
    return () => el.removeEventListener("pointerdown", down);
  }, [props.direction, props.onDrag]);
  return <div ref={ref} class={`splitter ${props.direction}`} role="separator" aria-label={props.label} aria-orientation={props.direction === "v" ? "vertical" : "horizontal"} />;
}

export function timeAgo(at: number): string {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}

export function daysFrom(ms: number): string {
  const days = Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000));
  return days <= 1 ? "expires within a day" : `expires in ${days} days`;
}
