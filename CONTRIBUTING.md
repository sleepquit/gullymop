# Contributing to gullymop

Thanks for helping. gullymop aims to feel like TrenchBroom in a browser, with
people editing the same map together, so changes are judged first by "would a
TrenchBroom user feel at home?" and then by "does it still work with several
people editing at once?".

## Getting set up

Node 20 or newer and pnpm (`corepack enable` gives you the right version).

```sh
pnpm install
pnpm --filter @gullymop/server dev      # API and WebSocket on :8787
pnpm --filter @gullymop/client dev      # the web app; open the address it prints
```

## Before you send a change

```sh
pnpm typecheck
pnpm test
```

CI runs both, builds the app and the Docker image, and starts them. Please:

- Keep `.map` round trips exact: a map that is opened and saved without edits
  must come out byte for byte the same (`packages/mapcore` has the fixtures).
- Put geometry and file-format code in `packages/mapcore` and shared-document
  code in `packages/doc`, with tests; keep UI code in `apps/client`.
- Every edit should be one undo step, only undo the person's own changes, and
  merge sensibly when two people edit at the same time.
- Follow TrenchBroom's names, shortcuts and behavior where it has them;
  where gullymop differs, say why in the commit message and in `docs/DESIGN.md`.
- Update `README.md` (what users see) and `TODO.md` (what is left) as you go.

## Trying things in a browser

`window.__gullymop` exposes the viewer, the store, edit commands and rebuild
timings for scripted checks (for example with Playwright and headless Chrome).
Use two separate browser launches for two-person tests; a second tab in the
same browser does not render frames while hidden.

## Reporting a security problem

Please do not open a public issue; see [SECURITY.md](SECURITY.md).

## Where things are

See "Repository layout" in the README and `docs/DESIGN.md` for how the pieces
fit together; `docs/DEPLOY.md` covers running a server.
