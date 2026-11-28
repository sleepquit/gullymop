import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/600.css";
import "./ui/theme.css";
import {
  ApiError,
  adminDeleteRoom,
  adminDismissReport,
  adminReports,
  adminLogin,
  adminLogout,
  adminMe,
  adminFeature,
  adminPin,
  adminRooms,
  setPublicMap,
  type Report,
  type RoomSummary,
} from "./api";

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Array<string | Node>
): HTMLElementTagNameMap[K] => {
  const { class: cls, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (cls) node.className = cls;
  node.append(...children);
  return node;
};

const errorText = (e: unknown): string => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

function when(ms: number | null): string {
  if (ms === null) return "never";
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  const text = abs < 3_600_000 ? `${Math.round(abs / 60_000)} min` : abs < 86_400_000 ? `${Math.round(abs / 3_600_000)} h` : `${Math.round(abs / 86_400_000)} d`;
  return diff >= 0 ? `in ${text}` : `${text} ago`;
}

export function mountAdmin(): void {
  document.title = "Gullymop admin";
  const app = document.getElementById("app")!;
  app.className = "admin";
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  let pendingDelete: string | undefined;

  function showLogin(message = ""): void {
    clearInterval(refreshTimer);
    const user = el("input", { type: "text", autocomplete: "username", placeholder: "Username" });
    const pass = el("input", { type: "password", autocomplete: "current-password", placeholder: "Password" });
    const note = el("div", { class: "msg error" }, message);
    note.hidden = message === "";
    const form = el("form", { class: "login" }, el("h1", {}, "Admin sign in"), user, pass, el("button", { type: "submit", class: "primary" }, "Sign in"), note);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await adminLogin(user.value, pass.value);
        await showDashboard();
      } catch (err) {
        note.textContent = errorText(err);
        note.hidden = false;
        pass.value = "";
      }
    });
    app.replaceChildren(form);
    user.focus();
  }

  async function showDashboard(): Promise<void> {
    let me: string;
    try {
      me = (await adminMe()).username;
    } catch {
      showLogin();
      return;
    }
    const body = el("tbody");
    const status = el("div", { class: "hint" });
    const reportBody = el("tbody");
    const reportBox = el("div", {});

    function reportRow(r: Report, rooms: RoomSummary[]): HTMLTableRowElement {
      const exists = rooms.some((x) => x.id === r.roomId);
      const dismiss = el("button", { class: "small", title: "Remove this report from the list" }, "Dismiss");
      dismiss.addEventListener("click", async () => {
        try {
          await adminDismissReport(r.id);
        } catch (e) {
          status.textContent = errorText(e);
        }
        await load();
      });
      const name = exists ? el("a", { href: `/#room=${r.roomId}`, target: "_blank", rel: "noopener" }, r.roomName) : el("span", {}, `${r.roomName} (gone)`);
      return el(
        "tr",
        {},
        el("td", {}, name),
        el("td", {}, r.reason),
        el("td", {}, r.text || "–"),
        el("td", {}, when(r.at)),
        el("td", { title: "Reports from the same address share this code" }, r.from),
        el("td", {}, dismiss),
      );
    }

    reportBox.append(
      el("h2", {}, "Reports"),
      el("table", {}, el("thead", {}, el("tr", {}, ...["Room", "Reason", "Details", "When", "From", ""].map((h) => el("th", {}, h)))), reportBody),
      el("p", { class: "hint" }, "Open the room to look, then delete it below or dismiss the report."),
    );

    async function load(): Promise<void> {
      try {
        const [{ rooms }, { reports }] = await Promise.all([adminRooms(), adminReports()]);
        reportBody.replaceChildren(...reports.map((r) => reportRow(r, rooms)));
        reportBox.hidden = reports.length === 0;
        body.replaceChildren(...rooms.map(row));
        status.textContent = `${rooms.length} room${rooms.length === 1 ? "" : "s"}`;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) showLogin("Your session ended. Sign in again.");
        else status.textContent = errorText(e);
      }
    }

    function row(room: RoomSummary): HTMLTableRowElement {
      const persist = el("input", { type: "checkbox", checked: room.pinned, title: "Persist: this room never expires" });
      persist.addEventListener("change", async () => {
        try {
          await adminPin(room.id, persist.checked);
        } catch (e) {
          status.textContent = errorText(e);
        }
        await load();
      });
      const del = el("button", { class: `small${pendingDelete === room.id ? " danger" : ""}` }, pendingDelete === room.id ? "Click again to delete" : "Delete");
      del.addEventListener("click", async () => {
        if (pendingDelete !== room.id) {
          pendingDelete = room.id;
          setTimeout(() => {
            if (pendingDelete === room.id) {
              pendingDelete = undefined;
              void load();
            }
          }, 4000);
          await load();
          return;
        }
        pendingDelete = undefined;
        try {
          await adminDeleteRoom(room.id);
        } catch (e) {
          status.textContent = errorText(e);
        }
        await load();
      });
      const link = el("a", { href: `/#room=${room.id}`, target: "_blank", rel: "noopener" }, room.name);
      const flags = [room.hasPassword ? "password" : "", room.listed ? "" : "unlisted"].filter(Boolean).join(", ");
      const publicCell = el("td", {}, room.publicMap ? room.publicMap.license : "");
      if (room.publicMap) {
        const unpublish = el("button", { class: "small", title: "Remove this map from Public maps" }, "Unlist");
        unpublish.addEventListener("click", async () => {
          try {
            await setPublicMap(room.id, undefined, { enabled: false });
          } catch (e) {
            status.textContent = errorText(e);
          }
          await load();
        });
        const feature = el("input", { type: "checkbox", checked: room.publicMap.featured === true, title: "Featured: listed first in Public maps" });
        feature.addEventListener("change", async () => {
          try {
            await adminFeature(room.id, feature.checked);
          } catch (e) {
            status.textContent = errorText(e);
          }
          await load();
        });
        publicCell.append(" ", unpublish, " ", el("label", { class: "sub" }, feature, " featured"));
      }
      return el(
        "tr",
        {},
        el("td", {}, link, flags ? el("span", { class: "sub" }, ` ${flags}`) : ""),
        el("td", {}, `${room.editors}/${room.maxEditors}${room.spectators ? ` +${room.spectators}` : ""}`),
        el("td", {}, when(room.lastActivity)),
        el("td", {}, room.pinned ? "never" : when(room.expiresAt)),
        el("td", {}, persist),
        publicCell,
        el("td", {}, del),
      );
    }

    const logout = el("button", {}, "Sign out");
    logout.addEventListener("click", async () => {
      await adminLogout().catch(() => undefined);
      showLogin();
    });
    app.replaceChildren(
      el(
        "div",
        { class: "dashboard" },
        el("header", {}, el("h1", {}, "Rooms"), el("span", { class: "tag" }, `signed in as ${me}`), logout),
        reportBox,
        el(
          "table",
          {},
          el("thead", {}, el("tr", {}, ...["Room", "People", "Last active", "Expires", "Persist", "Public", ""].map((h) => el("th", {}, h)))),
          body,
        ),
        status,
        el("p", { class: "hint" }, "Persisted rooms never expire. Deleting a room removes its map, chat and history for good."),
      ),
    );
    await load();
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => void load(), 10_000);
  }

  void showDashboard();
}
