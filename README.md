# gullymop

A browser-based, real-time collaborative map editor for people who build levels
in [TrenchBroom](https://trenchbroom.github.io/). Think "Google Sheets for
TrenchBroom": several people in one room, editing the same map at once, with
the `.map` file as the format you can always take away.

(A gully is a trench and a mop is a broom.)

> **Status: early, and in use.** Rooms, live multi-user editing, presence,
> chat, texture upload, version history, admin tools and public maps all
> work, and it runs on a small VPS next to other apps. The editor has
> TrenchBroom's layout, controls and tools: a 3D view plus top, front and
> side views, drawing, moving, extruding, clipping, vertex editing, rotate,
> scale and shear, CSG, face texturing, layers, groups and linked groups,
> entity models, all on TrenchBroom's default shortcuts. Expect rough edges;
> [issues](https://github.com/sleepquit/gullymop/issues) are welcome, and
> [TODO.md](TODO.md) lists what is still missing.

![Two people editing the demo map](docs/screenshots/editor.png)

## Goals

- Edit **Valve 220** and **Standard** maps (Quake 2 surface flags kept;
  Quake 3 patches and brush primitives kept byte for byte, drawn and movable).
- Lossless round trip with TrenchBroom, including its layers, groups and
  linked groups.
- Driven by your own `GameConfig.cfg` and `.fgd` files.
- 2-4 simultaneous editors per room, with presence (ghost avatars), chat,
  per-user undo and version history.
- Temporary rooms (7-day idle expiry), listed by default, optional public maps.
- Bring your own textures: use a local folder, or upload and hot-replace them in the room.
- Self-hostable on a small VPS. Open source.

Not goals: compiling maps or launching a game.

See [docs/DESIGN.md](docs/DESIGN.md) for the design decisions,
[TODO.md](TODO.md) for open work, [docs/DEPLOY.md](docs/DEPLOY.md) to run
your own server and [CONTRIBUTING.md](CONTRIBUTING.md) to help.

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

Open the address Vite prints. For a production-style run on one port:

```sh
pnpm build    # the web app into apps/client/dist, the server bundled into apps/server/dist
pnpm start    # plain Node: serves the app, the API and /ws on :8787
```

## Deploying

See [docs/DEPLOY.md](docs/DEPLOY.md): Docker or systemd, Caddy or nginx for
HTTPS, backups, and how much memory to plan for. The files it uses are in
[`deploy/`](deploy).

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
an info bar with the active tool's options, the map views, the **inspector**
(Map, Entity, Face and Room tabs; Ctrl+1/2/3, and Ctrl+6 for Room), the
**info panel** at the bottom (Chat, Console, Issues; Ctrl+4 shows or hides it,
Ctrl+5 the inspector), and a status bar. *Help › Keyboard Shortcuts* (F1)
lists every binding.

gullymop's own touches, all in *File › Preferences* (Ctrl+,):
- The toolbar is **centered**; choose *Aligned left* for TrenchBroom's layout
  (or right click the toolbar). It can also sit at the **bottom** of the window.
- The info panel (Chat, Console, Issues) can go **above the views** instead of
  below (right click its tabs, or Preferences).
- Each inspector tab can sit in a **left or right dock**: all left, all right,
  or some on each side. Use the arrow button by the tabs, right click a tab,
  or Preferences.
- Mouse look sensitivity and inversion, field of view, wheel toward cursor,
  and **rebindable shortcuts** (with conflict handling and reset).

**Views.** A 3D view and the top (XY), front (XZ) and side (YZ) views. *View
› Layout* picks one to four views; Space cycles the view that can change, and
Ctrl+Space maximizes the view under the mouse. The 2D views share one zoom
and pan together along shared axes. The keyboard talks to the view under the
mouse (highlighted), as in TrenchBroom. Views only redraw when something
changes.

**Camera** (TrenchBroom's controls). 3D: right drag looks around, Alt + right
drag orbits the point you clicked, middle drag pans, the wheel moves forward
and back, W A S D fly with Q up and X down (Shift faster), and the wheel with
the right button held changes fly speed. 2D: right or middle drag pans, the
wheel zooms at the cursor. Ctrl+U focuses on the selection; Ctrl+Shift+U
frames the whole map. A right click without dragging opens a context menu.

**Selecting.** Click selects; Ctrl+click adds or removes; clicking empty space
deselects; Ctrl + drag paint-selects. In 2D views the smallest object under the
cursor wins. Double click a brush of an entity to select the entity. Ctrl+A
selects all, Ctrl+Shift+A deselects, Ctrl+Alt+A inverts, Ctrl+B selects
siblings; *Select › Touching / Inside / Tall* use the selected brushes as a
volume. Esc cancels a drag, then the tool, then the selection.

**Editing** (in a room; spectators and local maps are read only).
- *Draw a brush:* with nothing selected, left drag in empty space (3D: on the
  floor under the cursor, one grid step tall; 2D: depth from the last
  selection). It gets the current texture and goes into the current layer.
- *Move:* drag a selected object (3D: Alt for up and down; Shift keeps to one
  axis), arrow keys and Page Up/Down, or *Move by* in the info bar. Ctrl +
  drag or Ctrl + arrow duplicates and moves. Texture lock is on (exact in Valve maps;
  in Standard maps as close as the format allows, exact unless a rotated
  texture is squashed unevenly).
- *Extrude:* Shift + drag a face of a selected brush (the face under the
  cursor is outlined in yellow; in 2D, the edge nearest the cursor). Add Ctrl
  to make a new brush instead (dragging inward splits the brush there); use
  Alt + Shift to slide the face along its own plane.
- *Flip and turn:* Ctrl+F and Ctrl+Alt+F mirror; Alt + arrows and Alt + Page
  Up/Down turn by 90° (roll, yaw, pitch).
- *Tools* (toolbar or keys; Shift+Esc leaves a tool):
  - **Brush (B):** click points on faces or in 2D, Enter builds their convex hull.
  - **Clip (C):** two points in a 2D view or three on faces in 3D; green shows
    what is kept; Ctrl+Enter switches side (one, the other, both), Enter clips.
    Double click any face in 3D to clip along exactly its plane (outlined orange).
  - **Vertex (V), Edge (E), Face (F):** drag the handles (Ctrl or Shift + click
    picks several); corners snap to the grid; a move that would cave the brush
    in is refused.
  - **Rotate (R):** drag in a 2D view (15° steps, Shift 1°) about the center
    handle, which you can drag; or set an angle and axis in the info bar.
  - **Scale (T):** drag the box handles. In a 2D view, as in TrenchBroom; in
    3D a side handle scales along its axis and an edge or corner handle in
    the plane that faces you most. **Shear (G):** drag the middle of a box
    edge in a 2D view.
  - **Sweep (Y):** Shift + click faces, then place the yellow destination cap
    by dragging in any view (Alt: up/down in 3D) or with the arrow and page
    keys; the 90° turn keys turn it 15°. The info bar sets segments, path (arc,
    straight, S-bend), iterations (repeat from the cap: an arc that rises
    becomes a spiral stair), turn, scale and integer snapping. Enter fills the
    gap with brushes; Esc puts the cap back.
- *CSG (Edit › CSG):* Ctrl+J convex merge, Ctrl+K subtract (from every visible
  brush the selection touches), Ctrl+Shift+K hollow (walls one grid step
  thick), Ctrl+L intersect. New faces take the texture of a face on the same
  plane, else the current texture.
- *Grid:* 1–9 set 1 to 256, + and − step, 0 shows or hides the grid, Alt+0
  toggles snapping, Ctrl + Alt + wheel changes it too.
- Ctrl+D duplicates in place; Ctrl+C / Ctrl+X / Ctrl+V copy, cut and paste as
  `.map` text (between rooms, and to and from TrenchBroom); Ctrl+V pastes under
  the mouse, Ctrl+Alt+V at the original position; Delete removes; Ctrl+Z and
  Ctrl+Shift+Z undo and redo only your own edits; Ctrl+S downloads the `.map`;
  *File › Download Bundle* makes one `.zip` with the map, the texture images
  it uses (WAD textures as PNG) and the game config and entity definitions
  you opened.
- *Faces and textures:* Shift + click selects faces in 3D (Ctrl adds; Shift +
  double click takes the whole brush). The Face tab's UV editor draws the face
  over its texture: drag to move the texture; drag the blue knob (or Ctrl +
  drag) to turn it about the blue cross (Shift snaps 15°), and drag the cross
  to move that pivot; Alt + drag scales it, and the Justify buttons line an edge (or
  the center) up with a tile. Below it the Face tab edits offset, scale and
  angle (spin buttons use TrenchBroom's steps; mixed values show "multi"), with
  Reset (Shift+R), Face align (Alt+Shift+R), Fit and Flip. With faces selected,
  arrows move textures and Page Up/Down turn them as you see them in the view
  under the mouse, 2D views included (Shift coarse, Ctrl fine),
  and Alt + click copies the selected face's texture and alignment onto
  another face. Clicking a texture in the browser applies it to the selection
  and makes it current. *Edit › Texture › Replace Texture* swaps one for
  another.
- *Entities:* the Entity tab shows the selected entity's properties (the
  worldspawn when nothing is selected) with the FGD's other keys listed in
  italics, choices as drop-downs, spawnflags as checkboxes and colors with a
  picker. The entity browser places point entities (drag into a view, or double
  click) and makes brush entities from the selected brushes.
- *Layers and groups:* the Map tab lists layers: click one to make it current
  (new things go there), right click or ⋯ to rename, lock (shared), delete, or
  move the selection into it. Hiding a layer is just for you. Ctrl+G groups,
  Ctrl+Shift+G ungroups, Ctrl+Alt+G renames; a group is picked as a whole,
  double click opens it to work inside (a dashed box shows its extent),
  double click outside closes it. *Edit › Create Linked Duplicate*
  (Ctrl+Shift+D) makes a linked copy: change the contents of any linked group
  and the others follow, each keeping its own position, turn and scale (stored
  the way TrenchBroom stores them, so linked groups survive the round trip).
  *Select Linked Groups* and *Separate Linked Groups* are in the Edit menu.
  *View › Hide / Isolate / Show All* (Ctrl+Alt+I, Ctrl+I, Ctrl+Shift+I) are
  just for you too.
- *Finding things:* the 2D views (and the 3D view, when the selection is big
  enough on screen) label the selection's size; while you move something a
  trace line runs from where it started and dashed spikes along the three
  axes help line it up; *View › Entity
  Links* draws target → targetname lines (all, connected to the selection, or
  none); *Select › Select by Line Number* uses the lines of the downloaded
  `.map`; *View › Camera › Move Camera To* takes a position. Undo and redo bring
  back the selection that went with the step.
- *Camera bookmarks:* Ctrl+Shift+1–9 remembers the 3D camera and the 2D
  views, Shift+1–9 goes back (View › Camera Bookmarks; kept in your browser
  per room or map).
- *Map bounds:* the worldspawn's `_tb_soft_map_bounds` (or the game config's
  soft bounds) is drawn as a dashed box, and anything outside it is listed in
  Issues.
- *Leaks:* open a `.pts` or `.lin` (or drop it on the window) to draw the leak
  trace and stand at its start; *View › Camera › Next/Previous Point*
  (Ctrl+Alt+. and Ctrl+Alt+,) walks along it. A `.prt` draws the portals.
  Unload either from the File menu.

On a touch screen one finger works like the left mouse button; two fingers
pan the 2D views (pinch to zoom) and look around in 3D (pinch to move forward
or back). A pen works like a mouse.

Browsers keep Ctrl+T and Ctrl+Page Up/Down for their own tabs, so those
commands also have Alt+T and Ctrl+Alt+Page Up/Down; in full screen (the
button at the right of the title bar) the TrenchBroom keys work as well.

**Soft claims.** While you drag something (move or extrude), others see
that it is yours for the moment: if they grab the same thing they are told
who is moving it instead of fighting over it. Copies (Ctrl + drag) are always
fine.

**Presence.** Collaborators appear as ghosts in 3D and as dots with a facing
marker and name in the 2D views; their selections are outlined in their color
(never red, which is yours). The Room tab lists who is here.
- **Chat:** in the info panel, per room; the last 200 messages are kept with the room.
  *Share view* and *Share selection* post buttons that take others to your 3D
  view or select what you had selected. *Mute* next to a person hides their
  messages just for you; the room's owner (and admins) can delete a message
  for everyone with the × that appears on hover. New messages also show over
  the views for a few seconds while the Chat tab is out of sight (File ›
  Preferences turns that off).
- **Export:** *Download .map* saves the current map. Rooms are temporary, so do
  this often.

**Map text.** View › Show Map Text (Ctrl+Shift+F) opens the map as `.map`
text (what *Download .map* gives) in the info panel, read only, with find
(Enter for the next match, Shift+Enter for the previous). *Select* picks the
brush or entity at the text cursor; *Show selection* scrolls to the selected
one. To change the text itself, download the map, edit it, drop it back and
choose *Replace this room's map*.

**Walk mode.** View › Walk Mode (Alt+W) walks the map from the 3D camera,
Quake style: W A S D, Space to jump, Shift to run, stairs up to 18 units,
a 32 × 32 × 56 player. It starts below the camera if there is ground there,
else at the `info_player_start`. Every brush is solid except entities that are
not by convention (`trigger_*`, `*illusionary*`, or an FGD description that
says "not solid"); View › Walk Settings switches classes on or off and adds
group name rules (regular expressions, first match wins, e.g. `-nocol$` not
solid, `testfloor` solid). These settings are yours only.

**Grid.** With *Show Grid* on, the grid is also drawn on brush faces in the 3D
view, fading where it would get too dense.

### Textures

The editor reads textures from a local folder (*File › Open Game Folder…*, or drop
one on the page): PNG, JPEG, WebP and TGA, matched by name anywhere in the
folder, with `GameConfig.cfg` and `.fgd` files picked up from it too. Quake
`.wad` (WAD2), Half-Life `.wad` (WAD3) and Quake 2 `.wal` files are read too,
and `.pak` and `.pk3` (zip) archives are opened so the textures, WADs, models
and palettes inside them are found (Quake WADs need `gfx/palette.lmp`, Quake 2
textures `pics/colormap.pcx`). Point entities whose FGD class has a
`model(...)` or `studio(...)` show their model (Quake and Half-Life `.mdl`, Quake 2 `.md2` with its PCX
skin, Quake 3 `.md3`, and Quake or Half-Life `.bsp` item models). Quake 3 shader scripts
(`scripts/*.shader`) give shader names their editor image. When the game
configuration names a worldspawn key for texture packages (`wad` for Quake),
textures come from the WADs the map lists first. Missing textures show as colored
placeholders with their name.

Dropping a folder or files anywhere on the editor while in a room adds them
for you and then offers to upload the textures (the ones the map uses, or all)
and, for a dropped `.map`, to replace the room's map (a checkpoint is saved
first) or start a new room with it. A map in the other format (Standard or
Valve 220) is converted when it replaces the room's map: Standard to Valve is
exact; Valve alignments Standard cannot express get the nearest one, and the
dialog says how many faces that affects (their brushes are selected after). BMP and WAL images go up as PNG.

In a room, the Room tab's **Room textures → Upload…** also adds images for everyone (up to 4 MB
each, 500 per room, 64 MB total; the file name becomes the texture name).
*Apply* puts one on the selected brushes. Uploading under an existing name, or
*Replace*, swaps it for everyone at once. *Share mine* uploads the textures
your map uses from your own folder (textures from WADs go up as PNG). Room textures win over local files.
Uploads are stored once per unique file and deleted when no room or checkpoint
uses them. Metadata (EXIF, including any GPS position, text, XMP, color
profiles) is removed from uploaded images.

### History

The Room tab's *History* section: *Save* stores a named checkpoint (up to 30 per room). The server also saves one
automatically every 10 minutes while the map is changing, and after everyone
leaves; these thin out as they age (all from the last two hours, one an hour
for two days, then one a day, at most 60). *Recently deleted* lists what was deleted in the last two days (up to 50
things), who deleted it and when, with *Restore* to put it back. Click a
checkpoint to see what was deleted,
changed or added since. Each item can be shown (outlined in amber at its old
position) and restored or reverted on its own. *Restore all* makes the map
match the checkpoint, saving a checkpoint of the current state first. Restores
are normal edits, so Ctrl+Z undoes them. Checkpoints keep the texture files
they need.

### Public maps

A room's creator can use **Public map** in the Room tab, tick *List this map
in Public maps*, pick a license, a credit line and up to five tags, and save. The map then
appears in the lobby's *Public maps* list, where anyone can **View** it (read
only, with its textures), **Download .map** if the license allows, or join the
room. The list can be searched, sorted and filtered by tag; maps an admin
features come first. The listing follows the live map and disappears when the room expires or
is deleted (persisted rooms stay). It is off by default, and the default
license choice is *View only (no download)*. Licenses: view only, CC0, CC BY,
CC BY-SA, CC BY-NC, CC BY-NC-SA (4.0). Downloaded files start with `//` comment
lines naming the map, credit and license. Public viewing works even for
password rooms. Only the creator's browser (it holds the owner key) or a
signed-in admin can change this; admins can unlist from the dashboard.

Publishing also takes a picture of the whole map for its card (*Update
picture* takes a new one). The list can be searched by name or author and
sorted by activity, newest, name or size; an open public map refreshes every
20 seconds while its room changes.

### Admin

The admin page (`/admin`) starts with **Activity**: who is in which room
now, a table of the last days (visitors, page loads, people in rooms, joins,
most people at once, new rooms, edits, chat, uploads, public map views and
downloads; days in UTC) and a list of recent events (joins by name, new
rooms, public views, downloads, reports). It survives restarts. Visitors are
counted by a keyed hash of their address that is forgotten each day; no
addresses are stored.

Admins can persist rooms (so they never expire), feature or unlist public maps
(featured maps are listed first) and delete
any room. Accounts are created on the server, not through the website:

```sh
pnpm --filter @gullymop/server admin add <username>     # asks for a password (10+ characters); also resets one
pnpm --filter @gullymop/server admin list
pnpm --filter @gullymop/server admin remove <username>
pnpm admin add <username>                               # the same, from the built bundle (pnpm build)
```

Then open `/admin` on your server (nothing links to it) and sign in. While
signed in, the normal room view shows a **Persist this room** checkbox, and
persisted rooms are marked with a pin in the room list. Sessions last 12 hours
and use an HttpOnly, SameSite=Strict cookie, also marked Secure over HTTPS.
Removing an admin ends their session immediately. Sign-in attempts are rate
limited. Accounts live in `<data dir>/admins.json`.

Anyone can **Report** a room (on its card in the lobby, on a public map, or
in the Room tab), with a reason and an optional note; five reports an hour
per address. Reports show at the top of `/admin`, with a link to the room and
a short code shared by reports from the same address (the address itself is
not stored). Dismiss a report once dealt with. They live in
`<data dir>/reports.json`.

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
| `GULLYMOP_MAX_TEXTURE_SIZE` | `4096` | Largest texture width or height in pixels |
| `GULLYMOP_METRICS_TOKEN` | none | Turns on Prometheus metrics at `/metrics` for requests with `Authorization: Bearer <token>` |
| `GULLYMOP_MAX_ROOM_BYTES` | 32 MB | A room whose saved map grows past this becomes read only (download it and start a new room) |
| `GULLYMOP_BLOCKED_WORDS_FILE` | none | A text file of words or phrases (one per line, `#` comments) not allowed in room and display names |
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
  Quake 3 patches and brush primitives are kept as opaque text (and drawn,
  not edited). Items get stable ids at
  parse time that are never written to the file.
- `doc` holds a map as a Yjs document so edits merge. Brush geometry is one
  value that changes whole (last writer wins), texturing is per face, entity
  properties are per key, and a delete beats a concurrent edit. Each user's
  undo tracks only their own changes.
- The server keeps one Yjs document per room (saved to disk shortly after
  changes, and dropped from memory two minutes after the last person leaves),
  sends changes over a WebSocket, and keeps presence and chat on the
  same socket. Join tickets are signed and expire after 12 hours; an editor whose
  connection drops keeps their seat for two minutes (leaving on purpose frees
  it at once); the server rewrites presence to the ticket's name; spectators
  can read but their edits are ignored.

## Check your own maps

Point the round-trip tool at maps saved by TrenchBroom. Files should come back
byte-identical; anything else is a bug worth reporting.

```sh
pnpm --filter @gullymop/mapcore roundtrip path/to/level.map
```

## License

gullymop is free software under the GNU General Public License, version 3 or
(at your option) any later version: see [LICENSE](LICENSE). You can use,
change, host and sell it; if you give copies of it (or of a changed version)
to others, they get the source and the same freedoms. That includes the web
app's code, which every visitor's browser downloads.

Parts follow TrenchBroom (also GPLv3 or later): the Sweep tool's math in
`apps/client/src/sweep.ts` is adapted from TrenchBroom's `SweepToolUtils`
(Copyright (C) 2026 Jackson Palmer, Kristian Duske). Dependencies keep their
own licenses (mostly MIT); the IBM Plex fonts are under the SIL Open Font
License.
