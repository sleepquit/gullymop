import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { showInfoTab, ui } from "../app/actions";
import { colorFor } from "../session";
import { backToLobby, dropEntries, loadDemo, viewer } from "../app/controller";
import { createPointEntity } from "../app/edit";
import { installMapInput } from "../app/input";
import * as S from "../app/store";
import { PANE_TITLES, paneLayout, type PaneKind } from "../views";

export const ENTITY_DRAG_TYPE = "application/x-gullymop-entity";

/** The map views: the shared canvas behind a grid of pane frames. */
export function ViewArea(): JSX.Element {
  const host = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const paneRefs = useRef(new Map<PaneKind, HTMLDivElement>());
  const [dragging, setDragging] = useState(false);

  const max = S.maximized.value;
  const layout = max
    ? { columns: "1fr", rows: "1fr", cells: [{ kind: max, column: "1", row: "1" }] }
    : paneLayout(S.layout.value, S.cycle.value);
  const focused = S.focusedPane.value;
  const hasMap = S.built.value !== undefined;

  useEffect(() => {
    host.current!.prepend(viewer.el);
    viewer.setGrid(S.grid.value, S.showGrid.value);
    const off = installMapInput(grid.current!);
    return () => {
      off();
      viewer.el.remove();
    };
  }, []);

  useLayoutEffect(() => {
    viewer.setPanes(
      layout.cells.map((c) => ({ kind: c.kind, el: paneRefs.current.get(c.kind)! })).filter((p) => p.el),
    );
    if (!layout.cells.some((c) => c.kind === S.focusedPane.value)) {
      S.focusedPane.value = layout.cells[0]!.kind;
      viewer.focused = S.focusedPane.value;
    }
  });

  // Dropping files loads them; dropping an entity from the browser places it.
  useEffect(() => {
    const el = host.current!;
    let depth = 0;
    const isFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const enter = (e: DragEvent): void => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const leave = (e: DragEvent): void => {
      if (!isFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (e: DragEvent): void => {
      if (isFiles(e) || [...(e.dataTransfer?.types ?? [])].includes(ENTITY_DRAG_TYPE)) e.preventDefault();
    };
    const drop = (e: DragEvent): void => {
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const cls = e.dataTransfer?.getData(ENTITY_DRAG_TYPE);
      if (cls) {
        const pane = viewer.paneAt(e.clientX, e.clientY);
        if (!pane) return;
        const at =
          pane.kind === "3d"
            ? viewer.pickAll("3d", e.clientX, e.clientY)[0]?.point
            : viewer.worldAt2D(pane.kind, e.clientX, e.clientY) ?? undefined;
        createPointEntity(cls, at);
        return;
      }
      if (e.dataTransfer) void dropEntries(e.dataTransfer);
    };
    el.addEventListener("dragenter", enter);
    el.addEventListener("dragleave", leave);
    el.addEventListener("dragover", over);
    el.addEventListener("drop", drop);
    return () => {
      el.removeEventListener("dragenter", enter);
      el.removeEventListener("dragleave", leave);
      el.removeEventListener("dragover", over);
      el.removeEventListener("drop", drop);
    };
  }, []);

  return (
    <div class="views" ref={host}>
      <div class="pane-grid" ref={grid} style={{ gridTemplateColumns: layout.columns, gridTemplateRows: layout.rows }}>
        {layout.cells.map((c) => (
          <div
            key={c.kind}
            class={`pane${focused === c.kind ? " focused" : ""}`}
            style={{ gridColumn: c.column, gridRow: c.row }}
            ref={(el) => {
              if (el) paneRefs.current.set(c.kind, el);
              else paneRefs.current.delete(c.kind);
            }}
            aria-label={`${PANE_TITLES[c.kind]} view`}
          >
            <span class="pane-label">
              {PANE_TITLES[c.kind]}
              {c.kind === "3d" ? "" : ` · grid ${S.grid.value}`}
            </span>
          </div>
        ))}
      </div>
      {!hasMap ? <EmptyView /> : null}
      {S.chatToasts.value.length ? (
        <div class="chat-toasts" aria-live="polite">
          {S.chatToasts.value.map((t) => (
            <div key={t.id} class="chat-toast" onClick={() => showInfoTab("chat")} title="Open the chat">
              <b style={{ color: colorFor(t.clientId) }}>{t.name}</b> {t.text}
            </div>
          ))}
        </div>
      ) : null}
      {dragging ? <div class="drop-overlay">Drop a .map, a game folder or textures to load them</div> : null}
    </div>
  );
}

function EmptyView(): JSX.Element {
  const mode = S.mode.value;
  const joining = mode === "joining" || (mode === "room" && !S.built.value);
  return (
    <div class="empty-view">
      <div class="window card">
        <div class="titlebar">
          <span aria-hidden="true" />
          <div class="title">{joining ? "Loading the room" : "Nothing loaded yet"}</div>
          <span aria-hidden="true" />
        </div>
        <div class="window-body">
          {joining ? (
            <p class="hint">Connecting and fetching the map…</p>
          ) : (
            <>
              <p class="hint">
                Open a game folder (with <code>GameConfig.cfg</code>, <code>.fgd</code> files and textures) or a <code>.map</code> file, or drop
                them anywhere on the views. Nothing leaves your computer until you start a room.
              </p>
              <div class="row wrap">
                <button type="button" class="btn primary" onClick={() => ui.openFolder()}>
                  Open game folder…
                </button>
                <button type="button" class="btn" onClick={() => ui.openFiles()}>
                  Open files…
                </button>
                <button type="button" class="btn" onClick={() => void loadDemo()}>
                  Demo map
                </button>
                <button type="button" class="btn" onClick={backToLobby}>
                  Back to lobby
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
