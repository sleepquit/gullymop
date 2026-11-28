# Gullymop

A browser-based, real-time collaborative map editor for people who build levels
in [TrenchBroom](https://trenchbroom.github.io/). Think "Google Sheets for
TrenchBroom": several people in one room, editing the same map at once, with
the `.map` file as the format you can always take away.

> **Status: working prototype.** Rooms, live multi-user editing of brushes and
> entities, presence, chat, texture upload, version history, admin tools and
> public maps all work. The editor itself is still basic: you can move, add and
> delete brushes and edit entity properties, but there are no resize, rotate,
> clip or vertex tools yet. See [TODO.md](TODO.md) for what is next.

## Goals

- Edit **Valve 220** (first) and **Standard** maps; more formats later.
- Lossless round trip with TrenchBroom, including its layers and groups.
- Driven by your own `GameConfig.cfg` and `.fgd` files.
- 2-4 simultaneous editors per room, with presence (ghost avatars), chat,
  per-user undo and version history.
- Temporary rooms (7-day idle expiry), listed by default, optional public maps.
- Bring your own textures: use a local folder, or upload and hot-replace them in the room.
- Self-hostable on a small VPS. Open source.

Not goals: compiling maps or launching a game.

See [docs/DESIGN.md](docs/DESIGN.md) for the design decisions and
[TODO.md](TODO.md) for open work.

## Repository layout

| Path | What |
|---|---|
| `packages/mapcore` | `.map` model, parser and serializer, brush geometry, FGD and `GameConfig.cfg` readers, TrenchBroom layer helpers (TypeScript) |
| `packages/doc` | Shared Yjs map document: model, editing operations, per-user undo, history diff and restore, texture list |
| `apps/server` | Room server: REST + WebSocket sync, persistence, expiry, chat, texture storage, checkpoints, admin, public maps, `admin` CLI |
| `apps/client` | Browser app (Vite + three.js): lobby, map viewer, room editor, admin page |
| `docs/DESIGN.md` | Design decisions |
| `TODO.md` | Open work, known issues and notes for the next session |

## Development

Requires Node 20+ (developed on 22) and pnpm.

```sh
pnpm install
pnpm test          # all tests (mapcore, doc, server, client)
pnpm typecheck
```

Run the app in development (two terminals):

```sh
pnpm --filter @gullymop/server dev      # API and WebSocket on http://localhost:8787
pnpm --filter @gullymop/client dev      # the web app; Vite proxies /api and /ws to the server
```

Open the address Vite prints. For a production-style run on one port, build the
client and let the server serve it:

```sh
pnpm --filter @gullymop/client build
pnpm --filter @gullymop/server start    # serves apps/client/dist and the API on :8787
```

There is no deployment guide yet (HTTPS, process manager, backups); see TODO.md.

## Using it

### The lobby

The front page lists open rooms (editors, map format, last activity, time left)
with **Join** or **Watch** buttons and a password box on locked rooms. You can
**Create a room** from a blank starter map or a `.map` file, with an optional
password and editor limit. Room names are unique (ignoring case and extra
spaces); a blank name becomes "&lt;your name&gt;'s room", numbered if taken.
A room link (`/#room=<id>`) goes straight into the room. *Open the map viewer*
looks at a map on your own computer; from there *Start a room with this map*
shares it.

### Editing in a room

- **Select:** click (Shift adds). **Move:** drag (Alt drags vertically) or use the arrow keys (8 units; Alt = 1, Ctrl = 64)
  and Page Up/Down. **Delete** removes. **Ctrl+Z / Ctrl+Shift+Z** undo and redo
  only your own edits. *Add box* drops a brush at the camera target.
- **Entities:** click an entity to edit its key/value properties.
- **Camera:** drag orbits, right-drag looks around, middle-drag pans, wheel
  zooms, W A S D flies (Q/E down/up, Shift faster).
- **Presence:** collaborators appear as ghosts with name labels, and their
  selections are outlined in their color.
- **Chat:** per room, the last 200 messages are kept with the room.
- **Export:** *Download .map* saves the current map. Rooms are temporary, so do
  this often.

### Textures

The viewer reads textures from a local folder (**Open game folder…**, or drop
one on the page): PNG, JPEG, WebP and TGA, matched by name anywhere in the
folder, with `GameConfig.cfg` and `.fgd` files picked up from it too. Missing
textures show as colored placeholders with their name. `.wad` and `.pak`
packages are not read yet.

In a room, **Room textures → Upload…** adds images for everyone (up to 4 MB
each, 500 per room, 64 MB total; the file name becomes the texture name).
*Apply* puts one on the selected brushes. Uploading under an existing name, or
*Replace*, swaps it for everyone at once. *Share mine* uploads the textures
your map uses from your own folder. Room textures win over local files.
Uploads are stored once per unique file and deleted when no room or checkpoint
uses them.

### History

*Save* stores a named checkpoint (up to 30 per room). The server also saves one
automatically every 10 minutes while the map is changing, and after everyone
leaves (the newest 20 are kept). Click a checkpoint to see what was deleted,
changed or added since. Each item can be shown (outlined in amber at its old
position) and restored or reverted on its own. *Restore all* makes the map
match the checkpoint, saving a checkpoint of the current state first. Restores
are normal edits, so Ctrl+Z undoes them. Checkpoints keep the texture files
they need.

### Public maps

A room's creator can open **Public map** in the room panel, tick *List this map
in Public maps*, pick a license and a credit line, and save. The map then
appears in the lobby's *Public maps* list, where anyone can **View** it (read
only, with its textures), **Download .map** if the license allows, or join the
room. The listing follows the live map and disappears when the room expires or
is deleted (persisted rooms stay). It is off by default, and the default
license choice is *View only (no download)*. Licenses: view only, CC0, CC BY,
CC BY-SA, CC BY-NC, CC BY-NC-SA (4.0). Downloaded files start with `//` comment
lines naming the map, credit and license. Public viewing works even for
password rooms. Only the creator's browser (it holds the owner key) or a
signed-in admin can change this; admins can unlist from the dashboard.

### Admin

Admins can persist rooms (so they never expire), unlist public maps and delete
any room. Accounts are created on the server, not through the website:

```sh
pnpm --filter @gullymop/server admin add <username>     # asks for a password (10+ characters); also resets one
pnpm --filter @gullymop/server admin list
pnpm --filter @gullymop/server admin remove <username>
```

Then open `/admin` on your server (nothing links to it) and sign in. While
signed in, the normal room view shows a **Persist this room** checkbox, and
persisted rooms are marked with a pin in the room list. Sessions last 12 hours
and use an HttpOnly, SameSite=Strict cookie, also marked Secure over HTTPS.
Removing an admin ends their session immediately. Sign-in attempts are rate
limited. Accounts live in `<data dir>/admins.json`.

## Configuration

The server reads these environment variables (all optional):

| Variable | Default | Meaning |
|---|---|---|
| `PORT`, `HOST` | `8787`, `0.0.0.0` | Where to listen |
| `GULLYMOP_DATA_DIR` | `data` | Rooms, textures, admin accounts and the signing secret live here (git-ignored) |
| `GULLYMOP_SECRET` | generated into `data/secret.key` | Signs join tickets and admin sessions |
| `GULLYMOP_IDLE_DAYS` | `7` | Days without activity before an empty room is deleted |
| `GULLYMOP_MAX_EDITORS` | `8` | Ceiling for a room's editor limit |
| `GULLYMOP_MAX_ROOMS` | `100` | Rooms the server will hold |
| `GULLYMOP_MAX_MAP_BYTES` | 8 MB | Largest `.map` accepted when creating a room |
| `GULLYMOP_MAX_TEXTURE_BYTES` | 4 MB | Largest single texture upload |
| `GULLYMOP_MAX_ROOM_TEXTURES` | `500` | Textures per room |
| `GULLYMOP_MAX_ROOM_TEXTURE_BYTES` | 64 MB | Total texture bytes per room |
| `GULLYMOP_CREATES_PER_HOUR` | `20` | Rooms one IP address may create per hour |
| `GULLYMOP_TRUST_PROXY` | off | Set to `1` behind your own reverse proxy so client IPs and HTTPS are read from its headers |
| `GULLYMOP_ALLOW_UNLISTED` | off | Set to `1` to show a "Listed in the room list" choice when creating a room (every room is listed otherwise) |
| `GULLYMOP_CLIENT_DIST` | `apps/client/dist` | Built client to serve |

## How it works

- `mapcore` parses and writes `.map` files (Standard, Valve 220, Quake 2
  surface attributes). Layers, groups and unknown properties are kept as
  ordinary key/values so TrenchBroom round trips are byte-identical;
  patches and brush primitives are kept as opaque text. Items get stable ids at
  parse time that are never written to the file.
- `doc` holds a map as a Yjs document so edits merge. Brush geometry is one
  value that changes whole (last writer wins), texturing is per face, entity
  properties are per key, and a delete beats a concurrent edit. Each user's
  undo tracks only their own changes.
- The server keeps one Yjs document per room (saved to disk shortly after
  changes), sends changes over a WebSocket, and keeps presence and chat on the
  same socket. Join tickets are signed and expire after 12 hours; spectators
  can read but their edits are ignored.

## Check your own maps

Point the round-trip tool at maps saved by TrenchBroom. Files should come back
byte-identical; anything else is a bug worth reporting.

```sh
pnpm --filter @gullymop/mapcore roundtrip path/to/level.map
```

## License

Not chosen yet. (GPLv3 or AGPL would allow reading and porting TrenchBroom code.)
