# Deploying gullymop

gullymop is one Node process. It serves the web app, the HTTP API and the
WebSocket (`/ws`) on one port and keeps everything in one data folder. Put a
reverse proxy with HTTPS in front of it and back up the data folder.

Files for everything below are in [`deploy/`](../deploy) and the
[`Dockerfile`](../Dockerfile).

## Pick a way to run it

### A: Docker (simplest)

```sh
git clone https://github.com/sleepquit/gullymop && cd gullymop
docker compose -f deploy/compose.yaml up -d --build
```

The container runs as the unprivileged `node` user, keeps its data in the
`gullymop-data` volume (mounted at `/data`), listens on `127.0.0.1:8787` only
and has a health check. Add an admin:

```sh
docker compose -f deploy/compose.yaml exec gullymop node server/cli.js add <username>
```

To update: `git pull && docker compose -f deploy/compose.yaml up -d --build`.

### B: systemd on the machine

Needs Node 20 or newer and pnpm (`corepack enable` gives you the right pnpm).

```sh
sudo useradd --system --home /var/lib/gullymop --shell /usr/sbin/nologin gullymop
sudo git clone https://github.com/sleepquit/gullymop /opt/gullymop
cd /opt/gullymop && sudo pnpm install --frozen-lockfile && sudo pnpm build
sudo cp deploy/gullymop.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now gullymop
```

`pnpm build` writes the web app to `apps/client/dist` and bundles the server
into `apps/server/dist`. The bundle runs on plain Node with no TypeScript
tooling: `pnpm start` (or `node apps/server/dist/main.js`). The unit runs as
the `gullymop` user, listens on `127.0.0.1:8787`, keeps data in
`/var/lib/gullymop` and can write nothing else. Settings from the README's
*Configuration* table go in `/etc/gullymop.env`, one `NAME=value` per line.

Add an admin (the CLI asks for the password):

```sh
cd /opt/gullymop && sudo -u gullymop GULLYMOP_DATA_DIR=/var/lib/gullymop node apps/server/dist/cli.js add <username>
```

To update: `git pull && pnpm install --frozen-lockfile && pnpm build && sudo systemctl restart gullymop`.
The server saves every room when it stops, so restarts lose nothing.

Never run the server as root. It needs no privileges: the proxy owns ports 80
and 443.

## HTTPS and the reverse proxy

Run the server with `GULLYMOP_TRUST_PROXY=1` (both setups above already do)
so it reads client addresses and HTTPS from the proxy's `X-Forwarded-*`
headers. Without it, every visitor looks like `127.0.0.1` and shares one rate
limit. Don't set it if the server is reachable without the proxy.

- **Caddy** ([`deploy/Caddyfile`](../deploy/Caddyfile)): put in your domain
  and Caddy gets and renews the certificate itself. WebSockets need no
  extra settings.
- **nginx** ([`deploy/nginx.conf`](../deploy/nginx.conf)): get a certificate
  with `certbot --nginx -d your.domain`. The config forwards the WebSocket
  upgrade on `/ws`, keeps idle editor connections open for an hour, and
  allows 10 MB request bodies (maps up to 8 MB, textures up to 4 MB by
  default). Raise `client_max_body_size` if you raise those limits.

For Prometheus, set `GULLYMOP_METRICS_TOKEN` and scrape `/metrics` with that
token as a Bearer token (rooms, loaded rooms, editors, spectators, edits,
chat messages, joins, uploads, reports, memory, uptime).

After it is up, check `https://your.domain/api/health`. It answers
`{"ok":true,"rooms":…,"loaded":…,"memoryMB":…}`.

## Backups

Everything lives in the data folder (`GULLYMOP_DATA_DIR`):

| Path | What | Lose it and… |
|---|---|---|
| `rooms/<id>.ydoc` | Each room's map (Yjs state) | the map is gone |
| `rooms/<id>.json` | Room settings, chat, checkpoint list, owner key hash | the room is gone |
| `rooms/<id>.cp.*.json.gz` | Checkpoints (saved copies of the map) | its history is gone |
| `blobs/` | Uploaded textures, named by their SHA-256 hash | textures go missing |
| `admins.json` | Admin accounts (hashed passwords) | re-add admins |
| `reports.json` | Reports waiting for an admin | the queue is empty |
| `activity.json` | Daily visit and use totals, recent events (admin page) | the history starts over |
| `secret.key` | Signs join tickets and admin sessions | everyone has to join again; nothing else |

Every file is written to a temporary name and renamed into place, so copying
the folder while the server runs is safe. [`deploy/backup.sh`](../deploy/backup.sh)
makes a dated `.tar.gz` and keeps the newest few:

```sh
# daily at 04:17, keep 14
17 4 * * * /opt/gullymop/deploy/backup.sh /var/lib/gullymop /var/backups/gullymop 14
```

For Docker, back up the volume the same way, for example
`docker run --rm -v gullymop-data:/data -v /var/backups/gullymop:/out alpine tar -czf /out/gullymop-$(date +%F).tar.gz -C /data .`

To restore, stop the server, unpack an archive into an empty data folder, and
start it again. Copy backups off the machine: they hold every map, and
`secret.key` and `admins.json` are sensitive.

## Memory and sizing

A room's map is only held in memory while someone is in it, and for two
minutes after the last person leaves. Then it is saved and dropped. Idle rooms
cost disk space, not memory, and restarting costs nothing.

Measured with `apps/server/scripts/load.ts` (bundled server, Node 22), with
four editors per room each moving a brush and their cursor four times a second:

| Busy rooms | Map size | Server memory (RSS) |
|---|---|---|
| 0 (30 stored) | – | 67 MB |
| 10 | 1,500 brushes each | about 490 MB on joining, 730 MB after 40 s of nonstop edits |
| 1, with 8 editors | 10,000 brushes | about 580 MB, steady over 40 s of edits |

That is roughly 45–70 MB per busy room with a large map (the shared map plus
the plain copy kept for *Recently deleted*; the shared map takes about 15 KB
a brush); the starter room is a few MB. Memory grows while people edit (the
map keeps its edit history) and is freed when the room empties.
Rooms nobody is in are dropped from memory, so stored rooms cost nothing.
A 1 GB VPS comfortably holds about ten busy rooms with large maps, or many
more with small ones. Node keeps memory it has freed for
reuse, so after a busy spell the number stays high but stops growing. Watch
`memoryMB` on `/api/health`, and lower `GULLYMOP_MAX_ROOMS` or
`GULLYMOP_MAX_MAP_BYTES` on a small machine.

Try it on yours:

```sh
GULLYMOP_CREATES_PER_HOUR=100 pnpm start &   # a scratch data folder is best
PORT=8787 ROOMS=10 EDITORS=4 BRUSHES=1500 SECONDS=60 PID=$(pgrep -f dist/main.js) \
  pnpm --filter @gullymop/server exec tsx scripts/load.ts
```
