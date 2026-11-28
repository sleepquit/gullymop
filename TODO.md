# TODO

Notes for picking the project up again. Roughly in priority order within each
section. See README.md for what exists and docs/DESIGN.md for the design.

## Deployment

Done: `pnpm build` + `pnpm start` on plain Node, Dockerfile and compose,
systemd unit, Caddy and nginx examples, backup script, CI, idle rooms
unloaded from memory, load test (see docs/DEPLOY.md). Still open:

- Try it on a real small VPS (the load numbers are from a dev container).
- A smaller in-memory form for big maps (about 27 KB per brush in Yjs today).
- Optional metrics endpoint (Prometheus) beyond `/api/health`.

## Editor completeness

Done: TrenchBroom layout and look (pastel CDE), centered toolbar option,
movable inspector tabs, preferences with key rebinding, 3D + 2D views,
camera and selection controls, drawing, moving, extrusion, flip and 90°
turns, Brush, Clip, Vertex, Edge, Face, Rotate, Scale and Shear tools, CSG,
face selection and texture alignment, layers, groups, hide/isolate, select
touching/inside/tall, replace texture, smart flags and color editors,
context menu, paste at the mouse, undo restoring the selection, entity
link lines, selection dimensions in 2D, select by line number, move camera
to, point and portal files, group bounds, extrude split, sliding faces, Sweep tool, Standard-format texture lock, matching clip planes, UV editor with justify, linked groups, touch gestures, compass.

Still to do, roughly in order of how much TrenchBroom users will miss them:

- A 3D handle for the sweep cap (keys, dragging and the info bar place it today).
- Texture alignment shortcuts in 2D views; a rotation handle and origin in
  the UV editor.
- Linked groups: protected properties and Extract Linked Groups; renaming
  groups from the Map tab.
- Camera bookmarks.
- Model display for point entities; map bounds.
- Selection spikes and dimensions in 3D, move trace line.

## Collaboration and history

- Concurrent moves of the same brush are last writer wins; consider a soft
  claim while dragging.
- History: thinning over time, "revert by person", "recently deleted" panel,
  timeline overlay.
- Export bundles (map + textures + config) and an "unexported changes" warning
  on leaving.

## Safety and moderation (before an open public instance)

- Name length limit and filter, Report button, admin review queue.
- Texture uploads: re-encoding to strip metadata (type is sniffed from the
  bytes and the header's size is checked; there is no image decoder on the
  server yet).
- Per-room storage caps beyond textures; per-IP limits on chat.

## Public maps

- Thumbnails, search/sort, report button.

## Performance

- Edits on a 3,000-brush map rebuild in about 50 ms (software GL): reading
  the shared map and brush geometry are cached per brush; the GPU buffers are
  still rebuilt whole. Next: per-layer/texture batches that only change when
  their brushes do (10,000 brushes: about 90 ms per edit, mostly copying
  vertex arrays), and a test with several editors on a large map.

## Format and compatibility

- Quake 2 `.wal` textures and `.pk3` (zip) archives.
- Duplicate property keys in a `.map` entity collapse on import.
- Quake 2/3 and Hexen 2/Daikatana variants beyond preserving them.
- Games with their own texture/material systems (more `GameConfig.cfg` fields).

## Project

- Choose a license (GPLv3 or AGPL would allow porting TrenchBroom code).
  Note: the Sweep tool's math (`apps/client/src/sweep.ts`) follows
  TrenchBroom's SweepToolUtils closely, and TrenchBroom is GPLv3; with a
  non-GPL license that file should be rewritten from the manual instead.
- Pick a final name (working titles: Gullymop, "Trenchcoat").

## Dev notes

- Browser checks are done with Playwright and headless Chrome (software GL)
  against the dev servers, using `window.__gullymop` (viewer, store, edit
  commands, rebuild timings); the scripts are not committed. Use two separate
  browser launches for two-user tests.
- Tests: mapcore 90, doc 29, client 59, server 70 (CI runs them, builds, and
  starts the bundle and the Docker image).
- `apps/server/scripts/load.ts` is the server load test (see docs/DEPLOY.md).
