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

## Editor completeness (phase 2)

Done in the UI pass: TrenchBroom layout and look, 3D + top/front/side views,
TrenchBroom camera and selection controls, drawing brushes, drag and keyboard
moves with grid snapping, duplicate, copy/paste as `.map` text, grid size,
entity placement from the FGD, FGD-driven property list, texture browser.

Next, roughly in TrenchBroom's toolbar order:

- Face selection (Shift+click) and the face inspector's attribute editor:
  offset, scale, rotation, reset (Shift+R), fit, alignment shortcuts, UV view.
- Resize brushes by dragging faces (TrenchBroom's permanent resize tool).
- Flip (Ctrl+F, Ctrl+Alt+F) and 90° rotation (Alt+arrows); then the rotate,
  scale and shear tools (R, T, G).
- Clip tool (C), then vertex, edge and face tools (V, E, F); CSG (Ctrl+J, K, L,
  Shift+K).
- Layers and groups: create, rename, move items between them, hide/lock
  (Ctrl+G / Ctrl+Shift+G for groups). Layers can be shown and hidden today.
- Smart property editors: flags as checkboxes, colors with a picker.
- Paste at the mouse position (Ctrl+V pastes where the 3D view looks today).
- Map view context menu, move trace line, compass, map bounds, selection
  spikes and dimensions overlay.
- Preferences: user-editable key bindings (the action table is ready for it),
  mouse sensitivity and inversion, fly speed, FOV, theme colors.
- Render only when something changes (the views redraw every frame today).
- Linked groups; pinned 3D comments.
- Verify Standard-format UV projection against real TrenchBroom output.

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
- Tests: mapcore 73, doc 26, server 60, client 38.
- `window.__gullymop` exposes the viewer, store and edit commands for scripted
  browser checks.
