# voxelhub

The account, lobby and room service for Voxel Sandbox (Go, standard library +
`golang.org/x/crypto`). It does **not** run the game: game servers register with
it and verify the tickets it signs.

Accounts, sessions, rooms and join tickets. Accounts and refresh tokens live in
Postgres (`HUB_DATABASE_URL`); rooms are in memory. Deployment: see `../DEPLOY.md`.

## Run

```powershell
cd server-go
$env:HUB_DEV = "1"; go run ./cmd/hub -dev          # :8091, dev secret, ephemeral key
go test -race ./...
```

Production needs `HUB_SERVER_SECRET` (16+ chars), `HUB_DATABASE_URL` (Postgres; the
hub refuses to start without it unless `-dev`) and `-key hub.key` (created on first
start, keep it private and backed up: losing it logs everyone out).
Flags: `-addr -key -db -origins -official -max-rooms -empty-ttl -hash-concurrency -trust-proxy -dev`.

The Postgres store creates its own `hub_*` tables on start (safe to share a database with
the game server). Its tests run the same conformance suite as the memory store and are
skipped unless a database is given:

```powershell
$env:HUB_TEST_DATABASE_URL = "postgres://user:pass@localhost:5432/dbname"; go test -race ./...
```

## API

JSON in and out. Errors are `{"error": "<message>", "code": "<stable code>"}`.
Authenticated routes need `Authorization: Bearer <accessToken>`.

| Route | Purpose |
|---|---|
| `POST /api/auth/register` `{username,password}` | create account, returns session |
| `POST /api/auth/login` `{username,password}` | returns session |
| `POST /api/auth/refresh` `{refreshToken}` | rotate: new access + refresh token |
| `POST /api/auth/logout` `{refreshToken}` | revoke that login |
| `GET /api/me`, `PUT /api/me/profile` `{displayName,skinColor}` | onboarding data |
| `GET /api/rooms`, `POST /api/rooms` `{name,visibility,capacity}` | lobby / create room |
| `GET /api/rooms/{code}`, `DELETE /api/rooms/{code}` | one room / delete (owner) |
| `POST /api/rooms/{code}/join` | returns `{ticket, wsUrl, expiresIn, room}` |
| `POST /api/rooms/{code}/bans` `{userId}`, `DELETE .../bans/{userId}` | owner moderation |
| `POST /api/servers/heartbeat` | game servers only (shared secret) |
| `GET /.well-known/jwks.json` | public key for verifying tickets |

A session is `{accessToken, refreshToken, expiresIn, user}`. Access tokens last
15 minutes, refresh tokens 30 days and are single use (reusing an old one
revokes that whole login). Private rooms are joined by their 6-character code
and never listed. Guests do not touch the hub: solo play is entirely client-side.

## Contract with the game server

Implemented for the Node game server in `../server/` (`hubLink.js` for the
ticket check and heartbeat, `gameRoom.js` for one world, `index.js` for routing).
Any other game server must do the same:

1. Every ~4 s: `POST /api/servers/heartbeat` with `Authorization: Bearer <HUB_SERVER_SECRET>` and
   `{id, name, wsUrl, maxRooms, fixedRooms:[code...], rooms:[{code, players:[userId,...]}]}`.
   `maxRooms` caps how many rooms the hub may place on the server (0 = no cap);
   `fixedRooms` are official worlds it hosts permanently. List every room you
   hold, empty ones too. The reply is `{close:[roomCode...], kick:[{room,userId}...]}`:
   shut those rooms down / remove those players. A room the hub does not know
   is told to close, which is how a deleted room is cleaned up.
2. On the WebSocket `hello`, the client sends the `ticket`. Verify it with the
   Ed25519 key from `/.well-known/jwks.json` (alg must be `EdDSA`), and check:
   `iss == "voxelhub"`, `aud == "game"`, not expired, `jti` not seen before
   (single use), and `srv` is this server's id (a ticket is bound to the game
   server the hub placed the room on). Take the player's identity from the
   claims: `sub` (user id), `name`, `skin`, and the room from `room`. Never
   trust a name or room the client sends.
3. Create a player room lazily on the first valid ticket for it (refuse when
   you are at `maxRooms`); official rooms exist from boot.

### Running the Node game server against the hub

```powershell
$env:HUB_URL = "http://localhost:8091"; $env:HUB_SERVER_SECRET = "dev-secret"
node index.js --port=8081 --room=MAIN                  # from ../server; official room MAIN + up to 20 player rooms
node index.js --port=8082 --room= --max-rooms=50       # a server for player rooms only
```

Options: `--room=A,B` official rooms this server hosts (default `MAIN`, empty = none),
`--max-rooms=N` total rooms it will hold (default 20), `--ws-url` / `PUBLIC_WS_URL`
the address players are sent to. Run exactly one server per official room.

Official rooms are saved (Postgres or the JSON file, keyed `<server id>:<CODE>`).
**Player rooms are memory only**: when the hub deletes a room the server drops
its world, and a room that sits empty keeps its world only until the hub deletes
it (`-empty-ttl`, 10 minutes by default). Rooms cost about 0.6 MB each at start,
plus whatever players explore (the server never unloads chunks), so size
`--max-rooms` accordingly.

Without `HUB_URL` the game server behaves as before: one world, unauthenticated,
old registry. In hub mode saved positions and arcade stats are keyed by account id, not name.
One connection per account is enforced per game server (a second join closes the
first with code 4002); it is not enforced across servers yet.
Close codes the client may see: 4002 signed in elsewhere, 4003 bad ticket,
4004 removed by the room owner, 4005 room closed, 4006 room unavailable,
4007 no hello in time, 4008 too many messages, 1009 frame too large,
1013 too many connections from this address.

### Hardening the game server (what it enforces, what you must do)

Every byte from a client is untrusted. `server/guard.js` holds the limits:

- **Input is validated.** A frame must be a JSON object with a string `type`
  (anything else is ignored, never thrown on), at most 16 KiB. Player
  coordinates must be real, in-range numbers; `"Infinity"` or `1e300` used to
  freeze the whole server in an endless loop, and a bare `null` message used to
  crash the process. Both are covered by `abuse` tests (see below).
- **Rates.** 60 messages/s per connection (a real client sends ~15/s) or it is
  disconnected (4008); chat, block edits and death reports are limited per player;
  a room remembers at most 100 000 edited blocks (player rooms) / 1 000 000 (official).
- **Connections.** At most 20 per client address (`--max-conn-per-ip`) and 2000
  overall; a socket must say hello within 10 s; dead peers are dropped by
  ping/pong; a client that falls 4 MiB behind is disconnected instead of buffered for.
- **Browser origins** (hub mode): only origins in `--origins` / `GAME_ORIGINS`
  (default `http://localhost:3000,http://127.0.0.1:3000`; `*` = any) may open a
  socket. Set it to your site's address in production.
- **Legacy mode (no `HUB_URL`) has no authentication**, so it listens on
  127.0.0.1 only. `--host=0.0.0.0` opens it to the network on purpose.

**TLS (`wss://`) is not done in this process.** Put a reverse proxy in front
that terminates TLS and forwards WebSockets (for example Caddy:
`play.example.com { reverse_proxy /game* localhost:8081 }`), start the game
server with `--ws-url=wss://play.example.com/game` and `--trust-proxy` (so the
per-address limit sees the real client address, taken from the last
`X-Forwarded-For` entry the proxy appended), and make sure clients cannot reach
the game server's own port directly. Never use `--trust-proxy` without such a proxy.

Not covered yet: there is no movement-speed or teleport check (a modified
client can still walk through walls or edit blocks anywhere within reach of the
position it claims) and combat damage is still client-reported (clamped, rate
limited). Those are anti-cheat, not availability, and need game design decisions.

## Decisions and limits worth knowing

- Passwords: argon2id (64 MiB, 2 passes), at most N hashes at once. Accounts
  from the old Node registry can be imported (`accounts.ImportLegacy`); their
  scrypt hash verifies once and is replaced by argon2id on first login.
- Usernames are unique ignoring case. Minimum password length is 6 (same as the
  old registry). There is no password recovery until email is added.
- The refresh token is returned in the JSON body. Whether the browser keeps it
  in memory or in an httpOnly cookie is still undecided.
- Accounts and refresh tokens are in Postgres and the signing key is a file, so a hub
  restart keeps everyone logged in. Rooms are still in memory: a restart drops
  player rooms (official worlds come back from config). Worlds are not saved
  when a room empties or its game server dies; that is still an open decision.
- Logout kills the refresh token; an already-issued access token works until it
  expires (15 min).
