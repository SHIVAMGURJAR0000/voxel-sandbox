import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { HubLink, TicketError } from './hubLink.js';

const NOW_MS = 1_700_000_000_000;
const nowS = NOW_MS / 1000;
const b64u = (b) => Buffer.from(b).toString('base64url');

function makeKey(kid = 'k1') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'EdDSA', use: 'sig' } };
}

function ticket(key, claims = {}, header = {}) {
  const h = b64u(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: key.kid, ...header }));
  const p = b64u(JSON.stringify({
    iss: 'voxelhub', aud: 'game', sub: 'user1', jti: `j${Math.random()}`, name: 'Ann', room: 'MAIN', srv: 'g1',
    iat: nowS, exp: nowS + 60, ...claims,
  }));
  return `${h}.${p}.${b64u(sign(null, Buffer.from(`${h}.${p}`), key.privateKey))}`;
}

function link(key, over = {}) {
  const l = new HubLink({
    hubUrl: 'http://hub.invalid', secret: 's', serverId: 'g1', name: 'g1', wsUrl: 'ws://x',
    maxRooms: 20, fixedRooms: ['MAIN'], getRooms: () => [], onKick() {}, onCloseRoom() {}, now: () => NOW_MS, ...over,
  });
  if (key) l.setKeys({ keys: [key.jwk] });
  return l;
}

const rejects = (p, re) => assert.rejects(p, (e) => e instanceof TicketError && re.test(e.message));

test('a valid ticket yields its claims', async () => {
  const k = makeKey();
  const c = await link(k).verifyTicket(ticket(k));
  assert.equal(c.sub, 'user1');
  assert.equal(c.name, 'Ann');
});

test('tickets are single use', async () => {
  const k = makeKey();
  const l = link(k);
  const t = ticket(k);
  await l.verifyTicket(t);
  await rejects(l.verifyTicket(t), /already used/);
});

test('used-ticket memory is pruned once tickets have expired', async () => {
  const k = makeKey();
  let now = NOW_MS;
  const l = link(k, { now: () => now });
  await l.verifyTicket(ticket(k));
  now += 5 * 60_000;
  const later = now / 1000;
  await l.verifyTicket(ticket(k, { iat: later, exp: later + 60 }));
  assert.equal(l.usedTickets.size, 1);
});

test('wrong audience, issuer and expiry are refused', async () => {
  const k = makeKey();
  const l = link(k);
  await rejects(l.verifyTicket(ticket(k, { aud: 'hub' })), /audience/);
  await rejects(l.verifyTicket(ticket(k, { iss: 'evil' })), /issuer/);
  await rejects(l.verifyTicket(ticket(k, { exp: nowS - 60 })), /expired/);
  await rejects(l.verifyTicket(ticket(k, { iat: nowS + 3600, exp: nowS + 3700 })), /not yet/);
  await rejects(l.verifyTicket(ticket(k, { jti: '' })), /malformed/);
  await rejects(l.verifyTicket(ticket(k, { sub: '' })), /malformed/);
});

test('a ticket for another game server is refused', async () => {
  const k = makeKey();
  const l = link(k);
  await rejects(l.verifyTicket(ticket(k, { srv: 'g2' })), /another server/);
  await rejects(l.verifyTicket(ticket(k, { srv: undefined })), /another server/); // old tickets without srv
});

test('the room is returned as claimed (the caller decides if it can host it), and must be well formed', async () => {
  const k = makeKey();
  const l = link(k);
  assert.equal((await l.verifyTicket(ticket(k, { room: 'K7MQ2X' }))).room, 'K7MQ2X');
  await rejects(l.verifyTicket(ticket(k, { room: '' })), /malformed/);
  await rejects(l.verifyTicket(ticket(k, { room: '../../etc' })), /malformed/);
  await rejects(l.verifyTicket(ticket(k, { room: 'A'.repeat(17) })), /malformed/);
  await rejects(l.verifyTicket(ticket(k, { room: 42 })), /malformed/);
});

test('a ticket signed by another key, or tampered with, is refused', async () => {
  const k = makeKey();
  const other = makeKey('k1'); // same key id, different key
  const l = link(k);
  await rejects(l.verifyTicket(ticket(other)), /bad signature/);

  const good = ticket(k).split('.');
  const forged = ticket(k, { sub: 'admin' }).split('.');
  await rejects(l.verifyTicket(`${good[0]}.${forged[1]}.${good[2]}`), /bad signature/);
});

test('only EdDSA is accepted, and junk is refused', async () => {
  const k = makeKey();
  const l = link(k);
  await rejects(l.verifyTicket(ticket(k, {}, { alg: 'none' })), /malformed/);
  await rejects(l.verifyTicket(ticket(k, {}, { alg: 'HS256' })), /malformed/);
  for (const junk of [undefined, null, 42, '', 'a.b', 'a.b.c.d', 'x'.repeat(5000), '..']) {
    await assert.rejects(l.verifyTicket(junk), TicketError);
  }
});

test('fails closed when no keys are loaded and the hub is unreachable', async () => {
  const k = makeKey();
  const l = link(null); // no keys; fetch to hub.invalid fails
  await rejects(l.verifyTicket(ticket(k)), /unknown key/);
});

test('an unknown key id triggers one key refresh, then verifies', async () => {
  const k = makeKey('rotated');
  const l = link(makeKey('old'));
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return { ok: true, json: async () => ({ keys: [k.jwk] }) }; };
  try {
    await l.verifyTicket(ticket(k));
    assert.equal(calls, 1);
  } finally { globalThis.fetch = realFetch; }
});

test('heartbeat reports every room and applies kick and close replies', async () => {
  const kicked = []; const closed = [];
  const l = link(null, {
    maxRooms: 7, fixedRooms: ['MAIN', 'PVP1'],
    getRooms: () => [{ code: 'MAIN', players: ['u1', 'u2'] }, { code: 'K7MQ2X', players: [] }],
    onKick: (room, u) => kicked.push([room, u]), onCloseRoom: (r) => closed.push(r),
  });
  const realFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = { url, init };
    return { ok: true, json: async () => ({ kick: [{ room: 'MAIN', userId: 'u2' }, { room: 'K7MQ2X', userId: 'u1' }, { room: '', userId: 'x' }], close: ['K7MQ2X'] }) };
  };
  try {
    await l.heartbeat();
  } finally { globalThis.fetch = realFetch; }
  assert.equal(sent.url, 'http://hub.invalid/api/servers/heartbeat');
  assert.equal(sent.init.headers.Authorization, 'Bearer s');
  const body = JSON.parse(sent.init.body);
  assert.equal(body.id, 'g1');
  assert.deepEqual(body.rooms, [{ code: 'MAIN', players: ['u1', 'u2'] }, { code: 'K7MQ2X', players: [] }]);
  assert.equal(body.maxRooms, 7);
  assert.deepEqual(body.fixedRooms, ['MAIN', 'PVP1']);
  assert.deepEqual(kicked, [['MAIN', 'u2'], ['K7MQ2X', 'u1']]);
  assert.deepEqual(closed, ['K7MQ2X']);
});

test('a failing heartbeat does not throw', async () => {
  const l = link(null);
  const realFetch = globalThis.fetch; const realWarn = console.warn;
  globalThis.fetch = async () => { throw new Error('down'); };
  console.warn = () => {};
  try { await l.heartbeat(); await l.heartbeat(); } finally { globalThis.fetch = realFetch; console.warn = realWarn; }
});
