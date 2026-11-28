import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { PublicMapSummary, RoomSummary } from "../api";
import * as C from "../app/controller";
import * as S from "../app/store";
import { daysFrom, timeAgo } from "./widgets";

/** The front page: open rooms, public maps, and creating a room. */
export function Lobby(): JSX.Element {
  const cfg = S.serverConfig.value;
  return (
    <div class="lobby">
      <div class="window">
        <div class="titlebar">
          <span aria-hidden="true" />
          <div class="title">Gullymop — Rooms</div>
          <span aria-hidden="true" />
        </div>
        <header class="lobby-head">
          <div>
            <h1>Gullymop</h1>
            <p class="tagline">Build TrenchBroom maps together, live, in your browser.</p>
          </div>
          <label class="stack" style={{ minWidth: "220px" }}>
            Your name
            <input class="field" type="text" maxLength={32} placeholder="Guest" value={S.userName.value} onInput={(e) => C.setUserName((e.currentTarget as HTMLInputElement).value)} />
          </label>
        </header>
        {S.lobbyMessage.value ? (
          <div class="error-box" role="alert" style={{ margin: "12px 14px 0" }}>
            {S.lobbyMessage.value}
          </div>
        ) : null}
        <div class="lobby-body">
          <section>
            <h2 class="panel-title">
              Open rooms
              <button type="button" class="btn small" onClick={() => void C.refreshRoomList()}>
                Refresh
              </button>
            </h2>
            <RoomList />
            <h2 class="panel-title" style={{ marginTop: "20px" }}>
              Public maps
            </h2>
            <p class="hint">Maps their owners chose to share. They stay up for as long as their room does.</p>
            <PublicList />
          </section>
          <aside class="stack" style={{ gap: "14px" }}>
            {cfg ? <CreateRoom /> : <NoServer />}
            <div class="group">
              <span class="group-title">Just looking?</span>
              <p class="hint">Open the editor to look at a map on your own computer. No room needed, and nothing is uploaded.</p>
              <div class="row wrap">
                <button type="button" class="btn" onClick={C.openViewer}>
                  Open the editor
                </button>
                <button type="button" class="btn" onClick={() => void C.loadDemo()}>
                  Try the demo map
                </button>
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}

function NoServer(): JSX.Element {
  return (
    <div class="group">
      <span class="group-title">No server</span>
      <p class="hint">The room server is not reachable, so only the local editor works right now.</p>
    </div>
  );
}

function RoomList(): JSX.Element {
  const rooms = S.rooms.value;
  if (S.roomsError.value) return <div class="room-empty">{S.roomsError.value}</div>;
  if (!rooms) return <div class="room-empty">Loading rooms…</div>;
  if (rooms.length === 0) return <div class="room-empty">No open rooms yet. Create the first one!</div>;
  return (
    <ul class="room-cards">
      {rooms.map((r) => (
        <RoomCard key={r.id} room={r} />
      ))}
    </ul>
  );
}

function RoomCard(props: { room: RoomSummary }): JSX.Element {
  const room = props.room;
  const full = room.editors >= room.maxEditors;
  const [password, setPassword] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const attention = S.pendingFocusRoom.value === room.id;
  useEffect(() => {
    if (attention) {
      input.current?.focus();
      S.pendingFocusRoom.value = undefined;
    }
  }, [attention]);
  const join = (spectate: boolean): void => void C.joinRoomById(room.id, password || undefined, spectate);
  const meta = [
    `${room.editors}/${room.maxEditors} editing${room.spectators ? ` · ${room.spectators} watching` : ""}`,
    room.format === "valve" ? "Valve 220" : "Standard",
    `active ${timeAgo(room.lastActivity)}`,
    room.expiresAt === null ? "never expires" : daysFrom(room.expiresAt),
  ];
  return (
    <li class={`room-card${attention ? " attention" : ""}`} data-room={room.id}>
      <div class="top">
        <span class="title">{room.name}</span>
        {room.pinned ? <span class="badge-pill">persisted</span> : null}
        {room.hasPassword ? <span class="badge-pill">password</span> : null}
        {room.undownloaded && room.expiresAt !== null && room.expiresAt - Date.now() < 2 * 86_400_000 ? (
          <span class="badge-pill warn" title="Changes were made since anyone last downloaded this map, and the room expires soon. Open it and download the .map to keep them.">
            not downloaded
          </span>
        ) : null}
      </div>
      <span class="meta">{meta.join(" · ")}</span>
      <div class="row">
        {room.hasPassword ? (
          <input
            ref={input}
            class="field"
            style={{ flex: 1 }}
            type="password"
            placeholder="Password"
            autocomplete="off"
            aria-label={`Password for ${room.name}`}
            value={password}
            onInput={(e) => setPassword((e.currentTarget as HTMLInputElement).value)}
            onKeyDown={(e) => e.key === "Enter" && join(full)}
          />
        ) : null}
        <button type="button" class="btn primary small" onClick={() => join(full)}>
          {full ? "Join as spectator" : "Join"}
        </button>
        {!full ? (
          <button type="button" class="btn small" title="Look around without taking an editor seat" onClick={() => join(true)}>
            Watch
          </button>
        ) : null}
        <ReportButton id={room.id} name={room.name} />
      </div>
    </li>
  );
}

function PublicList(): JSX.Element {
  const maps = S.publicMaps.value;
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"recent" | "new" | "name" | "size">("recent");
  const [tag, setTag] = useState("");
  if (!maps) return <div class="room-empty">Loading…</div>;
  if (maps.length === 0) return <div class="room-empty">No public maps yet.</div>;
  const q = query.trim().toLowerCase();
  const allTags = [...new Set(maps.flatMap((m) => m.tags ?? []))].sort();
  const shown = maps
    .filter((m) => !q || m.name.toLowerCase().includes(q) || m.author.toLowerCase().includes(q) || (m.tags ?? []).some((t) => t.includes(q)))
    .filter((m) => !tag || (m.tags ?? []).includes(tag))
    .sort(
      (a, b) =>
        // Featured maps stay on top whatever the order.
        Number(b.featured ?? false) - Number(a.featured ?? false) ||
        (sort === "name" ? a.name.localeCompare(b.name) : sort === "size" ? b.brushes - a.brushes : sort === "new" ? b.publishedAt - a.publishedAt : b.lastActivity - a.lastActivity),
    );
  return (
    <>
      <div class="row public-tools">
        <input class="field" style={{ flex: 1 }} placeholder="Search by name or author" value={query} onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)} aria-label="Search public maps" />
        <select class="field" value={sort} onChange={(e) => setSort((e.currentTarget as HTMLSelectElement).value as typeof sort)} aria-label="Sort public maps">
          <option value="recent">Recently active</option>
          <option value="new">Newest</option>
          <option value="name">Name</option>
          <option value="size">Biggest</option>
        </select>
        {allTags.length > 0 ? (
          <select class="field" value={tag} onChange={(e) => setTag((e.currentTarget as HTMLSelectElement).value)} aria-label="Show maps with this tag">
            <option value="">All tags</option>
            {allTags.map((t) => (
              <option value={t}>{t}</option>
            ))}
          </select>
        ) : null}
      </div>
      {shown.length === 0 ? <div class="room-empty">No public maps match.</div> : null}
      <ul class="room-cards">
        {shown.map((m) => (
          <PublicCard key={m.id} map={m} />
        ))}
      </ul>
    </>
  );
}

function PublicCard(props: { map: PublicMapSummary }): JSX.Element {
  const m = props.map;
  const license = S.licenses.value.find((l) => l.id === m.license);
  const meta = [
    m.author ? `by ${m.author}` : "",
    m.format === "valve" ? "Valve 220" : "Standard",
    `${m.brushes} brushes, ${m.entities} entities${m.textures ? `, ${m.textures} textures` : ""}`,
    `active ${timeAgo(m.lastActivity)}`,
    m.expiresAt === null ? "never expires" : daysFrom(m.expiresAt),
  ].filter(Boolean);
  return (
    <li class="room-card">
      {m.thumb ? <img class="map-thumb" src={`/api/public/${m.id}/thumbnail/${m.thumb}`} alt={`Picture of ${m.name}`} loading="lazy" /> : null}
      <div class="top">
        <span class="title">{m.name}</span>
        {m.featured ? <span class="badge-pill featured" title="Chosen by the people running this server">featured</span> : null}
        <span class="badge-pill">{license?.label ?? m.license}</span>
      </div>
      <span class="meta">{meta.join(" · ")}</span>
      {m.tags?.length ? (
        <div class="tag-row">
          {m.tags.map((t) => (
            <span class="badge-pill tag">{t}</span>
          ))}
        </div>
      ) : null}
      <div class="row">
        <button type="button" class="btn primary small" title="Look around the map right now, read only" onClick={() => void C.viewPublicMap(m.id)}>
          View
        </button>
        {license?.download ? (
          <a class="btn small" style={{ textDecoration: "none" }} href={`/api/public/${m.id}/download`} download>
            Download .map
          </a>
        ) : null}
        <button
          type="button"
          class="btn small"
          disabled={m.hasPassword}
          title={m.hasPassword ? "This room needs a password; find it in Open rooms" : "Join the room that is building this map"}
          onClick={() => void C.joinRoomById(m.id, undefined)}
        >
          Join room
        </button>
        <ReportButton id={m.id} name={m.name} />
      </div>
    </li>
  );
}

function CreateRoom(): JSX.Element {
  const cfg = S.serverConfig.value!;
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [max, setMax] = useState(4);
  const [listed, setListed] = useState(true);
  const [start, setStart] = useState<"starter" | "file">("starter");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <form
      class="group stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        S.lobbyMessage.value = "";
        try {
          let mapText: string | undefined;
          if (start === "file") {
            const file = fileRef.current?.files?.[0];
            if (!file) throw new Error("Choose a .map file to start from, or pick the blank starter map.");
            mapText = await file.text();
          }
          await C.startRoom({
            name,
            password,
            ...(max > 0 ? { maxEditors: max } : {}),
            ...(cfg.allowUnlisted && !listed ? { listed: false } : {}),
            ...(mapText ? { mapText } : {}),
          });
        } catch (err) {
          S.lobbyMessage.value = C.errorText(err);
        } finally {
          setBusy(false);
        }
      }}
    >
      <span class="group-title">Create a room</span>
      <input class="field" type="text" maxLength={60} placeholder="Room name" aria-label="Room name" value={name} onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)} />
      <input
        class="field"
        type="password"
        placeholder="Password (optional)"
        aria-label="Room password (optional)"
        autocomplete="new-password"
        value={password}
        onInput={(e) => setPassword((e.currentTarget as HTMLInputElement).value)}
      />
      <label class="row" style={{ justifyContent: "space-between" }}>
        Editors at once
        <input class="field" type="number" min={1} max={cfg.maxEditorsLimit} style={{ width: "70px" }} value={max} onInput={(e) => setMax(Number((e.currentTarget as HTMLInputElement).value))} />
      </label>
      {cfg.allowUnlisted ? (
        <label class="check">
          <input type="checkbox" checked={listed} onChange={(e) => setListed((e.currentTarget as HTMLInputElement).checked)} />
          Listed in the room list
        </label>
      ) : null}
      <label class="row" style={{ justifyContent: "space-between" }}>
        Start from
        <select class="field" style={{ flex: 1 }} value={start} onChange={(e) => setStart((e.currentTarget as HTMLSelectElement).value as "starter" | "file")}>
          <option value="starter">A blank starter map</option>
          <option value="file">A .map file…</option>
        </select>
      </label>
      {start === "file" ? <input ref={fileRef} type="file" accept=".map,text/plain" aria-label=".map file to start from" /> : null}
      <button type="submit" class="btn primary" disabled={busy}>
        {busy ? "Creating…" : "Create room"}
      </button>
      <p class="hint">
        Rooms are temporary: they expire after {S.idleDays.value} day{S.idleDays.value === 1 ? "" : "s"} without activity. Download your <code>.map</code> often.
      </p>
    </form>
  );
}

/** Opens the Report dialog for a room or public map. */
export function ReportButton(props: { id: string; name: string }): JSX.Element {
  return (
    <button
      type="button"
      class="btn small report"
      title="Tell the people running this server about a problem with this room"
      onClick={() => {
        S.reportTarget.value = { id: props.id, name: props.name };
        S.dialog.value = "report";
      }}
    >
      Report
    </button>
  );
}
