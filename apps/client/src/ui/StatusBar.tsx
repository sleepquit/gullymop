import type { JSX } from "preact";
import { selectionBounds } from "../app/controller";
import * as S from "../app/store";
import { formatNumber } from "@gullymop/mapcore";

function selectionText(): string {
  const sel = S.selection.value;
  const nb = sel.brushes.size;
  const ne = sel.entities.size;
  if (nb + ne === 0) return "Nothing selected";
  const parts: string[] = [];
  if (nb) parts.push(`${nb} brush${nb === 1 ? "" : "es"}`);
  if (ne) parts.push(`${ne} entit${ne === 1 ? "y" : "ies"}`);
  const b = selectionBounds(sel);
  const size = b ? ` · ${[0, 1, 2].map((i) => formatNumber(b.max[i]! - b.min[i]!)).join(" × ")}` : "";
  return `${parts.join(", ")} selected${size}`;
}

export function StatusBar(): JSX.Element {
  void S.built.value;
  const doc = S.currentDoc.value;
  const room = S.roomInfo.value;
  const notice = S.notice.value;
  const expires = room
    ? room.pinned
      ? "persisted"
      : room.expiresAt === null
        ? "never expires"
        : `expires in ${Math.max(1, Math.ceil((room.expiresAt - Date.now()) / 86_400_000))} d`
    : null;
  return (
    <div class="statusbar" role="status">
      <span class="mono">{selectionText()}</span>
      <span class="mono">
        grid {S.grid.value}
        {S.snapToGrid.value ? " · snap" : " · no snap"}
      </span>
      {doc ? (
        <span class="mono">
          {doc.format === "valve" ? "Valve 220" : "Standard"}
          {S.gameConfig.value ? ` · ${S.gameConfig.value.name}` : ""}
        </span>
      ) : null}
      <span class={`grow notice${notice ? ` ${notice.level}` : ""}`} title={notice?.text}>
        {notice?.text ?? ""}
      </span>
      {S.session.value ? (
        <span>
          {S.session.value.role === "spectator" ? "watching · " : ""}
          {S.peers.value.length + 1} here · {S.connection.value || "connecting"}
        </span>
      ) : (
        <span>{S.mode.value === "public" ? "public map · read only" : doc ? "local · only you can see this" : "no map"}</span>
      )}
      {expires ? <span>{expires}</span> : null}
    </div>
  );
}
