# Deploying

## Option A: free, no credit card (Render + Neon)

Render runs the game (one free Docker service), Neon holds the data (free Postgres).
Neither asks for a card. Your own computer is not involved after the code is uploaded.
Everything runs in a single container (`deploy/render.Dockerfile`), tested under Render's
free limits (512 MB RAM, 0.1 CPU): boots in about 20 s, uses about 130 MB.

1. **GitHub**: create a free account and a new empty repository, then push this project to it.
2. **Neon** (neon.com): sign up, create a project in the region closest to your players
   (for example AWS Singapore). Copy the **connection string** (`postgresql://...?sslmode=require`).
   The pooled or the direct string both work.
3. **Render** (render.com): sign up with GitHub, choose **New > Blueprint**, pick the repository.
   Render reads `render.yaml`. When it asks for `DATABASE_URL`, paste the Neon string.
   Leave `HUB_KEY_B64` alone: Render generates it once and keeps it (it signs logins; if it
   changed, every player would have to sign in again).
4. Wait for the first build (a few minutes). Your game is at `https://voxel-sandbox.onrender.com`
   (or the name Render shows you). Check `https://<that address>/healthz` says `ok`.

What to expect on the free plan:

- The service **sleeps after 15 minutes without traffic**; the next visitor waits about a
  minute for it to wake. Players already connected keep it awake (their game messages count).
- Everything saved is in Neon, so sleeping or redeploying loses nothing except people
  currently in a room (they are disconnected and rejoin) and rooms players created (memory only).
- Register and login take 2-3 seconds (password hashing on a very small CPU).
- Free Render gives about 750 service-hours a month, enough for one service that is awake all month.
- Every visitor looks like the same address to the game's per-address limits (Render's
  proxy sits in front), so those limits are shared by everybody: fine for a community,
  not a defence against one abuser.
- Back up the database from any computer with Docker:
  `docker run --rm postgres:16-alpine pg_dump "<your Neon connection string>" > backup.sql`

Updating: push to GitHub; Render redeploys by itself.

## Option B: your own server (Docker Compose + Caddy)

One machine, one command. Everything runs in Docker behind Caddy, which gets the
HTTPS certificate by itself:

```
browser ──https──▶ Caddy (80/443) ──▶ /            static client
                                  ├─▶ /api/*       hub   (Go: accounts, lobby, join tickets)
                                  └─▶ /game  (wss) game  (Node: the worlds)
                                                    └──▶ Postgres (accounts, worlds, profiles, stats)
```

Only Caddy is reachable from outside. The hub, the game server and the database
have no published ports, and `/api/servers/heartbeat` (hub ⇄ game server) is not
routed publicly.

## What you need

- A Linux VPS with Docker + the compose plugin. **2 vCPU / 2 GB RAM** is a comfortable
  start (hub ≈ 150 MB, game server ≈ 100 MB + about 1 MB per player room + whatever
  players explore, Postgres ≈ 50 MB). Any provider works (Hetzner, DigitalOcean, Linode,
  Lightsail, ...).
- A domain whose A/AAAA record points at it, and ports **80 and 443** open. No domain?
  `<server-ip>.sslip.io` (for example `203.0.113.7.sslip.io`) resolves to that IP and
  gets a real certificate.

This will **not** run on serverless or static hosts (Vercel, Netlify, Cloud Run, Lambda):
the game server is a long-lived WebSocket process holding worlds in memory.

## First deploy

```bash
git clone <your repo> voxel && cd voxel
deploy/bootstrap.sh play.example.com          # writes .env with fresh random secrets
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```

Open `https://play.example.com`. The first request can take a few seconds while Caddy
obtains the certificate. Check everything is healthy:

```bash
docker compose -f docker-compose.prod.yml ps          # all "healthy"
curl https://play.example.com/healthz                  # ok
```

To rehearse on your own machine first: `deploy/bootstrap.sh --local` then the same
`up` command, and open http://localhost:8088.

## Updating

```bash
git pull
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```

Accounts, worlds and the signing key live in Docker volumes and survive this. Players
connected to the game server are dropped for a few seconds (it saves the world on
shutdown). Take a backup first if the change touches the database.

## Backups (do this before you invite anyone)

```bash
deploy/backup.sh            # -> backups/voxel-<time>.sql.gz  and  backups/hub-<time>.key
```

Both files matter: the SQL dump holds accounts and worlds; `hub.key` signs every login,
and without it everybody has to sign in again. Schedule it and copy the files off the
machine, for example daily at 03:15 keeping 14 days locally:

```
15 3 * * * cd /opt/voxel && deploy/backup.sh && find backups -mtime +14 -delete
```

Restore into a running stack:

```bash
zcat backups/voxel-<time>.sql.gz | docker compose -f docker-compose.prod.yml exec -T db psql -U voxel -d voxel
```

(For a clean restore on a fresh machine: bring the stack up once, stop `hub` and `game`,
restore, put the key back with
`docker compose -f docker-compose.prod.yml exec -T hub sh -c 'umask 077; cat > /data/hub.key' < backups/hub-<time>.key`,
start them again.)

## Configuration (`.env`)

| Variable | Meaning |
|---|---|
| `SITE_ADDRESS` | domain Caddy serves and gets a certificate for |
| `PUBLIC_URL` / `PUBLIC_WS_URL` | `https://domain` / `wss://domain/game` — must match what players type; used for CORS, the WebSocket origin check and the CSP |
| `POSTGRES_PASSWORD` | database password (never leaves the Docker network) |
| `HUB_SERVER_SECRET` | shared by hub and game server, 16+ chars |
| `HUB_OFFICIAL` | always-on public worlds, `code=Name[=capacity],...` (default `main=Official World=16`) |
| `GAME_MAX_ROOMS`, `GAME_MEM_LIMIT`, `GAME_HEAP_MB` | how many player rooms one game process holds and its memory budget |

Never commit `.env` (it is in `.gitignore`). Do not rotate `POSTGRES_PASSWORD` by
editing `.env` after the first start: the database keeps the old one.

## Safety nets already in place

- The game server **refuses to start** in production without hub authentication or a
  database, and the hub refuses to start without a database or a strong shared secret,
  so a misconfiguration fails loudly instead of running open or losing data.
- Passwords: argon2id. Logins use short-lived access tokens + single-use rotating refresh
  tokens with reuse detection. Join tickets are signed, single-use and bound to one server.
- Rate limits (hub per address / per account; game server per connection, chat, block
  edits), 16 KiB message cap, per-address connection cap, origin allow-list.
- Strict security headers and a Content-Security-Policy (scripts only from your own site).
- Containers restart automatically, have health checks, and logs rotate (50 MB per service).

## Known limits (be honest with your players)

- **One instance each.** Rooms live in the hub's and game server's memory, so you cannot
  run two copies behind a load balancer. One game process comfortably serves a small
  community, not thousands.
- Player-created rooms are **not saved** (the official world is). A hub restart also
  closes them.
- **No password reset** and no email: a forgotten password means a lost account until
  email is added.
- **No anti-cheat for movement**: a modified client can walk through walls or fly.
  Combat damage is client-reported (clamped and rate limited).
- No monitoring or alerting beyond Docker health checks and `docker compose logs`. A free
  uptime monitor on `https://your.domain/healthz` is the cheapest first step.
- Backups are scripts you schedule; nothing copies them off the machine for you.

## Troubleshooting

| Symptom | Look at |
|---|---|
| Browser says certificate error / site not loading | `docker compose logs web` — DNS not yet pointing here, or ports 80/443 blocked |
| Lobby loads but joining a room fails | `docker compose logs game hub` — `PUBLIC_WS_URL` must be `wss://<domain>/game`, secrets must match |
| "origin" refusals in game logs | `PUBLIC_URL` differs from the address in the browser (www vs bare domain, http vs https) |
| Hub exits at start with a database error | `docker compose logs db`; the hub waits 45 s for Postgres |

## Feature requests (who may answer them)

Players who are logged in can send a request from the game ("Request a feature"); it is stored in
`hub_requests` and `hub_request_messages` (created automatically). To answer them, first **sign up in the
game with your own username**, then set the environment variable `HUB_ADMINS` to that username (Render:
service > Environment; Docker: `.env`) and restart. Set it only after the account exists, otherwise
someone else could register that name. No money moves through the game: you collect it yourself and
press "Mark paid".
