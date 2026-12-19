// Lightweight directory service, separate from any game server:
//   - user accounts (register/login), backed by Postgres (db.js's `users`
//     table) - the same account works to log into any game server below
//   - a live list of currently-running game servers (see index.js's
//     sendHeartbeat), so the landing page's "Explore Servers" browser can
//     show real names/player-counts instead of a hardcoded address field
//
// Deliberately plain Node `http` (no Express/etc.) - this is a handful of
// small JSON endpoints, not worth a new dependency. CORS is wide open
// (`*`) since this is a local dev tool, not a public service.
import { createServer } from 'http';
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { initDb, getUserByUsername, createUser } from './db.js';

const scrypt = promisify(scryptCb);
const PORT = process.env.REGISTRY_PORT ? Number(process.env.REGISTRY_PORT) : 8090;

// How long a game server can go without a heartbeat before the browser
// stops listing it as online - generous relative to index.js's 4s send
// interval so one dropped heartbeat doesn't flicker a server on/off.
const SERVER_STALE_MS = 12_000;
const servers = new Map(); // id -> { id, name, mode, wsUrl, players, lastSeen }

// Sessions are intentionally just an in-memory Map, not a DB table or JWT -
// this is a local dev project with no need to survive a registry restart;
// logging in again is a non-issue. Token itself is 32 random bytes, plenty
// unguessable for this threat model.
const sessions = new Map(); // token -> username

async function hashPassword(password, salt) {
  const buf = await scrypt(password, salt, 64);
  return buf.toString('hex');
}

function safeEqualHex(a, b) {
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(data);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) req.destroy(); // trivial size guard
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

// 3-20 chars, letters/numbers/underscore only - keeps usernames safe to
// display everywhere else in the game (chat, kill feed, scoreboards) without
// needing to sanitize at every call site.
const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;

async function handleRegister(req, res) {
  const { username, password } = await readJsonBody(req);
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    return json(res, 400, { error: 'Username must be 3-20 characters: letters, numbers, underscore only.' });
  }
  if (typeof password !== 'string' || password.length < 6) {
    return json(res, 400, { error: 'Password must be at least 6 characters.' });
  }
  const existing = await getUserByUsername(username);
  if (existing) return json(res, 409, { error: 'That username is already taken.' });

  const salt = randomBytes(16).toString('hex');
  const hash = await hashPassword(password, salt);
  await createUser(username, salt, hash);

  const token = randomBytes(32).toString('hex');
  sessions.set(token, username);
  console.log(`[registry] registered new account "${username}"`);
  json(res, 200, { token, username });
}

async function handleLogin(req, res) {
  const { username, password } = await readJsonBody(req);
  if (typeof username !== 'string' || typeof password !== 'string') {
    return json(res, 400, { error: 'Username and password are required.' });
  }
  const user = await getUserByUsername(username);
  if (!user) return json(res, 401, { error: 'Incorrect username or password.' });
  const hash = await hashPassword(password, user.salt);
  if (!safeEqualHex(hash, user.password_hash)) {
    return json(res, 401, { error: 'Incorrect username or password.' });
  }
  const token = randomBytes(32).toString('hex');
  sessions.set(token, username);
  json(res, 200, { token, username });
}

async function handleHeartbeat(req, res) {
  const body = await readJsonBody(req);
  if (!body.id || !body.wsUrl) return json(res, 400, { error: 'id and wsUrl are required.' });
  servers.set(body.id, {
    id: body.id,
    name: body.name || body.id,
    mode: body.mode || 'both',
    wsUrl: body.wsUrl,
    players: Number(body.players) || 0,
    lastSeen: Date.now(),
  });
  json(res, 200, { ok: true });
}

function handleServerList(req, res) {
  const now = Date.now();
  const list = [...servers.values()]
    .filter((s) => now - s.lastSeen <= SERVER_STALE_MS)
    .map(({ id, name, mode, wsUrl, players }) => ({ id, name, mode, wsUrl, players }))
    .sort((a, b) => a.name.localeCompare(b.name));
  json(res, 200, { servers: list });
}

const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (req.method === 'POST' && url.pathname === '/api/register') return await handleRegister(req, res);
    if (req.method === 'POST' && url.pathname === '/api/login') return await handleLogin(req, res);
    if (req.method === 'POST' && url.pathname === '/api/heartbeat') return await handleHeartbeat(req, res);
    if (req.method === 'GET' && url.pathname === '/api/servers') return handleServerList(req, res);
    json(res, 404, { error: 'Not found.' });
  } catch (e) {
    console.error('[registry] request failed:', e);
    json(res, 500, { error: 'Internal error.' });
  }
});

const dbReady = await initDb();
if (!dbReady) {
  console.warn('[registry] Postgres not reachable - registration/login will fail until it is (run `npm run db:up`). The server list still works.');
}

server.listen(PORT, () => {
  console.log(`[registry] listening on http://localhost:${PORT}`);
});
