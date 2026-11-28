# TODO

Notes for picking the project up again. Roughly in priority order within each
section. See README.md for what exists and docs/DESIGN.md for the design.

## Next up: deployment

- Production start without `tsx` (compile the server, or run `tsx` under a
  process manager); a single `pnpm build` + `start` path.
- Reverse proxy examples (Caddy, nginx) with HTTPS and WebSocket upgrade;
  document `GULLYMOP_TRUST_PROXY=1`.
- systemd unit (or Docker/compose) and a note on running as a non-root user.
- Backups: what in `data/` matters (`rooms/`, `blobs/`, `admins.json`,
  `secret.key`).
- Try it on a real small VPS and note memory use with a few busy rooms.

## Editor completeness

Done: TrenchBroom layout and look (pastel CDE), centered toolbar option,
movable inspector tabs, preferences with key rebinding, 3D + 2D views,
camera and selection controls, drawing, moving, extrusion, flip and 90°
turns, Brush, Clip, Vertex, Edge, Face, Rotate, Scale and Shear tools, CSG,
face selection and texture alignment, layers, groups, hide/isolate, select
touching/inside/tall, replace texture, smart flags and color editors,
context menu, paste at the mouse.

Still to do, roughly in order of how much TrenchBroom users will miss them:

- Sweep tool (Y); extrude split (Ctrl + Shift + drag) and stamping; moving a
  face sideways (Alt + Shift + drag); the clip tool's "matching plane".
- UV editor view in the Face tab (dragging the texture on a picture of the
  face); justify buttons; texture alignment shortcuts in 2D views.
- Standard-format texture lock for rotation, scale and shear (Valve is exact;
  Standard faces keep their alignment numbers, so the texture slides).
- Linked groups; group bounds drawn in 2D; renaming groups from the Map tab.
- Select by line number; Move Camera to…; camera bookmarks (. and ,).
- Point files and portal files (leak tracing); entity links (target and
  targetname lines); model display for point entities; map bounds.
- Undo restores the previous selection (today undoing a CSG or hollow leaves
  nothing selected).
- Selection spikes and dimensions overlay in 3D, compass, move trace line.
- Touch and pen input.

## Collaboration and history

- Concurrent moves of the same brush are last writer wins; consider a soft
  claim while dragging.
- Chat extras: "share view" and "share selection" chips, mute, owner/admin delete.
- History: thinning over time, "revert by person", "recently deleted" panel,
  timeline overlay.
- Seat hold of about 2 minutes after disconnect (seats free immediately now).
- Awareness identity (name, color) is trusted from the client.
- Export bundles (map + textures + config) and an "unexported changes" warning
  on leaving.

## Safety and moderation (before an open public instance)

- Name length limit and filter, Report button, admin review queue.
- Texture uploads: decode and re-encode, strip metadata, reject odd files.
- Editors can write arbitrary entries to the texture manifest (extensions are
  allowlisted, hashes are not checked against existing blobs).
- Per-room storage caps beyond textures; per-IP limits on chat.

## Public maps

- The viewer is a snapshot loaded once and does not refresh while the room
  changes.
- The non-owner view of the Public map panel has not been browser-tested.
- Thumbnails, search/sort, report button.

## Performance

- The viewer rebuilds the whole scene on each change; make it incremental.
- Large maps: test with a few thousand brushes and several editors.

## Format and compatibility

- `.wad` and `.pak` texture packages.
- Duplicate property keys in a `.map` entity collapse on import.
- Quake 2/3 and Hexen 2/Daikatana variants beyond preserving them.
- Games with their own texture/material systems (more `GameConfig.cfg` fields).

## Project

- Choose a license (GPLv3 or AGPL would allow porting TrenchBroom code).
- Pick a final name (working titles: Gullymop, "Trenchcoat").
- Contribution notes, issue templates, CI running `pnpm test` and `typecheck`.

## Dev notes

- Browser tests so far were done by hand and with headless Chrome via
  puppeteer-core (scripts were not committed). Use two separate browser
  launches for two-user tests; a second tab in the same browser gets no frames.
- Tests: mapcore 87, doc 28, server 60, client 40.
- `window.__gullymop` exposes the viewer, store and edit commands for scripted
  browser checks.
