import * as Chips from "../app/chatchips";
import type { JSX, RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { setInfoPos, showInfoTab } from "../app/actions";
import { openContextMenu } from "./ContextMenu";
import { canModerate, deleteChat, sendChat, toggleMute, viewer } from "../app/controller";
import * as S from "../app/store";
import { colorFor } from "../session";
import { Tabs } from "./widgets";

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
        ]}
      />
      <div style={{ flex: 1, minHeight: 0, display: "flex", paddingTop: "6px" }}>
        {tab === "chat" ? <Chat /> : tab === "console" ? <Console /> : <Issues />}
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
