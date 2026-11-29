import * as Chips from "../app/chatchips";
import type { JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { setInfoPos, showInfoTab } from "../app/actions";
import { openContextMenu } from "./ContextMenu";
import { canModerate, deleteChat, sendChat, toggleMute, viewer } from "../app/controller";
import * as S from "../app/store";
import { colorFor } from "../session";
import { Tabs } from "./widgets";
import { serializeMap } from "@gullymop/mapcore";
import { objectLines, selectionAtLines } from "../linenumbers";
import { setSelection } from "../app/controller";

/** TrenchBroom's info panel (console, issues), plus the room's chat. */
export function InfoPanel(): JSX.Element {
  const inRoom = S.session.value !== undefined;
  const tab = !inRoom && S.infoTab.value === "chat" ? "console" : S.infoTab.value;
  const problems = S.built.value?.problems ?? [];
  return (
    <div
      class="dock"
      style={{ height: "100%" }}
      onContextMenu={(e) => {
        if (!(e.target as HTMLElement).closest(".tabs")) return;
        openContextMenu(e, [
          { label: "Panel below the views (TrenchBroom)", checked: S.infoPos.value === "bottom", run: () => setInfoPos("bottom") },
          { label: "Panel above the views", checked: S.infoPos.value === "top", run: () => setInfoPos("top") },
        ]);
      }}
    >
      <Tabs
        label="Info panel"
        value={tab}
        onChange={(t) => showInfoTab(t)}
        tabs={[
          { id: "chat", label: "Chat", badge: S.unreadChat.value, hidden: !inRoom },
          { id: "console", label: "Console", badge: S.unreadConsole.value },
          { id: "issues", label: `Issues (${problems.length + S.outOfBounds.value.length})` },
          { id: "maptext", label: "Map text" },
        ]}
      />
      <div style={{ flex: 1, minHeight: 0, display: "flex", paddingTop: "6px" }}>
        {tab === "chat" ? <Chat /> : tab === "console" ? <Console /> : tab === "maptext" ? <MapText /> : <Issues />}
      </div>
    </div>
  );
}

function useStickToBottom(dep: unknown): RefObject<HTMLUListElement | null> {
  const ref = useRef<HTMLUListElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [dep]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = (): void => {
      stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
    };
    el.addEventListener("scroll", onScroll);
    return () => el.removeEventListener("scroll", onScroll);
  }, []);
  return ref;
}

function Console(): JSX.Element {
  const entries = S.log.value;
  const ref = useStickToBottom(entries.length);
  useEffect(() => {
    S.unreadConsole.value = 0;
  });
  return (
    <ul class="console" ref={ref} aria-live="polite">
      {entries.length === 0 ? <li>Ready.</li> : null}
      {entries.map((e) => (
        <li class={e.level}>
          <time>{new Date(e.at).toLocaleTimeString()}</time>
          {e.text}
        </li>
      ))}
    </ul>
  );
}

function Issues(): JSX.Element {
  const problems = S.built.value?.problems ?? [];
  const outside = S.outOfBounds.value;
  if (problems.length === 0 && outside.length === 0) {
    return (
      <ul class="console">
        <li>No issues found.</li>
      </ul>
    );
  }
  return (
    <ul class="list" style={{ flex: 1 }}>
      {problems.map((p) => (
        <li class={p.center ? "clickable" : ""} title={p.messages.join("\n")} onClick={() => p.center && viewer.focusOn(p.center)}>
          <span class="grow">
            {p.classname} #{p.entityIndex}, brush {p.primitiveIndex}
          </span>
          <span class="sub">{p.codes.join(", ")}</span>
        </li>
      ))}
      {outside.map((o) => (
        <li class="clickable" title="Outside the map bounds" onClick={() => viewer.focusOn(o.center)}>
          <span class="grow">{o.label}</span>
          <span class="sub">outside map bounds</span>
        </li>
      ))}
    </ul>
  );
}

/** Chat text with shared views and selections as buttons. */
function ChatText(props: { text: string }): JSX.Element {
  return (
    <>
      {Chips.parseChatText(props.text).map((p) =>
        "text" in p ? (
          p.text
        ) : "view" in p ? (
          <button type="button" class="btn small chip" title="Go to this view" onClick={() => Chips.goToView(p.view)}>
            ◎ view
          </button>
        ) : (
          <button type="button" class="btn small chip" title="Select these" onClick={() => Chips.selectShared(p.select)}>
            ▣ {p.select.length} object{p.select.length === 1 ? "" : "s"}
          </button>
        ),
      )}
    </>
  );
}

function Chat(): JSX.Element {
  const messages = S.chat.value;
  const ref = useStickToBottom(messages.length);
  const [text, setText] = useState("");
  useEffect(() => {
    S.unreadChat.value = 0;
  });
  const session = S.session.value;
  const moderator = canModerate();
  return (
    <div class="chat">
      <div class="chat-main">
        <ul class="chat-log" ref={ref} aria-live="polite" style={{ flex: 1 }}>
          {messages.length === 0 ? <li class="sys">No messages yet. Say hello!</li> : null}
          {messages
            .filter((m) => !S.mutedPeople.value.has(m.clientId))
            .map((m) => (
              <li class="chat-line" title={new Date(m.at).toLocaleTimeString()}>
                <span class="who" style={{ color: m.clientId ? darken(colorFor(m.clientId)) : undefined }}>
                  {m.name}
                </span>
                <ChatText text={m.text} />
                {moderator ? (
                  <button type="button" class="btn small chat-delete" title="Delete this message for everyone" aria-label="Delete message" onClick={() => void deleteChat(m.id)}>
                    ×
                  </button>
                ) : null}
              </li>
            ))}
        </ul>
        <form
          class="row"
          onSubmit={(e) => {
            e.preventDefault();
            const t = text.trim();
            if (t && sendChat(t)) setText("");
          }}
        >
          <button type="button" class="btn small" title="Post a button that takes others to your 3D view" onClick={() => Chips.shareView()}>
            Share view
          </button>
          <button type="button" class="btn small" title="Post a button that selects what you have selected" onClick={() => Chips.shareSelection()}>
            Share selection
          </button>
          <label class="row" style={{ flex: 1 }}>
            Say
            <input class="field" style={{ flex: 1 }} maxLength={500} placeholder="Message the room…" autocomplete="off" value={text} onInput={(e) => setText((e.currentTarget as HTMLInputElement).value)} />
          </label>
        </form>
      </div>
      <ul class="list" aria-label="People here">
        {session ? (
          <li>
            <span class="swatch" style={{ background: session.user.color }} />
            <span class="grow">{session.user.name} (you)</span>
          </li>
        ) : null}
        {S.peers.value.map((p) => (
          <li>
            <span class="swatch" style={{ background: p.color }} />
            <span class="grow">{p.name}</span>
            <button
              type="button"
              class="btn small"
              title={S.mutedPeople.value.has(p.clientId) ? "Show their chat messages again" : "Hide their chat messages (just for you)"}
              onClick={() => toggleMute(p.clientId)}
            >
              {S.mutedPeople.value.has(p.clientId) ? "Unmute" : "Mute"}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Name colors are pastel for the 3D views; darken them so they read on the light chat background. */
function darken(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number): number => Math.round(c * 0.55);
  return `rgb(${f((n >> 16) & 255)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

/**
 * The map as .map text (what Download .map gives), read only, with find, so a
 * group name, texture or property can be looked up as in a text editor. It
 * follows edits while it is open. "Select" picks what is at the cursor;
 * "Show selection" scrolls to the selected object.
 */
function MapText(): JSX.Element {
  const doc = S.currentDoc.value;
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  const last = useRef(-1);

  // Rewrite the text a moment after edits stop (big maps take a few milliseconds).
  useEffect(() => {
    if (!doc) return setText("");
    const t = setTimeout(() => setText(serializeMap(doc)), text ? 400 : 0);
    return () => clearTimeout(t);
  }, [doc]);

  const lineHeight = (): number => parseFloat(getComputedStyle(area.current!).lineHeight) || 16;
  const reveal = (start: number, end: number): void => {
    const el = area.current;
    if (!el) return;
    const line = text.slice(0, start).split("\n").length - 1;
    el.focus({ preventScroll: true });
    el.setSelectionRange(start, end);
    el.scrollTop = Math.max(0, line * lineHeight() - el.clientHeight / 3);
  };

  const find = (backwards: boolean): void => {
    const q = query.toLowerCase();
    if (!q) return;
    const hay = text.toLowerCase();
    const from = area.current ? (backwards ? area.current.selectionStart - 1 : area.current.selectionEnd) : 0;
    let at = backwards ? hay.lastIndexOf(q, Math.max(0, from)) : hay.indexOf(q, from);
    if (at < 0 || (backwards && from < 0)) at = backwards ? hay.lastIndexOf(q) : hay.indexOf(q);
    if (at < 0) {
      setStatus("Not found");
      return;
    }
    let count = 0;
    let index = 0;
    for (let i = hay.indexOf(q); i >= 0; i = hay.indexOf(q, i + q.length)) {
      count++;
      if (i === at) index = count;
    }
    last.current = at;
    setStatus(`${index} of ${count}`);
    reveal(at, at + q.length);
  };

  const lineAtCursor = (): number => {
    const el = area.current;
    return el ? text.slice(0, el.selectionStart).split("\n").length : 1;
  };

  const selectHere = (): void => {
    if (!doc) return;
    const sel = selectionAtLines(doc, [lineAtCursor()]);
    if (sel.brushes.size + sel.entities.size === 0) setStatus("Nothing selectable on this line");
    else setSelection(sel);
  };

  const showSelection = (): void => {
    if (!doc) return;
    const sel = S.selection.value;
    const ranges = objectLines(text);
    let line = 0;
    doc.entities.some((e, ei) => {
      if (sel.entities.has(e.id)) line = ranges.entities[ei]?.start ?? 0;
      else {
        const pi = e.primitives.findIndex((p) => sel.brushes.has(p.id));
        if (pi >= 0) line = ranges.primitives[ei]?.[pi]?.start ?? 0;
      }
      return line > 0;
    });
    if (!line) {
      setStatus("Nothing selected");
      return;
    }
    const lines = text.split("\n");
    const start = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
    reveal(start, start + (lines[line - 1]?.length ?? 0));
    setStatus(`Line ${line}`);
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Enter" || e.key === "F3") {
      e.preventDefault();
      find(e.shiftKey);
    } else if (e.key === "f" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      document.getElementById("maptext-find")?.focus();
    }
    e.stopPropagation(); // keep editor shortcuts out of the text
  };

  return (
    <div class="maptext">
      <div class="row">
        <input
          id="maptext-find"
          class="field"
          style={{ flex: 1 }}
          type="search"
          placeholder="Find in the .map text (Enter: next, Shift+Enter: previous)"
          value={query}
          onInput={(e) => {
            setQuery((e.currentTarget as HTMLInputElement).value);
            setStatus("");
          }}
          onKeyDown={onKey}
          aria-label="Find in map text"
        />
        <button type="button" class="btn small" title="Previous (Shift+Enter)" onClick={() => find(true)}>
          ▲
        </button>
        <button type="button" class="btn small" title="Next (Enter)" onClick={() => find(false)}>
          ▼
        </button>
        <span class="sub" style={{ minWidth: "6em" }}>
          {status}
        </span>
        <button type="button" class="btn small" title="Select the brush or entity at the text cursor" onClick={selectHere}>
          Select
        </button>
        <button type="button" class="btn small" title="Scroll to the selected brush or entity" onClick={showSelection}>
          Show selection
        </button>
      </div>
      <textarea class="maptext-body" readOnly spellcheck={false} wrap="off" value={text} ref={area} onKeyDown={onKey} aria-label="Map as .map text (read only)" />
    </div>
  );
}
