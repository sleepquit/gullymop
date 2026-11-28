# Gullymop

A browser-based, real-time collaborative map editor for people who build levels
in [TrenchBroom](https://trenchbroom.github.io/). Think "Google Sheets for
TrenchBroom": several people in one room, editing the same map at once, with
the `.map` file as the format you can always take away.

> Status: early. The `mapcore` library can read and write `.map` files, compute
> brush geometry and texture coordinates, and read FGD and `GameConfig.cfg`
> files. There is no editor, viewer or server yet.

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
| `packages/mapcore` | `.map` model, parser and serializer, brush geometry, FGD and `GameConfig.cfg` readers (TypeScript) |
| `apps/server` | *(planned)* room server: sync, persistence, chat, admin |
| `apps/client` | *(planned)* browser editor |

## Development

Requires Node 20+ and pnpm.

```sh
pnpm install
pnpm test        # run all tests
pnpm typecheck
```

### Check your own maps

Point the round-trip tool at maps saved by TrenchBroom. Files should come back
byte-identical; anything else is a bug worth reporting.

```sh
pnpm --filter @gullymop/mapcore roundtrip path/to/level.map
```

## License

Not chosen yet.
