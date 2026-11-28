import type { JSX } from "preact";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { ui } from "../app/actions";
import { addEntries, backToLobby, uploadTextures } from "../app/controller";
import * as S from "../app/store";
import { entriesFromFileList } from "../vfs";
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
  useEffect(() => localStorage.setItem("gullymop.infoHeight", String(infoHeight)), [infoHeight]);

  const dragInspector = useCallback((d: number) => setInspectorWidth((w) => clamp(w - d, 240, 640)), []);
  const dragInfo = useCallback((d: number) => setInfoHeight((h) => clamp(h - d, 90, 520)), []);

  const roomName = S.roomInfo.value?.name;
  const title = roomName ? `Gullymop — room “${roomName}”` : S.mapLabel.value ? `Gullymop — ${S.mapLabel.value}` : "Gullymop";
  useEffect(() => {
    document.title = title;
  }, [title]);

  const showInspector = S.showInspector.value;
  const showInfo = S.showInfo.value;
  const tab = S.inspectorTab.value;

  return (
    <div class="editor">
      <div class="titlebar">
        <button type="button" aria-label="Back to lobby" title="Back to lobby" onClick={backToLobby}>
          <span class="window-menu-glyph" />
        </button>
        <div class="title">{title}</div>
        <button
          type="button"
          aria-label="Full screen"
          title="Full screen"
          onClick={() => (document.fullscreenElement ? void document.exitFullscreen() : void document.documentElement.requestFullscreen())}
        >
          <span class="maximize-glyph" />
        </button>
      </div>
      <MenuBar />
      {S.showToolbar.value ? <Toolbar /> : <div />}
      <div class="workspace" style={{ gridTemplateColumns: showInspector ? `minmax(0, 1fr) 6px ${inspectorWidth}px` : "minmax(0, 1fr)" }}>
        <div class="viewcol" style={{ gridTemplateRows: showInfo ? `minmax(0, 1fr) 6px ${infoHeight}px` : "minmax(0, 1fr)" }}>
          <ViewArea />
          {showInfo ? <Splitter direction="h" onDrag={dragInfo} label="Resize info panel" /> : null}
          {showInfo ? <InfoPanel /> : null}
        </div>
        {showInspector ? <Splitter direction="v" onDrag={dragInspector} label="Resize inspector" /> : null}
        {showInspector ? (
          <aside class="dock" aria-label="Inspector">
            <Tabs
              label="Inspector"
              value={tab}
              onChange={(t) => (S.inspectorTab.value = t)}
              tabs={[
                { id: "map", label: "Map" },
                { id: "entity", label: "Entity" },
                { id: "face", label: "Face" },
                { id: "room", label: "Room" },
              ]}
            />
            <div class="dock-body">{tab === "map" ? <MapTab /> : tab === "entity" ? <EntityTab /> : tab === "face" ? <FaceTab /> : <RoomTab />}</div>
          </aside>
        ) : null}
      </div>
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
