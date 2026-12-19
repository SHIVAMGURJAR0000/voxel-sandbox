// Limits and input checks for the game server. Everything a client sends is
// untrusted: it may be huge, malformed, too frequent, or carry numbers a normal
// client never would (NaN, Infinity, 1e300). Nothing here is game logic; index.js
// and gameRoom.js call into it at the points where client data enters.

export const LIMITS = {
  maxPayload: 16 * 1024,          // largest accepted incoming frame; the biggest real one is a 4 KiB ticket
  helloTimeoutMs: 10_000,         // a socket must say hello (and be admitted) within this
  pingIntervalMs: 30_000,         // dead peers are dropped after one missed pong
  maxBufferedBytes: 4 * 1024 * 1024, // a client this far behind is dropped instead of buffering for it forever
  msgRate: 60, msgBurst: 120,     // per connection, all messages (a real client sends ~15/s)
  chatRate: 2.5, chatBurst: 4,    // per player
  blockRate: 25, blockBurst: 50,  // block edits per player (mining/placing is ~10/s at most)
  deathReportCooldownMs: 2000,    // arcadeDeathReport: one death can't be reported twice in a row
  maxConnPerIp: 20,
  maxConnTotal: 2000,
  worldLimit: 1_000_000,          // |x|, |z| a player can claim to be at
  yMin: -512, yMax: 2048,         // generous: a player falling out of the world is still a real position
  maxEditsEphemeral: 100_000,     // block edits a player-created room remembers (memory only)
  maxEditsPersistent: 1_000_000,
};

/** Token bucket: `rate` tokens per second up to `burst`. */
export class TokenBucket {
  constructor(rate, burst, now = Date.now) {
    this.rate = rate;
    this.burst = burst;
    this.now = now;
    this.tokens = burst;
    this.last = now();
  }
  take(n = 1) {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.rate);
    this.last = t;
    if (this.tokens >= n) { this.tokens -= n; return true; }
    return false;
  }
}

/** Caps simultaneous connections per client address and overall. */
export class ConnectionLimiter {
  constructor(maxPerIp, maxTotal) {
    this.maxPerIp = maxPerIp;
    this.maxTotal = maxTotal;
    this.byIp = new Map();
    this.total = 0;
  }
  acquire(ip) {
    const n = this.byIp.get(ip) || 0;
    if (n >= this.maxPerIp || this.total >= this.maxTotal) return false;
    this.byIp.set(ip, n + 1);
    this.total++;
    return true;
  }
  release(ip) {
    const n = this.byIp.get(ip) || 0;
    if (n <= 0) return;
    this.total--;
    if (n === 1) this.byIp.delete(ip); else this.byIp.set(ip, n - 1);
  }
}

/**
 * A number the client sent, or null. Only real finite numbers inside [min, max]
 * count: strings ("Infinity"), NaN, null and out-of-range values are all refused.
 */
export function num(v, min, max) {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null;
}

/** Parses an incoming frame into a message object, or null if it is not one. */
export function parseMessage(raw, isBinary) {
  if (isBinary) return null;
  let msg;
  try { msg = JSON.parse(raw); } catch { return null; }
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') return null;
  return msg;
}

/** Client address. Behind your own reverse proxy (trustProxy) use the address it appended. */
export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff) return xff.split(',').pop().trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

/**
 * Browser origin check. A request with no Origin header does not come from a
 * browser page, so cross-site tricks do not apply to it; the ticket still has to be valid.
 */
export function originAllowed(origin, allowed) {
  if (allowed.includes('*') || !origin) return true;
  return allowed.includes(origin);
}

/** Runs fn at most once per `everyMs` for the same key (keeps logs readable during an attack). */
const lastLogged = new Map();
export function logLimited(key, fn, everyMs = 60_000, now = Date.now()) {
  const last = lastLogged.get(key);
  if (last !== undefined && now - last < everyMs) return;
  lastLogged.set(key, now);
  if (lastLogged.size > 1000) for (const [k, t] of lastLogged) if (now - t >= everyMs) lastLogged.delete(k);
  fn();
}
