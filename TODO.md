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

- Resize brushes (face and edge handles), rotate, scale, flip.
- Create entities from the FGD (palette, defaults, property list driven by the
  FGD, choices and flags widgets). The inspector shows only existing keys now.
- Face and texture tools: select faces, alignment (offset, scale, rotation,
  fit, align to face), copy/paste texture, texture browser.
- Layers and groups: create, rename, move items between them, hide/lock
  (read-only today; TrenchBroom data is preserved).
- Duplicate, copy/paste between rooms, grid size control, snapping settings.
- 2D views (top, side) with the ghost icons from the design.
- Clip, vertex, edge and CSG tools; linked groups; pinned 3D comments.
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
- Screenshots in the README.

## Dev notes

- Browser tests so far were done by hand and with headless Chrome via
  puppeteer-core (scripts were not committed). Use two separate browser
  launches for two-user tests; a second tab in the same browser gets no frames.
- Tests: mapcore 73, doc 24, server 60, client 17.
