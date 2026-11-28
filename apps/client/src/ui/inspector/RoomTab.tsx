import { ReportButton } from "../Lobby";
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { getProperty } from "@gullymop/mapcore";
import { restoreEntities, restorePrimitives, restoreProperties } from "@gullymop/doc";
import { ui } from "../../app/actions";
import * as C from "../../app/controller";
import { applyTexture } from "../../app/edit";
import * as S from "../../app/store";
import type { Selection } from "../../selection";
import { SectionTitle, timeAgo } from "../widgets";

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : word.endsWith("sh") ? "es" : "s"}`;

/** People, room settings, room textures, history and the public-map switch. */
export function RoomTab(): JSX.Element {
  const session = S.session.value;
  if (!session) return <NotInRoom />;
  return (
    <>
      <RoomInfo />
      <People />
      <RoomTextures />
      <History />
      <PublicMap />
    </>
  );
}

function NotInRoom(): JSX.Element {
  const canShare = S.currentDoc.value !== undefined && S.serverConfig.value !== undefined;
  return (
    <>
      <SectionTitle>Room</SectionTitle>
      <p class="hint">
        {S.mode.value === "public"
          ? "You are looking at a public map. It is read only and does not update while you look."
          : "You are looking at a map on your own computer. Nobody else can see it."}
      </p>
      {S.publicView.value ? <PublicBanner /> : null}
      {canShare && (!S.publicView.value || S.licenses.value.find((l) => l.id === S.publicView.value!.map.license)?.download) ? (
        <button type="button" class="btn primary" onClick={() => void C.shareLocal()}>
          {S.publicView.value ? "Start a room with a copy of this map" : "Start a room with this map"}
        </button>
      ) : null}
      <button type="button" class="btn" onClick={C.backToLobby}>
        Back to lobby
      </button>
    </>
  );
}

function PublicBanner(): JSX.Element | null {
  const pv = S.publicView.value;
  if (!pv) return null;
  const license = S.licenses.value.find((l) => l.id === pv.map.license);
  return (
    <div class="group">
      <span class="group-title">{pv.map.name}</span>
      {pv.map.author ? <div>by {pv.map.author}</div> : null}
      <div>
        License:{" "}
        {license?.url ? (
          <a href={license.url} target="_blank" rel="noopener">
            {license.label}
          </a>
        ) : (
          license?.label ?? pv.map.license
        )}
      </div>
      {license?.download ? (
        <a class="btn small" style={{ display: "inline-block", marginTop: "6px", textDecoration: "none" }} href={`/api/public/${pv.map.id}/download`} download>
          Download .map
        </a>
      ) : null}
    </div>
  );
}

function RoomInfo(): JSX.Element {
  const session = S.session.value!;
  const room = S.roomInfo.value ?? session.room;
  return (
    <>
      <SectionTitle end={<button type="button" class="btn" onClick={() => C.backToLobby()}>Leave</button>}>{room.name}</SectionTitle>
      <dl class="kv">
        <dt>You are</dt>
        <dd>{session.role === "editor" ? "editing" : "watching"}</dd>
        <dt>Connection</dt>
        <dd>{S.connection.value || "connecting"}</dd>
        <dt>Editors</dt>
        <dd>
          {room.editors}/{room.maxEditors}
          {room.spectators ? ` · ${room.spectators} watching` : ""}
        </dd>
      </dl>
      <div class="row wrap">
        <button type="button" class="btn" onClick={() => void C.copyRoomLink()}>
          Copy link
        </button>
        <button type="button" class="btn primary" onClick={C.exportMap}>
          Download .map
        </button>
        {C.ownerKeyFor(session.roomId) ? null : <ReportButton id={session.roomId} name={room.name} />}
      </div>
      <p class="hint">
        {room.pinned
          ? "This room is persisted and will not expire. You can still download the .map any time."
          : `Rooms are temporary and expire after ${S.idleDays.value} days without activity. Download the .map often.`}
        {!room.pinned && S.undownloaded.value ? " Nobody has downloaded the latest changes yet." : ""}
      </p>
      {S.isAdmin.value ? (
        <label class="check">
          <input type="checkbox" checked={room.pinned} onChange={(e) => void C.setPersisted((e.currentTarget as HTMLInputElement).checked)} />
          Persist this room (admin: never expires)
        </label>
      ) : null}
    </>
  );
}

function People(): JSX.Element {
  const session = S.session.value!;
  return (
    <>
      <SectionTitle count={S.peers.value.length + 1}>People</SectionTitle>
      <ul class="list">
        <li>
          <span class="swatch" style={{ background: session.user.color }} />
          <span class="grow">{session.user.name} (you)</span>
          <span class="sub">{session.role === "spectator" ? "watching" : "editing"}</span>
        </li>
        {S.peers.value.map((p) => (
          <li class={p.camera ? "clickable" : ""} title={p.camera ? "Click to look where they are" : undefined} onClick={() => p.camera && C.viewer.focusOn(p.camera.position)}>
            <span class="swatch" style={{ background: p.color }} />
            <span class="grow">{p.name}</span>
            {p.selection && p.selection.brushes.length + p.selection.entities.length > 0 ? (
              <span class="sub">{p.selection.brushes.length + p.selection.entities.length} selected</span>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

function RoomTextures(): JSX.Element {
  const list = S.roomTextures.value;
  const editable = S.canEdit.value;
  const replaceInput = useRef<HTMLInputElement>(null);
  const [replaceTarget, setReplaceTarget] = useState<string | undefined>();
  return (
    <>
      <SectionTitle
        count={list.length || ""}
        end={
          <>
            <button type="button" class="btn" disabled={!editable} onClick={() => ui.uploadTextures()}>
              Upload…
            </button>
            <button type="button" class="btn" disabled={!editable} onClick={C.shareMyTextures} title="Upload the textures this map uses from your own folder">
              Share mine
            </button>
          </>
        }
      >
        Room textures
      </SectionTitle>
      {list.length === 0 ? (
        <p class="empty-note">No uploaded textures yet.</p>
      ) : (
        <ul class="list" style={{ maxHeight: "200px" }}>
          {list.map(([name, e]) => (
            <li title={name}>
              <span class="grow mono">{name}</span>
              <span class="sub">
                {e.bytes < 1024 ? `${e.bytes} B` : `${Math.round(e.bytes / 1024)} KB`} · {e.by}
              </span>
              <button type="button" class="btn small" disabled={!editable} title="Put this texture on the selected brushes" onClick={() => applyTexture(name)}>
                Apply
              </button>
              <button
                type="button"
                class="btn small"
                disabled={!editable}
                title="Upload a new image for this texture"
                onClick={() => {
                  setReplaceTarget(name);
                  replaceInput.current?.click();
                }}
              >
                Replace
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={replaceInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,.tga"
        hidden
        onChange={(e) => {
          const input = e.currentTarget as HTMLInputElement;
          const file = input.files?.[0];
          input.value = "";
          if (file && replaceTarget) void C.uploadTextures([{ file, name: replaceTarget }]);
        }}
      />
      <p class="hint">Textures from your own folder stay on your computer; upload them to share. Uploading a file with the same name replaces that texture for everyone.</p>
    </>
  );
}

function History(): JSX.Element {
  const [label, setLabel] = useState("");
  const list = S.checkpoints.value;
  const reviewing = S.reviewing.value;
  return (
    <>
      <SectionTitle count={list.length || ""}>History</SectionTitle>
      <form
        class="row"
        onSubmit={(e) => {
          e.preventDefault();
          void C.saveCheckpoint(label).then((ok) => ok && setLabel(""));
        }}
      >
        <input class="field" style={{ flex: 1 }} maxLength={60} placeholder="Checkpoint name (optional)" value={label} onInput={(e) => setLabel((e.currentTarget as HTMLInputElement).value)} aria-label="Checkpoint name" />
        <button type="submit" class="btn" disabled={!S.canEdit.value}>
          Save
        </button>
      </form>
      {list.length === 0 ? (
        <p class="empty-note">No checkpoints yet. The room also saves one every 10 minutes while something changes.</p>
      ) : (
        <ul class="list" style={{ maxHeight: "180px" }}>
          {list.map((cp) => (
            <li class={`clickable${reviewing?.info.id === cp.id ? " selected" : ""}`} onClick={() => void C.openReview(cp.id)}>
              <span class="grow">{cp.label}</span>
              <span class="sub">
                {timeAgo(cp.at)} · {cp.auto ? "auto" : cp.by}
              </span>
            </li>
          ))}
        </ul>
      )}
      {list.length > 1 ? <Timeline /> : null}
      {reviewing ? <Review /> : null}
      <RecentlyDeleted />
    </>
  );
}

/**
 * Scrubbing through the checkpoints, oldest on the left: each stop opens that
 * checkpoint for review and outlines in the views how the changed things were.
 */
function Timeline(): JSX.Element {
  const oldestFirst = [...S.checkpoints.value].reverse();
  const reviewing = S.reviewing.value;
  const at = reviewing ? oldestFirst.findIndex((c) => c.id === reviewing.info.id) : -1;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pick = (i: number): void => {
    clearTimeout(timer.current);
    const cp = oldestFirst[i];
    if (cp) timer.current = setTimeout(() => void C.openReview(cp.id), 120);
  };
  const shown = oldestFirst[at];
  return (
    <div class="row" style={{ marginTop: "4px" }} title="Drag to step through the checkpoints; the views outline how the changed things were then">
      <span class="sub">Timeline</span>
      <input
        type="range"
        class="grow"
        min={0}
        max={oldestFirst.length - 1}
        step={1}
        value={at >= 0 ? at : oldestFirst.length - 1}
        aria-label="Checkpoint timeline"
        onInput={(e) => pick(Number((e.currentTarget as HTMLInputElement).value))}
      />
      <span class="sub" style={{ minWidth: "5em", textAlign: "right" }}>
        {shown ? timeAgo(shown.at) : "now"}
      </span>
    </div>
  );
}

/** What was deleted lately, by whom, with a way to put each back. */
function RecentlyDeleted(): JSX.Element | null {
  const items = [...S.recentlyDeleted.value].reverse();
  if (items.length === 0) return null;
  return (
    <>
      <SectionTitle count={items.length}>Recently deleted</SectionTitle>
      <ul class="list" style={{ maxHeight: "160px" }}>
        {items.map((d) => (
          <li>
            <span class="grow" title={d.label}>
              {d.label}
            </span>
            <span class="sub">
              {d.by} · {timeAgo(d.at)}
            </span>
            <button type="button" class="btn small" disabled={!S.canEdit.value} title="Put it back where it was" onClick={() => C.restoreDeleted(d)}>
              Restore
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function Review(): JSX.Element | null {
  void S.docTick.value;
  const reviewing = S.reviewing.value;
  const diff = C.reviewDiff();
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(false), 4000);
    return () => clearTimeout(t);
  }, [confirm]);
  if (!reviewing || !diff) return null;
  const old = reviewing.map;
  const can = S.canEdit.value;
  const label = (cls: string): string => cls || "entity";
  const brushSel = (ids: string[]): Selection => ({ entities: new Set(), brushes: new Set(ids) });
  const items: JSX.Element[] = [];
  const Btn = (p: { text: string; title: string; run: () => void; always?: boolean }): JSX.Element => (
    <button type="button" class="btn small" title={p.title} disabled={!p.always && !can} onClick={p.run}>
      {p.text}
    </button>
  );

  for (const e of diff.removed) {
    items.push(
      <li>
        <span class="grow">{label(getProperty(e, "classname") ?? "")} was deleted</span>
        <Btn text="Show" title="Outline where it was" always run={() => C.showHistoryItem(old, { entities: new Set([e.id]), brushes: new Set() })} />
        <Btn text="Restore" title="Bring it back" run={() => C.restoring((d) => restoreEntities(d, [e]))} />
      </li>,
    );
  }
  for (const c of diff.changed) {
    const before = old.entities.find((x) => x.id === c.id);
    const name = label(c.classname);
    if (c.removedPrimitives.length > 0) {
      const ids = c.removedPrimitives.map((p) => p.id);
      items.push(
        <li>
          <span class="grow">
            {name}: {plural(ids.length, "brush")} deleted
          </span>
          <Btn text="Show" title="Outline where they were" always run={() => C.showHistoryItem(old, brushSel(ids))} />
          <Btn text="Restore" title="Bring them back" run={() => C.restoring((d) => restorePrimitives(d, c.id, c.removedPrimitives))} />
        </li>,
      );
    }
    if (c.changedPrimitives.length > 0) {
      const ids = c.changedPrimitives.map((p) => p.id);
      items.push(
        <li>
          <span class="grow">
            {name}: {plural(ids.length, "brush")} changed
          </span>
          <Btn text="Show" title="Outline how they were" always run={() => C.showHistoryItem(old, brushSel(ids))} />
          <Btn text="Revert" title="Put them back the way they were" run={() => C.restoring((d) => restorePrimitives(d, c.id, c.changedPrimitives))} />
        </li>,
      );
    }
    if (c.propsChanged && before) {
      items.push(
        <li>
          <span class="grow">{name}: properties changed</span>
          <Btn text="Revert" title="Put the properties back" run={() => C.restoring((d) => restoreProperties(d, before))} />
        </li>,
      );
    }
    if (c.addedPrimitiveIds.length > 0) {
      items.push(
        <li>
          <span class="grow">
            {name}: {plural(c.addedPrimitiveIds.length, "brush")} added since
          </span>
          <Btn text="Show" title="Select them" always run={() => C.setSelection(brushSel(c.addedPrimitiveIds))} />
        </li>,
      );
    }
  }
  for (const a of diff.added) {
    items.push(
      <li>
        <span class="grow">{label(a.classname)} added since</span>
        <Btn text="Show" title="Select it" always run={() => C.setSelection({ entities: new Set([a.id]), brushes: new Set() })} />
      </li>,
    );
  }

  const people = C.reviewAuthors(diff);
  return (
    <div class="group">
      <span class="group-title">
        “{reviewing.info.label}” · {timeAgo(reviewing.info.at)} · {reviewing.info.auto ? "automatic" : reviewing.info.by}
      </span>
      <ul class="list" style={{ maxHeight: "200px" }}>
        {items.length > 0 ? items : <li class="empty-note">The map is identical to this checkpoint</li>}
      </ul>
      {people.length > 0 ? (
        <>
          <div class="sub" style={{ margin: "6px 0 2px" }}>
            By person
          </div>
          <ul class="list" style={{ maxHeight: "120px" }}>
            {people.map((p) => (
              <li>
                <span class="grow">
                  {p.name} · {plural(p.ids.size, "thing")} changed
                </span>
                <Btn
                  text="Revert"
                  title={`Put back only what ${p.name} changed since this checkpoint (others' work stays)`}
                  run={() => C.revertPerson(p.ids)}
                />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <div class="row wrap" style={{ marginTop: "6px" }}>
        <button
          type="button"
          class={`btn small${confirm ? " danger" : ""}`}
          disabled={!can || C.isEmptyDiff(diff)}
          title="Make the whole map match this checkpoint, including removing things added since. Saves a checkpoint first."
          onClick={() => {
            if (!confirm) setConfirm(true);
            else {
              setConfirm(false);
              void C.restoreEverything();
            }
          }}
        >
          {confirm ? "Click again to confirm" : "Restore all"}
        </button>
        <button type="button" class="btn small" onClick={C.downloadCheckpoint}>
          Download .map
        </button>
        <button type="button" class="btn small" disabled={!can} onClick={() => void C.deleteCheckpoint(reviewing.info.id)}>
          Delete
        </button>
        <button type="button" class="btn small" onClick={C.closeReview}>
          Close
        </button>
      </div>
    </div>
  );
}

function PublicMap(): JSX.Element | null {
  const session = S.session.value!;
  const room = S.roomInfo.value ?? session.room;
  const mayChange = C.ownerKeyFor(session.roomId) !== undefined || S.isAdmin.value;
  const pub = room.publicMap;
  const [on, setOn] = useState(pub !== null);
  const [license, setLicense] = useState(pub?.license ?? "view-only");
  const [author, setAuthor] = useState(pub?.author ?? session.user.name);
  const [tags, setTags] = useState((pub?.tags ?? []).join(", "));
  useEffect(() => {
    setOn(pub !== null);
    setLicense(pub?.license ?? "view-only");
    setAuthor(pub?.author ?? session.user.name);
    setTags((pub?.tags ?? []).join(", "));
  }, [session.roomId, pub?.license, pub?.author, pub !== null, (pub?.tags ?? []).join(",")]);
  const current = S.licenses.value.find((l) => l.id === pub?.license);
  if (!mayChange) {
    return pub ? (
      <>
        <SectionTitle>Public map</SectionTitle>
        <p class="hint">This map is listed in Public maps{current ? ` (${current.label})` : ""}.</p>
      </>
    ) : null;
  }
  return (
    <>
      <SectionTitle>Public map</SectionTitle>
      <p class="hint">Listing the map in Public maps lets anyone view it, and download it if the license allows, even without the room password. Chat, editing and history stay private.</p>
      <label class="check">
        <input type="checkbox" checked={on} onChange={(e) => setOn((e.currentTarget as HTMLInputElement).checked)} />
        List this map in Public maps
      </label>
      <label class="row">
        <span style={{ width: "56px" }}>License</span>
        <select class="field" style={{ flex: 1 }} value={license} disabled={!on} onChange={(e) => setLicense((e.currentTarget as HTMLSelectElement).value)}>
          {S.licenses.value.map((l) => (
            <option value={l.id}>{l.label}</option>
          ))}
        </select>
      </label>
      <label class="row">
        <span style={{ width: "56px" }}>Credit</span>
        <input class="field" style={{ flex: 1 }} maxLength={40} value={author} disabled={!on} onInput={(e) => setAuthor((e.currentTarget as HTMLInputElement).value)} />
      </label>
      <label class="row" title="Up to five short words that help people find the map, separated by commas (deathmatch, speedrun, medieval…)">
        <span style={{ width: "56px" }}>Tags</span>
        <input class="field" style={{ flex: 1 }} maxLength={140} placeholder="deathmatch, medieval" value={tags} disabled={!on} onInput={(e) => setTags((e.currentTarget as HTMLInputElement).value)} />
      </label>
      <div class="row">
        <button type="button" class="btn primary" onClick={() => void C.savePublicMap(on, license, author, tags.split(",").map((t) => t.trim()).filter(Boolean))}>
          Save
        </button>
        {pub ? (
          <button type="button" class="btn" title="Use what your 3D view shows now as the map's picture in Public maps" onClick={() => void C.updatePublicPicture()}>
            Update picture
          </button>
        ) : null}
      </div>
    </>
  );
}
