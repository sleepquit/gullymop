# Gullymop

A browser-based, real-time collaborative map editor for people who build levels
in [TrenchBroom](https://trenchbroom.github.io/). Think "Google Sheets for
TrenchBroom": several people in one room, editing the same map at once, with
the `.map` file as the format you can always take away.

> Status: early. There is a read-only 3D map viewer (`apps/client`) on top of
> the `mapcore` library. Editing, multiplayer and the server are not built yet.

## Goals

- Edit **Valve 220** (first) and **Standard** maps; more formats later.
- Lossless round-trip with TrenchBroom, including its layers and groups.
- Driven by your own `GameConfig.cfg` and `.fgd` files.
- 2-4 simultaneous editors per room, with presence (ghost avatars), chat,
  per-user undo and version history.
- Temporary rooms (7-day idle expiry), listed by default, optional public maps.
- Bring your own textures: local folder, or upload and hot-replace in the room.
- Self-hostable on a small VPS. Open source.

Not goals: compiling maps or launching a game.

See [docs/DESIGN.md](docs/DESIGN.md) for the design decisions so far.

## Repository layout

| Path | What |
|---|---|
| `packages/mapcore` | `.map` model, parser and serializer, brush geometry, FGD and `GameConfig.cfg` readers, TrenchBroom layer helpers (TypeScript) |
| `packages/doc` | Shared Yjs map document: model, editing operations, per-user undo |
| `apps/client` | Browser app (Vite + three.js): map viewer and room editor |
| `apps/server` | Room server: REST + WebSocket sync, persistence, expiry (chat and admin planned) |

## Development

Requires Node 20+ and pnpm.

```sh
pnpm install
pnpm test        # run all tests
pnpm typecheck
```

### Try the viewer

```sh
pnpm --filter @gullymop/client dev
```

Open the printed address, then:

- **Demo** loads a small built-in map.
- **Open game folder…** (or drop a folder on the page) loads a `.map`, plus
  `GameConfig.cfg`, `.fgd` files and texture images (PNG, JPG, WebP, TGA) found
  inside it. Textures are matched by name anywhere in the folder, so it does
  not matter whether you pick a game folder, a project root or a `textures`
  folder. Missing textures show as colored placeholders with their name.
- The sidebar lists layers (toggle them), geometry problems (click to jump) and
  entities (click to jump). **Cut** hides everything above a height so you can
  look inside rooms.
- Controls: drag to orbit, right-drag to look around, middle-drag to pan, wheel to zoom, W A S D to fly,
  Q/E for down/up, Shift to go faster.

Quake `.wad` and `.pak` texture packages are not read yet; use extracted images.

### Collaborate in a room

```sh
pnpm --filter @gullymop/server dev      # http://localhost:8787
pnpm --filter @gullymop/client dev      # Vite proxies /api and /ws to the server
```

The front page is the lobby: your name, the list of open rooms (editors, format, last activity, time left; **Join** or **Watch**, with a password box on locked rooms), and a form to **Create a room** from a blank starter map or a `.map` file. *Open the map viewer* looks at a map on your own computer, and from there *Start a room with this map* shares it. A room link (`/#room=<id>`) goes straight into the room. Everyone in a room edits the same map live. Click selects (Shift
adds), drag moves the selection on the grid (Alt drags vertically), arrow keys move the selection on an 8-unit grid (Alt = 1, Ctrl = 64),
Page Up/Down moves vertically, Delete removes, Ctrl+Z undoes only your own
edits. Collaborators appear as ghosts with name labels, and their selections
are outlined in their color. **Download .map** exports the current map.
**Room textures:** *Upload…* adds PNG, JPEG, WebP or TGA images to the room (up to 4 MB each, 500 per room, 64 MB total; the file name becomes the texture name). *Apply* puts one on the selected brushes. Uploading under an existing name, or *Replace*, swaps it for everyone at once. *Share mine* uploads the textures your map uses from your own folder. Uploads are stored once per unique file and deleted when no room uses them. **History:** *Save* stores a named checkpoint (up to 30 per room); the server also saves one automatically every 10 minutes while the map is changing, and after everyone leaves (the newest 20 are kept). Click a checkpoint to see what was deleted, changed or added since. Each item can be shown (outlined in amber at its old position) and restored or reverted on its own. *Restore all* makes the map match the checkpoint, saving a checkpoint of the current state first. Restores are normal edits, so Ctrl+Z undoes them. Checkpoints keep the texture files they need. The room panel has a chat (last 200 messages are kept with the room). Rooms expire after 7 idle days (`GULLYMOP_IDLE_DAYS`); server data lives in
`data/` (`GULLYMOP_DATA_DIR`).

### Public maps

A room's creator can open **Public map** in the room panel, tick *List this map in Public maps*, pick a license and a credit line, and save. The map then appears in the lobby's *Public maps* list, where anyone can **View** it (read only, with its textures), **Download .map** if the license allows, or join the room. The listing follows the live map and disappears when the room expires or is deleted (persisted rooms stay). It is off by default, and the default license choice is *View only (no download)*. Licenses: view only, CC0, CC BY, CC BY-SA, CC BY-NC, CC BY-NC-SA (4.0). Downloaded files start with `//` comment lines naming the map, credit and license; TrenchBroom reads these fine. Public viewing works even for password rooms, so the panel says so before you save. Only the creator's browser (it holds the owner key) or a signed-in admin can change this; admins can unlist from the dashboard.

Room names are unique (ignoring case and extra spaces). A name frees up when its room is deleted or expires. If you leave the name blank you get "<your name>'s room", numbered if that is taken.

### Admin

Admins can persist rooms (so they never expire) and delete any room. Accounts are created on the server, not through the website:

```sh
pnpm --filter @gullymop/server admin add <username>     # asks for a password (10+ characters); also resets one
pnpm --filter @gullymop/server admin list
pnpm --filter @gullymop/server admin remove <username>
```

Then open `/admin` on your server (nothing links to it) and sign in. While signed in, the normal room view shows a **Persist this room** checkbox, and persisted rooms are marked with a pin in the room list. Sessions last 12 hours and use an HttpOnly, SameSite=Strict cookie; behind HTTPS the cookie is also marked Secure (set `GULLYMOP_TRUST_PROXY=1` when your reverse proxy terminates TLS). Removing an admin ends their session immediately. Sign-in attempts are rate limited.

Setting `GULLYMOP_ALLOW_UNLISTED=1` shows a "Listed in the room list" choice when creating a room; by default every room is listed.

### Check your own maps

Point the round-trip tool at maps saved by TrenchBroom. Files should come back
byte-identical; anything else is a bug worth reporting.

```sh
pnpm --filter @gullymop/mapcore roundtrip path/to/level.map
```

## License

Not chosen yet.
