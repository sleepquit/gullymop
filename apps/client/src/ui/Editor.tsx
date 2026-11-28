import type { JSX } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { setTabSide, ui } from "../app/actions";
import { openContextMenu } from "./ContextMenu";
import { addEntries, backToLobby, dropEntries, uploadTextures } from "../app/controller";
import * as S from "../app/store";
import { entriesFromFileList } from "../vfs";
import { InfoBar } from "./InfoBar";
import { InfoPanel } from "./InfoPanel";
import { EntityTab } from "./inspector/EntityTab";
import { FaceTab } from "./inspector/FaceTab";
import { MapTab } from "./inspector/MapTab";
import { RoomTab } from "./inspector/RoomTab";
import { MenuBar } from "./MenuBar";
import { StatusBar } from "./StatusBar";
import { Toolbar } from "./Toolbar";
import { ViewArea } from "./ViewArea";
import { Splitter, Tabs } from "./widgets";

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The main window, laid out like TrenchBroom's. */
export function Editor(): JSX.Element {
  const [inspectorWidth, setInspectorWidth] = useState(() => Number(localStorage.getItem("gullymop.inspectorWidth")) || 340);
  const [leftWidth, setLeftWidth] = useState(() => Number(localStorage.getItem("gullymop.leftWidth")) || 300);
  const [infoHeight, setInfoHeight] = useState(() => Number(localStorage.getItem("gullymop.infoHeight")) || 190);
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const textureInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ui.openFolder = () => folderInput.current?.click();
    ui.openFiles = () => filesInput.current?.click();
    ui.uploadTextures = () => textureInput.current?.click();
  }, []);
  useEffect(() => localStorage.setItem("gullymop.inspectorWidth", String(inspectorWidth)), [inspectorWidth]);
  // Files dropped anywhere in the editor (not only on the views) are added, and the
  // browser never navigates away to show a dropped file.
  useEffect(() => {
    const isFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes("Files");
    const over = (e: DragEvent): void => {
      if (isFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent): void => {
      if (e.defaultPrevented || !isFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      void dropEntries(e.dataTransfer);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  useEffect(() => localStorage.setItem("gullymop.infoHeight", String(infoHeight)), [infoHeight]);
  useEffect(() => localStorage.setItem("gullymop.leftWidth", String(leftWidth)), [leftWidth]);

  const dragInspector = useCallback((d: number) => setInspectorWidth((w) => clamp(w - d, 240, 640)), []);
  const dragLeft = useCallback((d: number) => setLeftWidth((w) => clamp(w + d, 240, 640)), []);
  // The divider sits on the views' side of the panel, so dragging toward the panel shrinks it.
  const dragInfo = useCallback((d: number) => setInfoHeight((h) => clamp(h + (S.infoPos.value === "top" ? d : -d), 90, 520)), []);

  const roomName = S.roomInfo.value?.name;
  const title = roomName ? `Gullymop — room “${roomName}”` : S.mapLabel.value ? `Gullymop — ${S.mapLabel.value}` : "Gullymop";
  useEffect(() => {
    document.title = title;
  }, [title]);

  const showInspector = S.showInspector.value;
  const showInfo = S.showInfo.value;
  const sides = S.tabSide.value;
  const hasLeft = showInspector && S.TAB_IDS.some((t) => sides[t] === "left");
  const hasRight = showInspector && S.TAB_IDS.some((t) => sides[t] === "right");
  const columns = [
    ...(hasLeft ? [`${leftWidth}px`, "6px"] : []),
    "minmax(0, 1fr)",
    ...(hasRight ? ["6px", `${inspectorWidth}px`] : []),
  ].join(" ");

  return (
    <div class="editor" style={{ gridTemplateRows: S.toolbarPos.value === "top" ? "auto auto auto minmax(0, 1fr) auto" : "auto auto minmax(0, 1fr) auto auto" }}>
      <div class="titlebar">
        <button type="button" aria-label="Back to lobby" title="Back to lobby" onClick={backToLobby}>
          <span class="window-menu-glyph" />
        </button>
        <div class="title">{title}</div>
        <button
          type="button"
          aria-label="Full screen"
          title="Full screen"
          onClick={() => {
            if (document.fullscreenElement) {
              void document.exitFullscreen();
              return;
            }
            // In full screen the browser can hand over keys it normally keeps (Ctrl+T, Ctrl+Page Up/Down, Esc).
            void document.documentElement.requestFullscreen().then(() => (navigator as Navigator & { keyboard?: { lock?: () => Promise<void> } }).keyboard?.lock?.());
          }}
        >
          <span class="maximize-glyph" />
        </button>
      </div>
      <MenuBar />
      {S.toolbarPos.value === "top" ? S.showToolbar.value ? <Toolbar /> : <div /> : null}
      <div class="workspace" style={{ gridTemplateColumns: columns }}>
        {hasLeft ? <Dock side="left" /> : null}
        {hasLeft ? <Splitter direction="v" onDrag={dragLeft} label="Resize left dock" /> : null}
        {S.infoPos.value === "bottom" ? (
          <div class="viewcol" style={{ gridTemplateRows: showInfo ? `auto minmax(0, 1fr) 6px ${infoHeight}px` : "auto minmax(0, 1fr)" }}>
            <InfoBar />
            <ViewArea />
            {showInfo ? <Splitter direction="h" onDrag={dragInfo} label="Resize info panel" /> : null}
            {showInfo ? <InfoPanel /> : null}
          </div>
        ) : (
          <div class="viewcol" style={{ gridTemplateRows: showInfo ? `${infoHeight}px 6px auto minmax(0, 1fr)` : "auto minmax(0, 1fr)" }}>
            {showInfo ? <InfoPanel /> : null}
            {showInfo ? <Splitter direction="h" onDrag={dragInfo} label="Resize info panel" /> : null}
            <InfoBar />
            <ViewArea />
          </div>
        )}
        {hasRight ? <Splitter direction="v" onDrag={dragInspector} label="Resize inspector" /> : null}
        {hasRight ? <Dock side="right" /> : null}
      </div>
      {S.toolbarPos.value === "bottom" ? S.showToolbar.value ? <Toolbar /> : <div /> : null}
      <StatusBar />

      <input
        ref={folderInput}
        type="file"
        hidden
        // @ts-expect-error: non-standard but widely supported folder picker
        webkitdirectory=""
        onChange={(e) => {
          const input = e.currentTarget as HTMLInputElement;
          if (input.files) void addEntries(entriesFromFileList(input.files));
          input.value = "";
        }}
      />
      <input
        ref={filesInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const input = e.currentTarget as HTMLInputElement;
          if (input.files) void addEntries(entriesFromFileList(input.files));
          input.value = "";
        }}
      />
      <input
        ref={textureInput}
        type="file"
        multiple
        hidden
        accept="image/png,image/jpeg,image/webp,.tga"
        onChange={(e) => {
          const input = e.currentTarget as HTMLInputElement;
          const files = [...(input.files ?? [])].map((file) => ({ file }));
          input.value = "";
          void uploadTextures(files);
        }}
      />
    </div>
  );
}

const TAB_LABELS: Record<S.InspectorTab, string> = { map: "Map", entity: "Entity", face: "Face", room: "Room" };

/**
 * An inspector dock. Tabs live on the right by default (TrenchBroom); each
 * can be moved to the left dock with the arrow button, a right click on the
 * tab, or in Preferences.
 */
function Dock(props: { side: S.DockSide }): JSX.Element {
  const sides = S.tabSide.value;
  const tabs = S.TAB_IDS.filter((t) => sides[t] === props.side);
  const active = props.side === "left" ? S.leftTab : S.inspectorTab;
  const tab = tabs.includes(active.value) ? active.value : tabs[0]!;
  const other: S.DockSide = props.side === "left" ? "right" : "left";
  const arrow = props.side === "left" ? "▸" : "◂";
  return (
    <aside class="dock" aria-label={props.side === "left" ? "Left dock" : "Inspector"}>
      <div class="dock-tabs">
        {props.side === "right" ? (
          <button type="button" class="btn dock-move" title={`Move the ${TAB_LABELS[tab]} tab to the left dock`} aria-label={`Move ${TAB_LABELS[tab]} tab to the left dock`} onClick={() => setTabSide(tab, other)}>
            {arrow}
          </button>
        ) : null}
        <div
          onContextMenu={(e) => {
            const target = (e.target as HTMLElement).closest("[role=tab]") as HTMLElement | null;
            const id = (target?.dataset["tab"] as S.InspectorTab | undefined) ?? tab;
            openContextMenu(e, [
              { label: `Move ${TAB_LABELS[id]} to the left dock`, disabled: props.side === "left", run: () => setTabSide(id, "left") },
              { label: `Move ${TAB_LABELS[id]} to the right dock`, disabled: props.side === "right", run: () => setTabSide(id, "right") },
              { separator: true, label: "" },
              { label: "Preferences…", run: () => (S.dialog.value = "preferences") },
            ]);
          }}
          style={{ flex: 1, minWidth: 0 }}
        >
          <Tabs label={props.side === "left" ? "Left dock" : "Inspector"} value={tab} onChange={(t) => (active.value = t)} tabs={tabs.map((t) => ({ id: t, label: TAB_LABELS[t] }))} />
        </div>
        {props.side === "left" ? (
          <button type="button" class="btn dock-move" title={`Move the ${TAB_LABELS[tab]} tab to the right dock`} aria-label={`Move ${TAB_LABELS[tab]} tab to the right dock`} onClick={() => setTabSide(tab, other)}>
            {arrow}
          </button>
        ) : null}
      </div>
      <div class="dock-body">{tab === "map" ? <MapTab /> : tab === "entity" ? <EntityTab /> : tab === "face" ? <FaceTab /> : <RoomTab />}</div>
    </aside>
  );
}
