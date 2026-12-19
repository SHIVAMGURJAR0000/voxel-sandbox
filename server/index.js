// Multiplayer game server. One process hosts one or more independent worlds
// ("rooms", see gameRoom.js); this file owns what is shared between them: the
// WebSocket listener, routing each connection to its room, the global tick, the
// periodic save, and the link to the hub / registry.
//
// Two modes:
//   - Hub mode (HUB_URL set): players present a join ticket signed by the Go hub
//     (../server-go). The ticket names the room and the player's identity, so
//     nothing the client says about who it is or where it goes is trusted. Official
//     rooms (--room) exist from boot and are saved; player-created rooms are
//     created on the first ticket and live in memory only, until the hub says the
//     room is gone. --max-rooms bounds how many a process will hold.
//   - Legacy mode (no HUB_URL): one world, no authentication, old registry
//     heartbeat. Unchanged behaviour for local play.
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { GameRoom, MOB_TICK_MS } from './gameRoom.js';
import { HubLink } from './hubLink.js';
import { LIMITS, TokenBucket, ConnectionLimiter, parseMessage, clientIp, originAllowed, logLimited } from './guard.js';

// Identifies this server instance among however many are running side by
// side - isolates its persisted world/arcade-stats/player profiles from every
// other instance sharing the same Postgres database (db.js's server_id columns)
// and gives it its own world-<id>.json in the file-fallback path. Passed as
// `--name="Survival World"` / `--id=survival` on the command line rather than an
// env var so npm scripts stay simple and Windows-compatible.
function parseArg(flag, fallback) {
  const prefix = `--${flag}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}
const PORT = Number(parseArg('port', process.env.PORT || 8081));
const SERVER_NAME = parseArg('name', 'Default World');
const SERVER_ID = parseArg('id', SERVER_NAME.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
const SERVER_MODE = parseArg('mode', 'both'); // 'survival' | 'arcade' | 'both' - advertised to the registry, doesn't restrict connections
const REGISTRY_URL = process.env.REGISTRY_URL || 'http://localhost:8090';

// ---- Hub mode ----
const HUB_URL = process.env.HUB_URL || '';
const HUB_SERVER_SECRET = process.env.HUB_SERVER_SECRET || '';
// Official rooms this server hosts permanently, e.g. --room=MAIN or --room=MAIN,PVP1 (none: --room=)
const FIXED_ROOMS = [...new Set(parseArg('room', 'MAIN').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))];
const MAX_ROOMS = Math.max(FIXED_ROOMS.length, Number(parseArg('max-rooms', 20)) || 20);
const PUBLIC_WS_URL = parseArg('ws-url', process.env.PUBLIC_WS_URL || `ws://localhost:${PORT}`);
if (HUB_URL && !HUB_SERVER_SECRET) {
  console.error('[server] HUB_URL is set but HUB_SERVER_SECRET is not - refusing to start without the shared secret.');
  process.exit(1);
}
const ROOM_CODE_RE = /^[A-Z0-9_-]{1,16}$/;

// ---- Production guards ----
// NODE_ENV=production (set by the Docker image) means "this is reachable by strangers".
// Refuse to start in the two configurations that are only acceptable on a dev machine:
// no authentication (a client could claim any name), and no database (worlds, profiles
// and stats would live in a container file and vanish with the container).
const PRODUCTION = process.env.NODE_ENV === 'production';
if (PRODUCTION && !HUB_URL) {
  console.error('[server] NODE_ENV=production requires HUB_URL (hub mode). Legacy mode has no authentication and must not be exposed.');
  process.exit(1);
}
if (PRODUCTION && !process.env.MC_DATABASE_URL) {
  console.error('[server] NODE_ENV=production requires MC_DATABASE_URL, otherwise worlds are only saved to a local file that is lost with the container.');
  process.exit(1);
}

// ---- Network exposure ----
// Legacy mode has no authentication (a client can claim any name), so by default
// it only listens on this machine. --host=0.0.0.0 opens it to the network on purpose.
// Hub mode needs a valid ticket for everything, so it listens on all interfaces.
const HOST = parseArg('host', HUB_URL ? '' : '127.0.0.1') || undefined;
// Browser origins allowed to open a socket (hub mode only; `*` = any). Requests with
// no Origin header are not from a browser page and are not blocked by this.
const ORIGINS = parseArg('origins', process.env.GAME_ORIGINS || 'http://localhost:3000,http://127.0.0.1:3000')
  .split(',').map((s) => s.trim()).filter(Boolean);
// Behind your own TLS-terminating reverse proxy (which is where wss:// comes from),
// read the client address it forwards. Never set this when clients can reach the server directly.
const TRUST_PROXY = process.argv.includes('--trust-proxy');
const connLimiter = new ConnectionLimiter(Number(parseArg('max-conn-per-ip', LIMITS.maxConnPerIp)) || LIMITS.maxConnPerIp, LIMITS.maxConnTotal);

// ---- Rooms ----
const rooms = new Map(); // CODE -> GameRoom
const creating = new Map(); // CODE -> Promise<GameRoom>, so two joins to a new room share one creation
const warnedClose = new Set();

function totalPlayers() {
  let n = 0;
  for (const r of rooms.values()) n += r.players.size;
  return n;
}

/** The room for `code`, creating it if the hub sent a player there first and there is space. */
async function roomFor(code) {
  const existing = rooms.get(code);
  if (existing) return existing;
  const pending = creating.get(code);
  if (pending) return pending;
  if (rooms.size + creating.size >= MAX_ROOMS) throw new Error('this game server is full');
  const p = new GameRoom({ code, persistenceId: `${SERVER_ID}:${code}`, persistent: false })
    .init()
    .then((r) => { rooms.set(code, r); return r; })
    .finally(() => creating.delete(code));
  creating.set(code, p);
  return p;
}

// Closes every connection of one hub account, in every room (one connection per account).
function closeUser(userId, code, reason, exceptWs = null) {
  for (const room of rooms.values()) room.kickUser(userId, code, reason, exceptWs);
}

if (HUB_URL) {
  for (const code of FIXED_ROOMS) {
    const room = await new GameRoom({ code, persistenceId: `${SERVER_ID}:${code}`, persistent: true }).init();
    rooms.set(code, room);
  }
} else {
  // Legacy: one world, persisted under the server id exactly as before.
  rooms.set('DEFAULT', await new GameRoom({ code: 'default', persistenceId: SERVER_ID, persistent: true }).init());
}

// Plain HTTP on the same port serves /healthz (for the container health check and the
// load balancer) and answers anything else with 426; WebSocket upgrades go to `wss`.
const httpServer = createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/healthz' || req.url === '/game/healthz')) {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: totalPlayers() }));
    return;
  }
  res.writeHead(426, { 'Content-Type': 'text/plain', Upgrade: 'websocket' });
  res.end('Upgrade Required');
});
httpServer.on('error', (e) => { console.error(`[server] cannot listen on ${HOST || '0.0.0.0'}:${PORT}: ${e.message}`); process.exit(1); });
const wss = new WebSocketServer({
  server: httpServer,
  maxPayload: LIMITS.maxPayload, // ws accepts 100 MiB frames by default
  verifyClient: ({ origin, req }, done) => {
    if (HUB_URL && !originAllowed(origin, ORIGINS)) {
      logLimited(`origin:${origin}`, () => console.warn(`[net] refused a socket from origin ${origin} (allowed: ${ORIGINS.join(', ')})`));
      done(false, 403, 'Forbidden');
      return;
    }
    done(true);
  },
});
httpServer.listen(PORT, HOST);
console.log(`[server] listening on ws://${HOST || 'localhost'}:${PORT}`);

// Drop connections whose peer has silently gone away (closed laptop, dead network),
// so they do not sit in a room as ghost players. ws answers pings by itself.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* closing */ }
  }
}, LIMITS.pingIntervalMs).unref();

// One clock for every room. A room that throws must not stop the others.
setInterval(() => {
  for (const room of rooms.values()) {
    try { room.tick(); } catch (e) { console.error(`[room ${room.code}] tick failed:`, e); }
  }
}, MOB_TICK_MS);

const hubLink = HUB_URL ? new HubLink({
  hubUrl: HUB_URL,
  secret: HUB_SERVER_SECRET,
  serverId: SERVER_ID,
  name: SERVER_NAME,
  wsUrl: PUBLIC_WS_URL,
  maxRooms: MAX_ROOMS,
  fixedRooms: FIXED_ROOMS,
  getRooms: () => [...rooms.values()].map((r) => ({ code: r.code, players: r.playerUserIds() })),
  onKick: (code, userId) => rooms.get(code.toUpperCase())?.kickUser(userId, 4004, 'removed by the room owner'),
  onCloseRoom: (code) => {
    const key = code.toUpperCase();
    const room = rooms.get(key);
    if (!room) return;
    if (FIXED_ROOMS.includes(key)) { // never drop an official world because of config drift
      if (!warnedClose.has(key)) { warnedClose.add(key); console.warn(`[hub] the hub does not know official room ${key}; keeping it`); }
      return;
    }
    rooms.delete(key);
    room.shutdown(4005, 'room closed').catch((e) => console.warn(`[room ${key}] shutdown failed:`, e));
    console.log(`[hub] closed room ${key} (${rooms.size} room(s) hosted)`);
  },
}) : null;

wss.on('connection', (ws, req) => {
  ws.on('error', () => {}); // a socket error is followed by 'close', which does the cleanup
  const ip = clientIp(req, TRUST_PROXY);
  if (!connLimiter.acquire(ip)) {
    logLimited(`conn:${ip}`, () => console.warn(`[net] too many connections from ${ip}; refusing more`));
    ws.close(1013, 'too many connections');
    return;
  }
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  let room = null;
  let me = null;
  let helloStarted = false;
  const msgBucket = new TokenBucket(LIMITS.msgRate, LIMITS.msgBurst);
  // A socket that connects and never says hello would otherwise sit there forever.
  const helloTimer = setTimeout(() => { if (!me) ws.close(4007, 'hello timeout'); }, LIMITS.helloTimeoutMs);

  const refuse = (code, message, closeCode, reason) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', code, message }));
    ws.close(closeCode, reason);
  };

  const handle = async (msg) => {
    if (msg.type === 'hello') {
      if (me || helloStarted) return; // already said hello on this connection - a duplicate would
      // orphan the first id's entry (close() only ever cleans up whatever `me` points to).
      helloStarted = true;

      let username;
      let target;
      let key;
      let identity = null;
      if (hubLink) {
        // Identity and destination come from the signed ticket, not from the message.
        try {
          identity = await hubLink.verifyTicket(msg.ticket);
        } catch (e) {
          console.warn(`[hub] refused a connection: ${e.message}`);
          refuse('bad_ticket', 'Could not verify your join ticket. Go back to the lobby and join again.', 4003, 'bad ticket');
          return;
        }
        if (ws.readyState !== ws.OPEN) return; // left while we were verifying
        const code = String(identity.room).toUpperCase();
        if (!ROOM_CODE_RE.test(code)) { refuse('bad_ticket', 'Bad room in join ticket.', 4003, 'bad ticket'); return; }
        closeUser(identity.sub, 4002, 'signed in from another tab', ws); // one connection per account, server-wide
        try {
          target = await roomFor(code);
        } catch (e) {
          console.warn(`[hub] could not open room ${code}: ${e.message}`);
          refuse('room_unavailable', 'That room is not available right now. Go back to the lobby and try again.', 4006, 'room unavailable');
          return;
        }
        username = String(identity.name || 'Player').slice(0, 20).trim() || 'Player';
        // Display names are not unique and the player picks them, so saved positions
        // and arcade stats belong to the account id.
        key = identity.sub;
      } else {
        target = rooms.get('DEFAULT');
        username = String(msg.username || 'Player').slice(0, 20).trim() || 'Player';
        key = username;
      }

      if (ws.readyState !== ws.OPEN || target.closed) return;
      const mode = msg.mode === 'arcade' ? 'arcade' : 'survival';
      room = target;
      const joined = await room.join(ws, { username, key, userId: identity?.sub || null, skin: identity?.skin || null, mode });
      me = joined;
      if (ws.readyState !== ws.OPEN) { // closed while the profile was loading: undo the join
        room.leave(ws, me);
        me = null;
      }
      return;
    }

    if (!me) return; // must say hello first
    room.handleMessage(ws, me, msg);
  };

  ws.on('message', (raw, isBinary) => {
    if (!msgBucket.take()) {
      logLimited(`flood:${ip}`, () => console.warn(`[net] ${ip} is sending too many messages; disconnecting it`));
      ws.close(4008, 'too many messages');
      return;
    }
    const msg = parseMessage(raw, isBinary);
    if (!msg) return;
    // One bad message must never take the process down: handle() is async, so a
    // throw inside it would otherwise be an unhandled rejection, which kills Node.
    handle(msg).catch((e) => logLimited('handler-error', () => console.error('[server] message handler failed:', e)));
  });

  ws.on('close', () => {
    clearTimeout(helloTimer);
    connLimiter.release(ip);
    if (me) room.leave(ws, me);
  });
});

async function persistAll() {
  for (const room of rooms.values()) if (room.persistent) await room.persistAll();
}

setInterval(() => { persistAll().catch((e) => console.warn('[server] periodic save failed:', e)); }, 10_000);
process.on('SIGINT', async () => { await persistAll(); process.exit(0); });
process.on('SIGTERM', async () => { await persistAll(); process.exit(0); });

// ---- Registry heartbeat (legacy mode) ----
// Every few seconds, tell the registry (see registry.js) this server exists
// and how many players are on it right now. Fire-and-forget: if the registry
// isn't running, this just logs a warning once and keeps retrying: a game
// server must be fully usable standalone even with no registry at all.
let registryWarned = false;
async function sendHeartbeat() {
  try {
    const res = await fetch(`${REGISTRY_URL}/api/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: SERVER_ID,
        name: SERVER_NAME,
        mode: SERVER_MODE,
        wsUrl: `ws://localhost:${PORT}`,
        players: totalPlayers(),
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    registryWarned = false;
  } catch (e) {
    if (!registryWarned) {
      console.warn(`[server] registry heartbeat failed (${e.message}) - "${SERVER_NAME}" won't show up in the server browser until the registry is reachable at ${REGISTRY_URL}. The server itself is unaffected.`);
      registryWarned = true;
    }
  }
}
if (hubLink) {
  hubLink.start(); // replaces the old registry heartbeat
  console.log(`[server] hub mode: official room(s) [${FIXED_ROOMS.join(', ') || 'none'}], up to ${MAX_ROOMS} rooms, for ${HUB_URL}; join tickets are required`);
} else {
  console.warn('[server] no HUB_URL: accepting UNAUTHENTICATED connections (a client can claim any name). Fine for local play, not for a public server.');
  sendHeartbeat();
  setInterval(sendHeartbeat, 4000);
}

console.log(`[server] "${SERVER_NAME}" (id="${SERVER_ID}", mode=${SERVER_MODE}) ready on ws://localhost:${PORT}`);
