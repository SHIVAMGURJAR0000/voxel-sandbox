// Link between a game server and the Go hub (see ../server-go/README.md):
//   - verifies the join ticket a player presents in `hello` (Ed25519 JWT signed
//     by the hub, checked against the hub's public key; the game server never
//     holds a secret that could forge one). A ticket is bound to one game
//     server (`srv`) and names the room (`room`) the player may enter.
//   - heartbeats to the hub so it knows we are alive and who is inside each
//     room, and applies the hub's reply (close a room, kick a player)
//
// Only used when HUB_URL is set. Without it the server behaves as before.
import { createPublicKey, verify } from 'node:crypto';

const ISSUER = 'voxelhub';
const AUDIENCE = 'game';
const LEEWAY_S = 5;
const KEY_REFRESH_MIN_MS = 10_000; // don't hammer the hub if tickets arrive with an unknown key id

const b64u = (s) => Buffer.from(s, 'base64url');

export class TicketError extends Error {}

export class HubLink {
  /**
   * @param {object} o
   * @param {string} o.hubUrl     e.g. http://localhost:8091
   * @param {string} o.secret     shared secret for heartbeats
   * @param {string} o.serverId
   * @param {string} o.name
   * @param {string} o.wsUrl      public WebSocket address players connect to
   * @param {number} o.maxRooms   how many rooms the hub may place on this server
   * @param {string[]} o.fixedRooms  official worlds this server hosts permanently
   * @param {() => {code: string, players: string[]}[]} o.getRooms   rooms hosted now + user ids inside
   * @param {(room: string, userId: string) => void} o.onKick
   * @param {(room: string) => void} o.onCloseRoom
   * @param {() => number} [o.now] clock, replaceable in tests (ms)
   */
  constructor(o) {
    this.o = o;
    this.hubUrl = o.hubUrl.replace(/\/+$/, '');
    this.now = o.now || Date.now;
    this.keys = new Map();          // kid -> KeyObject
    this.lastKeyFetch = 0;
    this.usedTickets = new Map();   // jti -> expiry (s); tickets are single use
    this.warned = false;
  }

  // ---- public keys ----
  setKeys(jwks) {
    const next = new Map();
    for (const k of jwks.keys || []) {
      if (k.kty !== 'OKP' || k.crv !== 'Ed25519' || !k.kid) continue;
      next.set(k.kid, createPublicKey({ key: k, format: 'jwk' }));
    }
    if (next.size > 0) this.keys = next;
  }

  async fetchKeys() {
    this.lastKeyFetch = this.now();
    const res = await fetch(`${this.hubUrl}/.well-known/jwks.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    this.setKeys(await res.json());
  }

  // ---- tickets ----
  /**
   * Returns the ticket's claims or throws TicketError. Fails closed: with no
   * keys loaded nothing verifies. The caller decides whether it can host
   * `claims.room` (it may need to create it).
   */
  async verifyTicket(token) {
    if (typeof token !== 'string' || token.length > 4096) throw new TicketError('malformed');
    const parts = token.split('.');
    if (parts.length !== 3) throw new TicketError('malformed');
    let header;
    try { header = JSON.parse(b64u(parts[0]).toString('utf8')); } catch { throw new TicketError('malformed'); }
    if (!header || header.alg !== 'EdDSA') throw new TicketError('malformed'); // never trust other algorithms

    let key = this.keys.get(header.kid);
    if (!key && this.now() - this.lastKeyFetch > KEY_REFRESH_MIN_MS) {
      try { await this.fetchKeys(); } catch { /* fall through: still no key */ }
      key = this.keys.get(header.kid);
    }
    if (!key) throw new TicketError('unknown key');

    const sig = b64u(parts[2]);
    if (!verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, sig)) throw new TicketError('bad signature');

    let c;
    try { c = JSON.parse(b64u(parts[1]).toString('utf8')); } catch { throw new TicketError('malformed'); }
    const nowS = Math.floor(this.now() / 1000);
    if (c.iss !== ISSUER) throw new TicketError('wrong issuer');
    if (c.aud !== AUDIENCE) throw new TicketError('wrong audience');
    if (typeof c.exp !== 'number' || nowS >= c.exp + LEEWAY_S) throw new TicketError('expired');
    if (typeof c.iat === 'number' && c.iat > nowS + LEEWAY_S) throw new TicketError('not yet valid');
    if (typeof c.sub !== 'string' || !c.sub || typeof c.jti !== 'string' || !c.jti) throw new TicketError('malformed');
    if (c.srv !== this.o.serverId) throw new TicketError('ticket is for another server');
    if (typeof c.room !== 'string' || !/^[A-Za-z0-9_-]{1,16}$/.test(c.room)) throw new TicketError('malformed');

    this._pruneUsed(nowS);
    if (this.usedTickets.has(c.jti)) throw new TicketError('ticket already used');
    this.usedTickets.set(c.jti, c.exp + LEEWAY_S);
    return c;
  }

  _pruneUsed(nowS) {
    for (const [jti, exp] of this.usedTickets) if (exp < nowS) this.usedTickets.delete(jti);
  }

  // ---- heartbeat ----
  async heartbeat() {
    try {
      const res = await fetch(`${this.hubUrl}/api/servers/heartbeat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.o.secret}` },
        body: JSON.stringify({
          id: this.o.serverId,
          name: this.o.name,
          wsUrl: this.o.wsUrl,
          maxRooms: this.o.maxRooms,
          fixedRooms: this.o.fixedRooms,
          rooms: this.o.getRooms(),
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d = await res.json();
      this.warned = false;
      for (const k of d.kick || []) if (k && k.room && k.userId) this.o.onKick(String(k.room), String(k.userId));
      for (const code of d.close || []) this.o.onCloseRoom(String(code));
    } catch (e) {
      if (!this.warned) {
        console.warn(`[hub] heartbeat failed (${e.message}); players cannot be admitted until the hub at ${this.hubUrl} is reachable and the shared secret matches`);
        this.warned = true;
      }
    }
  }

  async start(intervalMs = 4000) {
    try { await this.fetchKeys(); } catch (e) {
      console.warn(`[hub] could not load the hub's public key yet (${e.message}); every ticket is refused until it can`);
    }
    this.heartbeat();
    this.timer = setInterval(() => this.heartbeat(), intervalMs);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); }
}
