import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { MENUS, action, keysFor, type MenuItem } from "../app/actions";
import * as S from "../app/store";
import { formatChord } from "../keymap";

/** Motif-style pull-down menus built from the action table. */
export function MenuBar(): JSX.Element {
  const [open, setOpen] = useState<number | null>(null);
  const ref = useRef<HTMLElement>(null);
  // Menus show live enabled/checked state, so depend on what actions look at.
  void S.selection.value;
  void S.docTick.value;
  void S.canEdit.value;
  void S.mode.value;

  useEffect(() => {
    if (open === null) return;
    const close = (e: Event): void => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      setOpen(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <nav class="menubar" ref={ref} aria-label="Main menu">
      {MENUS.map((m, i) => (
        <div class="menu-root" key={m.title} style={m.title === "Help" ? { marginLeft: "auto" } : undefined}>
          <button
            type="button"
            class={open === i ? "open" : ""}
            aria-haspopup="menu"
            aria-expanded={open === i}
            onMouseDown={(e) => {
              e.preventDefault();
              setOpen(open === i ? null : i);
            }}
            onMouseEnter={() => open !== null && setOpen(i)}
          >
            <u>{m.title[0]}</u>
            {m.title.slice(1)}
          </button>
          {open === i ? <Menu items={m.items} close={() => setOpen(null)} /> : null}
        </div>
      ))}
    </nav>
  );
}

function Menu(props: { items: MenuItem[]; close: () => void }): JSX.Element {
  const [sub, setSub] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // Keep the menu on screen: a menu at the right edge (Help) opens leftwards, a
  // submenu that would run off the right flips to the left, and a long one scrolls.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.transform = "";
    const r = el.getBoundingClientRect();
    const nested = el.parentElement?.closest(".menu") !== null;
    if (r.right > window.innerWidth - 4) {
      if (nested) {
        el.style.left = "auto";
        el.style.right = "100%";
      } else el.style.transform = `translateX(${-(r.right - window.innerWidth + 4)}px)`;
    }
    // Only a menu taller than the window scrolls (scrolling would clip its submenus).
    const box = el.getBoundingClientRect();
    const room = Math.max(120, window.innerHeight - box.top - 8);
    if (box.height > room) {
      el.style.maxHeight = `${room}px`;
      el.style.overflowY = "auto";
    }
  }, []);
  return (
    <div class="menu" role="menu" ref={ref}>
      {props.items.map((item, i) => {
        if (item === "-") return <div class="menu-sep" role="separator" key={`sep${i}`} />;
        if (typeof item !== "string") {
          return (
            <div style={{ position: "relative" }} key={item.title} onMouseEnter={() => setSub(i)} onMouseLeave={() => setSub(null)}>
              <button type="button" class={`menu-item${sub === i ? " open" : ""}`} role="menuitem" aria-haspopup="menu" onClick={() => setSub(i)}>
                <span />
                <span>{item.title}</span>
                <span />
                <span aria-hidden="true">▸</span>
              </button>
              {sub === i ? <Menu items={item.items} close={props.close} /> : null}
            </div>
          );
        }
        const a = action(item);
        const enabled = a.enabled ? a.enabled() : true;
        const checked = a.checked?.();
        return (
          <button
            type="button"
            key={item}
            class="menu-item"
            role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={checked}
            disabled={!enabled}
            title={a.hint}
            onMouseEnter={() => setSub(null)}
            onClick={() => {
              props.close();
              a.run(S.focusedPane.value);
            }}
          >
            <span class={checked === undefined ? "" : `menu-check${checked ? " on" : ""}`} />
            <span>{a.label}</span>
            <span class="keys">{keysFor(a)[0] ? formatChord(keysFor(a)[0]!) : ""}</span>
            <span />
          </button>
        );
      })}
    </div>
  );
}
