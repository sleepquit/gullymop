# TODO

What is done and what is still open, by area, roughly in priority order
within each section. See README.md for what exists and docs/DESIGN.md for the
design. Ideas and bug reports are welcome as issues.

## Deployment

Done: `pnpm build` + `pnpm start` on plain Node, Dockerfile and compose,
systemd unit, Caddy and nginx examples, backup script, CI, idle rooms
unloaded from memory, load test (see docs/DEPLOY.md), running on a small
VPS behind Caddy alongside another Node app, admin activity page.

## Editor completeness

Done: TrenchBroom layout and look (pastel CDE), centered toolbar option,
movable inspector tabs, preferences with key rebinding, 3D + 2D views,
camera and selection controls, drawing, moving, extrusion, flip and 90°
turns, Brush, Clip, Vertex, Edge, Face, Rotate, Scale and Shear tools, CSG,
face selection and texture alignment, layers, groups, hide/isolate, select
touching/inside/tall, replace texture, smart flags and color editors,
context menu, paste at the mouse, undo restoring the selection, entity
link lines, selection dimensions in 2D, select by line number, move camera
to, point and portal files, group bounds, extrude split, sliding faces, Sweep tool, Standard-format texture lock, matching clip planes, UV editor with justify, linked groups, touch gestures, compass, camera bookmarks, soft map bounds, 3D dimensions, move trace line and spikes, texture keys in 2D views, UV rotation handle and origin, a 3D handle for the sweep cap, protected properties and Extract Linked Groups, a group list in the Map tab, Quake and Half-Life `.mdl`, `.md2`, `.md3` and `.bsp` models for point entities (also shown in the entity browser), Quake 3 shader images.

Also done (from real use): grid lines on faces in 3D, a read-only Map text
tab with find, chat over the views, Walk Mode with per-person collision
rules, the Scale tool in 3D.

Nothing big is left here; model animation and Half-Life models whose
textures live in a separate `…T.mdl` file (drawn untextured) are the gaps.

## Collaboration and history

Done: soft claims for mouse and keyboard moves, extrusion and tool drags
(one-shot edits such as CSG are simply applied in order), revert by person,
a checkpoint timeline, a "not downloaded" warning on rooms that expire soon.

## Safety and moderation (before an open public instance)

- Nothing open. Uploads are sniffed by content, size-checked from the header
  and stripped of metadata; a full re-encode would need an image decoder on
  the server.

## Public maps

Done: admins can feature public maps (listed first, with a badge); owners
can tag them (up to five), and the list can be filtered by tag.

## Performance

Done: the scene is batched by layer, texture and 1024-unit region, and each
batch is fingerprinted by the (unchanged, frozen) brush objects in it, so an
edit refills and re-uploads only the batches it touched; brushes take
about 15 KB of server memory instead of 26. An edit on a
10,000-brush map now rebuilds in about 40 ms (software GL; it was 90 ms).
Eight editors on one 10,000-brush map converge and hold steady (see
docs/DEPLOY.md). Going below 15 KB a brush would mean storing whole brushes
as single values, losing per-face merging.

## Format and compatibility

Done: Quake 3 patches and brush primitives are drawn and kept byte for
byte, move/turn/flip/scale with the selection, patch control points are
Vertex tool handles, and brush primitives can be converted to ordinary
brushes (alignment reset) for the clip and CSG tools. A turned brush
primitive keeps its texture matrix, so its texture does not turn with it.

## Project

Done: the name is gullymop (a gully is a trench, a mop is a broom).

## Dev notes

- Browser checks are done with Playwright and headless Chrome (software GL)
  against the dev servers, using `window.__gullymop` (viewer, store, edit
  commands, rebuild timings); the scripts are not committed. Use two separate
  browser launches for two-user tests.
- Tests: mapcore 118, doc 34, client 70, server 87 (CI runs them, builds, and
  starts the bundle and the Docker image).
- `apps/server/scripts/load.ts` is the server load test (see docs/DEPLOY.md).
