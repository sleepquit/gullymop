# Gullymop

A browser-based, real-time collaborative map editor for people who build levels
in [TrenchBroom](https://trenchbroom.github.io/). Think "Google Sheets for
TrenchBroom": several people in one room, editing the same map at once, with
the `.map` file as the format you can always take away.

> **Status: working prototype.** Rooms, live multi-user editing of brushes and
> entities, presence, chat, texture upload, version history, admin tools and
> public maps all work. The editor now has TrenchBroom's layout and controls:
> a 3D view plus top, front and side views, a menu bar and toolbar, the Map,
> Entity and Face inspectors, and TrenchBroom's default shortcuts. You can
> draw, move, duplicate, copy and paste brushes, place entities and edit their
> properties. TrenchBroom's modal tools (clip, vertex, rotate, scale and so on)
> are not built yet. See [TODO.md](TODO.md) for what is next.

![Two people editing the demo map](docs/screenshots/editor.png)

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
| `apps/client` | Browser app (Vite + Preact + three.js): lobby, editor (TrenchBroom layout, 3D and 2D views), admin page |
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
A room link (`/#room=<id>`) goes straight into the room. *Open the editor*
looks at a map on your own computer; from there *File › Start a Room with
This Map* shares it.

### The editor

The window is laid out like TrenchBroom's: a menu bar and a toolbar on top,
the map views in the middle, the **inspector** on the right (Map, Entity, Face
and Room tabs; Ctrl+1/2/3, and Ctrl+6 for Room), the **info panel** at the
bottom (Chat, Console, Issues; Ctrl+4 shows or hides it, Ctrl+5 the
inspector), and a status bar. The dividers can be dragged. *Help › Keyboard
Shortcuts* (F1) lists every binding.

**Views.** A 3D view and the top (XY), front (XZ) and side (YZ) views. *View
› Layout* picks one to four views; Space cycles the view that can change, and
Ctrl+Space maximizes the view under the mouse. The 2D views share one zoom
and pan together along shared axes. The keyboard talks to the view under the
mouse (highlighted), as in TrenchBroom.

**Camera** (TrenchBroom's controls). 3D: right drag looks around, Alt + right
drag orbits the point you clicked, middle drag pans, the wheel moves forward
and back, W A S D fly with Q up and X down (Shift faster), and the wheel with
the right button held changes fly speed. 2D: right or middle drag pans, the
wheel zooms at the cursor. Ctrl+U focuses on the selection; Ctrl+Shift+U
frames the whole map.

**Selecting.** Click selects; Ctrl+click adds or removes; clicking empty space
deselects; Ctrl + drag paint-selects. In 2D views the smallest object under the
cursor wins, so you can pick things behind others. Double click a brush of an
entity to select the entity. Ctrl+A selects all, Ctrl+Shift+A deselects,
Ctrl+Alt+A inverts, Ctrl+B selects siblings. Esc cancels a drag or deselects.

**Editing** (in a room; spectators and local maps are read only).
- *Draw a brush:* with nothing selected, left drag in empty space. In 3D it is
  drawn on the floor under the cursor, one grid step tall (Shift for a square);
  in 2D its depth comes from the last selection. It gets the current texture
  (Face tab).
- *Move:* drag a selected object (3D: on the floor plane, Alt for up and down;
  Shift keeps to one axis), or use the arrow keys and Page Up/Down. Moves snap
  to the grid. Ctrl + drag or Ctrl + arrow duplicates and moves. Texture lock
  is on.
- *Grid:* 1–9 set 1 to 256, + and − step, 0 shows or hides the grid, Alt+0
  toggles snapping, Ctrl + Alt + wheel changes it too.
- Ctrl+D duplicates in place; Ctrl+C / Ctrl+X / Ctrl+V copy, cut and paste as
  `.map` text (so you can paste between rooms, and to and from TrenchBroom);
  Ctrl+Alt+V pastes at the original position; Delete removes; Ctrl+Z and
  Ctrl+Shift+Z undo and redo only your own edits. Ctrl+S downloads the `.map`.
- *Entities:* the Entity tab shows the selected entity's properties (the
  worldspawn when nothing is selected), with the FGD's other keys and defaults
  listed in italics and choice lists as drop-downs. Add and remove keys there.
  The entity browser lists the FGD's classes: drag a point entity into a view
  to place it, or double click to place it where the 3D view looks; for a
  brush class, select brushes and double click to make them that entity.
- *Textures:* the Face tab's browser shows the textures used in the map, the
  room's uploads or your own folder. Click to make one current; double click
  (or *Apply to selection*) to put it on the selected brushes.

**Presence.** Collaborators appear as ghosts in 3D and as dots with a facing
marker and name in the 2D views; their selections are outlined in their color
(never red, which is yours). The Room tab lists who is here.
- **Chat:** in the info panel, per room; the last 200 messages are kept with the room.
- **Export:** *Download .map* saves the current map. Rooms are temporary, so do
  this often.

### Textures

The editor reads textures from a local folder (*File › Open Game Folder…*, or drop
one on the page): PNG, JPEG, WebP and TGA, matched by name anywhere in the
folder, with `GameConfig.cfg` and `.fgd` files picked up from it too. Missing
textures show as colored placeholders with their name. `.wad` and `.pak`
packages are not read yet.

In a room, the Room tab's **Room textures → Upload…** adds images for everyone (up to 4 MB
each, 500 per room, 64 MB total; the file name becomes the texture name).
*Apply* puts one on the selected brushes. Uploading under an existing name, or
*Replace*, swaps it for everyone at once. *Share mine* uploads the textures
your map uses from your own folder. Room textures win over local files.
Uploads are stored once per unique file and deleted when no room or checkpoint
uses them.

### History

The Room tab's *History* section: *Save* stores a named checkpoint (up to 30 per room). The server also saves one
automatically every 10 minutes while the map is changing, and after everyone
leaves (the newest 20 are kept). Click a checkpoint to see what was deleted,
changed or added since. Each item can be shown (outlined in amber at its old
position) and restored or reverted on its own. *Restore all* makes the map
match the checkpoint, saving a checkpoint of the current state first. Restores
are normal edits, so Ctrl+Z undoes them. Checkpoints keep the texture files
they need.

### Public maps

A room's creator can use **Public map** in the Room tab, tick *List this map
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
