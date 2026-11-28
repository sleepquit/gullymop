import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import * as S from "../app/store";
import { formatChord } from "../keymap";

/** One popup menu for the whole app, in the same Motif style as the menu bar. */
export function ContextMenu(): JSX.Element | null {
  const menu = S.contextMenu.value;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useLayoutEffect(() => {
    if (!menu || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    setPos({ x: Math.min(menu.x, innerWidth - r.width - 4), y: Math.min(menu.y, innerHeight - r.height - 4) });
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event): void => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      S.contextMenu.value = null;
    };
    const t = setTimeout(() => {
      window.addEventListener("mousedown", close);
      window.addEventListener("keydown", close);
      window.addEventListener("blur", close);
    });
    return () => {
      clearTimeout(t);
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);
  if (!menu) return null;
  return (
    <div class="menu context-menu" role="menu" ref={ref} style={{ position: "fixed", left: `${pos.x}px`, top: `${pos.y}px` }}>
      {menu.items.map((item, i) =>
        item.separator ? (
          <div class="menu-sep" role="separator" key={i} />
        ) : (
          <button
            type="button"
            key={i}
            class="menu-item"
            role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={item.checked}
            disabled={item.disabled}
            onClick={() => {
              S.contextMenu.value = null;
              item.run?.();
            }}
          >
            <span class={item.checked === undefined ? "" : `menu-check${item.checked ? " on" : ""}`} />
            <span>{item.label}</span>
            <span class="keys">{item.keys ? formatChord(item.keys) : ""}</span>
            <span />
          </button>
        ),
      )}
    </div>
  );
}

export function openContextMenu(e: MouseEvent, items: S.ContextMenuItem[]): void {
  e.preventDefault();
  S.contextMenu.value = { x: e.clientX, y: e.clientY, items };
}
