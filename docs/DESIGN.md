# gullymop design notes

Decisions made so far. Items marked **open** are undecided.

## Where the implementation differs from the plan below

The sections below are the original design. What was actually built, and where
it chose a simpler path:

- **Storage:** plain files under `data/` (room metadata as JSON, the Yjs state as
  a binary file, checkpoints as gzipped JSON, textures in a content-addressed
  `blobs/` folder, admins in `admins.json`). No SQLite or Postgres. Fine for one
  small server; revisit if rooms or history grow.
- **Sync:** Yjs with the y-websocket wire protocol implemented by hand. Chat is
  a custom message type on the same socket, with the last 200 messages kept in
  the room's metadata. Presence uses Yjs awareness.
- **Texture manifest:** `name -> {hash, ext, bytes, by, at}` in the synced
  document. No width, height or average color yet (the client reads sizes from
  the decoded image). Replacing a texture just repoints its name; there is no
  prompt about changed dimensions and no "link to local file" watcher.
- **Texture resolver order:** room uploads, then the user's local folder, then
  a placeholder. No local cache layer, no P2P.
- **History:** checkpoints store the whole map (with ids) and the texture list.
  Automatic ones every 10 minutes while changing and when a room empties (newest
  20 kept); up to 30 manual ones. The diff is by id and groups changes per
  entity. Restores are ordinary undoable edits. There is no thinning over time,
  no timeline overlay, no "revert by person" and no "recently deleted" panel.
- **Public maps:** a live view of the room's current map, not a published
  snapshot. Owner or admin toggles it; the license list is fixed (view only,
  CC0, CC BY, BY-SA, BY-NC, BY-NC-SA). Downloads carry a license comment header.
  There are no thumbnails, search or report button.
- **Admin:** "persist" and "pin" are the same thing (`pinned`). Persisted rooms
  do not thin their history (there is no thinning yet).
- **Room names are unique** (case and spacing ignored); not in the original plan.
- **Tickets:** passwords use scrypt; the join ticket lasts 12 hours. Seats are
  freed as soon as the connection drops (no 2-minute hold).
- **Editor:** TrenchBroom's layout, controls and tools (see "User interface"
  and "Shaping" below). Not built: the sweep tool, linked groups, the UV
  editor view, point and portal files.

## User interface

Decided in the "first release" pass:

- **Near-copy of TrenchBroom's window**, so its users feel at home: menu bar,
  toolbar (tools on B C V E F R T G, most not built yet), map views in the
  middle, inspector on the right with Map / Entity / Face tabs plus a **Room**
  tab for collaboration (people, room textures, history, public map), info
  panel at the bottom with **Chat** next to Console and Issues, status bar.
  Dividers drag; toolbar, inspector and info panel toggle with TrenchBroom's
  shortcuts.
- **Controls and shortcuts are TrenchBroom's defaults**, kept in one action
  table (`apps/client/src/app/actions.ts`) that drives the menus, toolbar,
  keyboard and the shortcuts dialog. That table is where user-editable
  bindings would hook in. "Ctrl" also matches Command on macOS. TrenchBroom's
  "Maximize Current View" is Meta+Space there; here it is Ctrl+Space because
  the Super key is usually taken by the desktop. Browsers do not let pages
  have Ctrl+T or Ctrl+Page Up/Down, so Select Touching and the vertical
  duplicate-and-move keys get alternatives, and full screen requests the
  Keyboard Lock API so the originals work there.
- **gullymop's spin on the layout:** the toolbar is centered by default
  (left alignment is a preference), and each inspector tab can live in a left
  or a right dock. An info bar above the views shows the active tool's options,
  as TrenchBroom's does.
- **Views:** one WebGL canvas behind a CSS grid of pane frames; each pane is a
  scissored viewport, so textures and geometry upload once. three.js layers
  separate what each view draws (textured faces in 3D, edges and a shader grid
  in 2D). The 2D views share one center and zoom (TrenchBroom's linked views).
  1–4 pane layouts with Space cycling in TrenchBroom's order. The old "cut
  above height" slider was dropped; the 2D views cover that need.
- **Look:** a pastel Motif / CDE theme (raised and sunken bevels, rose title
  bar, IBM Plex Sans and Mono, bundled with the app so a self-hosted server
  needs no font CDN). Every color is a CSS variable in `ui/theme.css`. Map
  views keep TrenchBroom's dark background and red selection; collaborator
  colors avoid red, orange and amber so they never read as your selection or
  a history highlight.
- **Framework:** Preact with signals, JSX compiled by Vite's esbuild (no Babel).
  App state lives in signals (`app/store.ts`); editing and room logic in plain
  modules (`app/controller.ts`, `app/edit.ts`, `app/input.ts`); the three.js
  viewer is a plain class the components never re-render.

## Shaping

- All brush geometry lives in `mapcore` and is pure: `transform.ts` (affine
  transforms), `csg.ts` (hull, clip, intersect, subtract, hollow, extrude,
  vertex moves), `uv.ts` (face alignment). Every result goes through
  `computeBrushGeometry`, and faces that no longer touch the solid are
  dropped, so the document only ever receives valid convex brushes.
- Texture lock for transforms carries Valve axes through the inverse
  transpose of the transform, which is exact for rotate, scale and shear.
  Standard-format faces are only locked for pure moves.
- New faces (clip, CSG, vertex edits) copy the texture of a face on the same
  plane, else the current texture (TrenchBroom's rule). Vertex edits keep the
  texture of the closest face by normal.
- Shape edits write whole brushes in place (`replaceBrushes`), which keeps
  geometry last-writer-wins per brush but leaves untouched face fields alone,
  so a retexture by someone else merges with a reshape. Splits and CSG swap
  brushes (`swapBrushes`) in one undoable step.
- Live drags (move, extrude, vertex, rotate, scale, shear) recompute from the
  shapes captured when the drag started and group every step into one undo
  entry; Esc undoes it.

## Collaboration choices in the editor

- Hiding (layers, Hide, Isolate) is per person: it is a view, and one person
  hiding a layer should not make it vanish for the others. TrenchBroom writes
  layer visibility into the map; we read it as the initial state only.
- Locking a layer is shared (`_tb_layer_locked`), since it protects work.
- The current layer, the open group, tool state and the face selection are
  per person.

## Scope and principles

1. The `.map` file is the source of truth you can always leave with. Import
   from and export to TrenchBroom must be lossless, including `_tb_*` layer and
   group properties, unknown keys, and primitives we do not model.
2. Nothing game-specific is hard-coded. `GameConfig.cfg`, `.fgd` files and the
   texture sources define the game.
3. Merge at the level of intent. Brushes must stay valid and convex, so
   geometry is merged whole-object.
4. Presence over locking.
5. No compilation, no game launching. A preview mode may come later.

## Targets

- Formats: **Valve 220 first**, Standard next. Quake 2/3 and Hexen 2/Daikatana
  variants later; patches and brush primitives are preserved opaquely.
- Rooms: 2-4 simultaneous editors (instance-configurable ceiling).
- Hosting: a single small VPS. Open source. **Open:** license (GPLv3 or AGPL
  would allow reading and porting TrenchBroom code).

## Architecture

```
Browser: UI + WebGL views + mapcore + local CRDT replica
   |  WebSocket
Server: room per map (CRDT doc, validation, snapshots, chat), SQLite/Postgres,
        blob store for textures
```

- `mapcore` is TypeScript so browser and server share one implementation.
  Geometry-heavy parts can move to Rust/WASM later behind the same interface.
- Sync: Yjs (or Loro) document per room, server-authoritative persistence.

## Document model

- Tree: worldspawn, layers, groups, entities, brushes, faces. Every node has a
  stable id assigned at import (ids are never written to `.map`).
- Brush geometry (face planes) is one atomic value: last writer wins.
- Face appearance is keyed by stable face id, in two maps: the texture name,
  and one value with the alignment (UV, rotation, scale, surface flags). A
  retexture and a move (which realigns textures) merge cleanly; two people
  realigning the same face at once: the later alignment wins. (Older rooms
  used a Y.Map per face with a register per field and are still read.)
- Entity properties merge per key.
- Compound operations (CSG, clip, group) are single transactions.
- Delete beats concurrent edit; undo can resurrect.
- Per-user undo. Chat and presence are outside the document.

## Textures

- A **manifest** maps texture name to `{hash, width, height, avgColor, version}`.
  Faces store only the name, exactly like the `.map`.
- Dimensions are needed for Valve UV math, so placeholders work with no pixels.
- Resolver order: local cache, local folder (File System Access API, with
  `webkitdirectory` fallback), server-hosted blobs, placeholder (flat color and
  filename). P2P is deferred.
- Contributed textures are content-addressed on the server, deduplicated,
  size-limited, garbage-collected after expiry, and served immutably.
- Contributed texture manifest entries live in the synced document, so upload
  and replace are undoable and appear in history.
- Replacing with different dimensions prompts: keep UV numbers, or rescale to
  preserve world size.
- Optional "link to local file" watches a file and re-uploads on save.
- Commercial base assets are never hosted.

## Rooms and identity

- Guests join with a display name; a client id in localStorage keeps
  attribution, undo and seat across reconnects. Owner key for the creator.
- Create: name, starting point (blank, `.map`, or bundle), game profile,
  optional password, editor limit, spectators allowed, listed, public map.
- **Listed by default.** The `listed` flag exists, but the UI to hide a room is
  behind a config flag that is off in production. Passworded rooms are listed
  with a lock icon.
- **Public map** is a separate switch: anyone can view (spectator mode) and
  download the bundle, with a license picker.
- Join tickets: password checked server-side (argon2/scrypt, rate-limited),
  short-lived signed ticket for the WebSocket. Seat held ~2 minutes after
  disconnect. Full rooms offer spectating.
- Expiry: 7 days after last activity. Countdown banner near expiry.
- Admin: a login page reachable only by direct URL; accounts created by a CLI
  tool; hashed passwords, rate limiting, httpOnly cookie. Admins can persist,
  pin, delist and delete rooms. Persisted rooms thin their history.

## History

1. Per-user undo.
2. Automatic checkpoints: every few minutes of activity, before bulk
   operations, and on named save points. Dense recently, thinning over time.
   Stored as snapshots of map content keyed by stable id.
3. Timeline view with diff overlay; selective restore by selection; full
   restore as a new change; revert by person; "recently deleted" panel.

Export nudges: "last exported" indicator, warning on leaving with unexported
changes, expiry countdown.

## Collaboration features

- Ghost avatars at each user's camera, with a name label above, drawn through
  walls at reduced opacity. In 2D views, a ghost icon with a facing arrow.
  Presence goes through an ephemeral channel at 10-20 Hz with interpolation.
- Colored selection highlights; soft claims while dragging.
- Chat per room: plain text, rate-limited, last ~200 messages kept, clickable
  "share view" and "share selection" chips, local mute, owner/admin delete.
- Pinned 3D comments (later).

## Safety on an open, listed instance

Name length limit and filter, Report button, admin delist/delete, per-IP rate
limits on room creation, per-room storage cap, upload validation (decode, strip
metadata, size limits), blobs served with `nosniff`.

## Roadmap

| Phase | Goal |
|---|---|
| 0 | `mapcore`: parse/serialize Valve and Standard, lossless round-trip (done) |
| 1 | Brush geometry, FGD and GameConfig parsing, read-only 3D viewer (done) |
| 2 | Editor tools: create/move (basic, done); rotate/scale/resize, face and texture tools, entity palette, layers, groups (open) |
| 3 | Multiplayer: sync, rooms, presence, per-user undo and chat (done) |
| 4 | Texture uploads and replace, history and checkpoints (done); export bundles |
| 5 | Admin and persist, public maps (done); clip/vertex/CSG tools, linked groups, comments |
