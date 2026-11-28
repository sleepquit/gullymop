// Load test: creates ROOMS rooms seeded with a generated map of BRUSHES
// brushes, connects EDITORS editors to each, and has every editor move a brush
// and update its cursor a few times a second. Reports the server's memory as
// it goes (pass the server's pid with PID=… to read it from /proc).
//
//   PORT=8787 ROOMS=10 EDITORS=4 BRUSHES=1500 SECONDS=60 PID=1234 \
//     pnpm --filter @gullymop/server exec tsx scripts/load.ts
//
// The server needs GULLYMOP_CREATES_PER_HOUR and GULLYMOP_MAX_ROOMS at least
// ROOMS, since every room comes from the same address.
import { readFileSync } from "node:fs";
import * as Y from "yjs";
import { WebSocket } from "ws";
import { WebsocketProvider } from "y-websocket";
import { toMapDoc } from "@gullymop/doc";
import { moveBrushes } from "@gullymop/doc";

const env = (k: string, d: number): number => Number(process.env[k] ?? d);
const PORT = env("PORT", 8787);
const ROOMS = env("ROOMS", 10);
const EDITORS = env("EDITORS", 4);
const BRUSHES = env("BRUSHES", 1500);
const SECONDS = env("SECONDS", 60);
const RATE = env("RATE", 4); // edits per editor per second
const PID = process.env["PID"];
const base = `http://127.0.0.1:${PORT}`;

function generateMap(n: number): string {
  const face = (a: number[], b: number[], c: number[]) =>
    `( ${a.join(" ")} ) ( ${b.join(" ")} ) ( ${c.join(" ")} ) base/floor [ 1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1\n`;
  let out = '// Game: Quake\n// Format: Valve\n{\n"classname" "worldspawn"\n"mapversion" "220"\n';
  const side = Math.ceil(Math.sqrt(n));
  for (let i = 0; i < n; i++) {
    const x = (i % side) * 64, y = Math.floor(i / side) * 64, s = 48;
    out += "{\n";
    out += face([x, y, 0], [x, y + 1, 0], [x, y, 1]); // -x
    out += face([x + s, y, 0], [x + s, y, 1], [x + s, y + 1, 0]); // +x
    out += face([x, y, 0], [x, y, 1], [x + 1, y, 0]); // -y
    out += face([x, y + s, 0], [x + 1, y + s, 0], [x, y + s, 1]); // +y
    out += face([x, y, 0], [x + 1, y, 0], [x, y + 1, 0]); // -z
    out += face([x, y, s], [x, y + 1, s], [x + 1, y, s]); // +z
    out += "}\n";
  }
  return out + "}\n";
}

async function api(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}

function rssMB(): string {
  if (!PID) return "?";
  const status = readFileSync(`/proc/${PID}/status`, "utf8");
  const kb = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0);
  return (kb / 1024).toFixed(0);
}

const waitFor = async (cond: () => boolean, ms = 30_000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const mapText = generateMap(BRUSHES);
console.log(`map: ${BRUSHES} brushes, ${(mapText.length / 1024).toFixed(0)} KB; server RSS before: ${rssMB()} MB`);

const providers: WebsocketProvider[] = [];
let edits = 0;
for (let r = 0; r < ROOMS; r++) {
  const { room } = await api("POST", "/api/rooms", { name: `Load ${r}`, autoNumber: true, mapText, maxEditors: EDITORS });
  for (let e = 0; e < EDITORS; e++) {
    const join = await api("POST", `/api/rooms/${room.id}/join`, { name: `Bot ${r}.${e}`, clientId: `load-${r}-${e}` });
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(`ws://127.0.0.1:${PORT}/ws`, room.id, doc, {
      WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
      params: { ticket: join.ticket },
      disableBc: true,
    });
    providers.push(provider);
    await waitFor(() => provider.synced);
  }
}
console.log(`${ROOMS} rooms × ${EDITORS} editors connected; server RSS: ${rssMB()} MB`);

const timers = providers.map((p, i) => {
  const brushIds = toMapDoc(p.doc).entities[0]!.primitives.map((b) => b.id);
  return setInterval(() => {
    const id = brushIds[Math.floor(Math.random() * brushIds.length)]!;
    moveBrushes(p.doc, [id], [Math.random() < 0.5 ? 16 : -16, 0, 0]);
    p.awareness.setLocalStateField("cursor", { x: Math.random() * 1000, y: Math.random() * 1000, i });
    edits++;
  }, 1000 / RATE);
});

let peak = 0;
for (let s = 1; s <= SECONDS; s++) {
  await new Promise((r) => setTimeout(r, 1000));
  const mb = Number(rssMB());
  if (mb > peak) peak = mb;
  if (s % 10 === 0) console.log(`${s}s: ${edits} edits sent, server RSS ${mb} MB`);
}
for (const t of timers) clearInterval(t);
await new Promise((r) => setTimeout(r, 2000));
const docs = providers.map((p) => p.doc);
for (const p of providers) p.destroy();
console.log(`done: ${edits} edits, peak server RSS ${peak} MB`);
// Spot-check that editors of a room converged.
const sv = (d: Y.Doc) => Buffer.from(Y.encodeStateVector(d)).toString("base64");
let ok = true;
for (let r = 0; r < ROOMS; r++) {
  const group = docs.slice(r * EDITORS, (r + 1) * EDITORS).map(sv);
  if (new Set(group).size !== 1) ok = false;
}
console.log(ok ? "all rooms converged" : "WARNING: some rooms did not converge");
process.exit(0);
