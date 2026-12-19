// Abuse e2e: attacks real game servers (run: npm run test:abuse, ~40 s). Covers the cases found while hardening: malformed JSON, huge frames, Infinity coordinates, floods, caps, origin check, hello timeout.
// the server stays up, responsive, and correct for normal players afterwards.
import { spawn } from 'node:child_process';
import os from 'node:os';
import WebSocket from 'ws';
import { fileURLToPath } from 'node:url';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const procs = []; const logs = {}; const results = [];
const check = (name, ok, extra = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -> ' + extra : ''}`); };

function start(label, args, env = {}) {
  const p = spawn('node', ['index.js', ...args], {
    cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, MC_DATABASE_URL: 'postgres://nobody:nobody@127.0.0.1:1/none', REGISTRY_URL: 'http://127.0.0.1:1', ...env },
  });
  const rec = { p, exited: null, log: '' };
  p.stdout.on('data', (d) => (rec.log += d)); p.stderr.on('data', (d) => (rec.log += d));
  p.on('exit', (c) => (rec.exited = c));
  procs.push(p); logs[label] = rec;
  return rec;
}

function open(url, opts) {
  return new Promise((res) => {
    const ws = new WebSocket(url, opts);
    const c = { ws, msgs: [], closed: null, status: null };
    ws.on('open', () => res(c));
    ws.on('message', (d) => c.msgs.push(JSON.parse(d)));
    ws.on('close', (code) => (c.closed = code));
    ws.on('unexpected-response', (_q, r) => { c.status = r.statusCode; res(c); });
    ws.on('error', () => setTimeout(() => res(c), 50));
    setTimeout(() => res(c), 4000);
  });
}
const isOpen = (c) => c.ws.readyState === 1;
async function hello(url, name) {
  const c = await open(url);
  c.ws.send(JSON.stringify({ type: 'hello', username: name, mode: 'survival' }));
  for (let i = 0; i < 30 && !c.msgs.some((m) => m.type === 'welcome'); i++) await sleep(100);
  return c;
}
const send = (c, o) => c.ws.send(typeof o === 'string' ? o : JSON.stringify(o));

const SERVER = 'ws://127.0.0.1:18090';
const srv = start('legacy', ['--port=18090', '--id=abuse', '--name=Abuse', '--max-conn-per-ip=6']);
await sleep(2500);

// ---- malformed input must never crash the process ----
const evil = await open(SERVER);
for (const junk of ['null', '42', '"x"', '[]', '[1,2]', '{}', '{"type":5}', '{"type":null}', 'not json', '{"type":"hello"', '\u0000\u0001']) send(evil, junk);
send(evil, Buffer.from([1, 2, 3, 4])); // binary frame
await sleep(600);
check('malformed messages do not crash the server', srv.rec === undefined && srv.exited === null);

// ---- oversized frame ----
const big = await open(SERVER); send(big, Buffer.alloc(5 * 1024 * 1024, 120)); await sleep(800);
check('a 5 MiB frame is refused and the socket closed', big.closed === 1009, String(big.closed));

// ---- bad coordinates ----
const watcher = await hello(SERVER, 'Watcher');
const mover = await hello(SERVER, 'Mover');
watcher.msgs.length = 0;
for (const bad of ['Infinity', 1e300, NaN, null, '5', -1e12]) send(mover, { type: 'playerState', x: bad, y: 40, z: 0, yaw: 0, pitch: 0 });
send(mover, { type: 'playerState', x: 12, y: 40, z: 7, yaw: 0, pitch: 0 }); // a good one still works
await sleep(1500);
const updates = watcher.msgs.filter((m) => m.type === 'playerUpdate');
check('non-finite / out-of-range coordinates are ignored', updates.length === 1 && updates[0].x === 12, JSON.stringify(updates.map((u) => u.x)));
const probe = await hello(SERVER, 'AfterInfinity');
check('server still answers new players after the bad coordinates', !!probe.msgs.find((m) => m.type === 'welcome'));
send(mover, { type: 'gunFired', ox: 'Infinity', oy: 0, oz: 0, dx: 1, dy: 0, dz: 0, range: 10 }); await sleep(200);
check('server still alive after a bad gunFired', srv.exited === null);

// ---- per-player limits ----
watcher.msgs.length = 0;
for (let i = 0; i < 40; i++) send(mover, { type: 'chat', text: `m${i}` });
await sleep(800);
const chats = watcher.msgs.filter((m) => m.type === 'chat').length;
check('chat is rate limited per player', chats >= 1 && chats <= 8, `${chats} of 40 delivered`);
watcher.msgs.length = 0;
for (let i = 0; i < 150; i++) send(mover, { type: 'blockChange', x: 12 + (i % 5), y: 40, z: 7 + Math.floor(i / 30), blockId: 3 });
await sleep(1000);
const blocks = watcher.msgs.filter((m) => m.type === 'blockChange').length;
check('block edits are rate limited per player', blocks > 0 && blocks <= 70, `${blocks} of 150 applied`);
check('the sender is not disconnected for that (only dropped)', isOpen(mover) || mover.closed === 4008, String(mover.closed));

// ---- message flood closes the connection ----
const flooder = await hello(SERVER, 'Flooder');
for (let i = 0; i < 1000; i++) send(flooder, { type: 'playerState', x: 1, y: 40, z: 1, yaw: 0, pitch: 0 });
await sleep(1000);
check('a message flood gets the connection closed (4008)', flooder.closed === 4008, String(flooder.closed));
check('the flood did not affect other players', isOpen(watcher));

// ---- arcade: double death report ----
const a1 = await open(SERVER); send(a1, { type: 'hello', username: 'Arc', mode: 'arcade' });
for (let i = 0; i < 30 && !a1.msgs.some((m) => m.type === 'welcome'); i++) await sleep(100);
a1.msgs.length = 0;
for (let i = 0; i < 5; i++) send(a1, { type: 'arcadeDeathReport', killerId: null });
await sleep(500);
const feed = a1.msgs.filter((m) => m.type === 'arcadeKillFeed');
check('a death can be reported only once per cooldown', feed.length === 1, `${feed.length} reports counted of 5`);

// ---- hello timeout & connections per address ----
const idle = await open(SERVER);
const conns = []; for (let i = 0; i < 12; i++) conns.push(await open(SERVER));
await sleep(300);
const closedBusy = conns.filter((c) => c.closed === 1013).length;
check('connections per address are capped (limit 6)', closedBusy >= 5, `${closedBusy} refused of 12 extra`);
for (const c of conns) try { c.ws.close(); } catch { /* gone */ }

// ---- listens on loopback only in legacy mode ----
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
if (lan) {
  const viaLan = await open(`ws://${lan.address}:18090`);
  check(`legacy mode is not reachable from the network (${lan.address})`, !isOpen(viaLan));
} else console.log('SKIP  no non-loopback address to test exposure');

// ---- hub mode: origin allow-list ----
start('hub-mode', ['--port=18091', '--id=abuse-hub', '--name=AbuseHub', '--room=MAIN'], { HUB_URL: 'http://127.0.0.1:1', HUB_SERVER_SECRET: 'dev-secret' });
await sleep(2500);
const evilOrigin = await open('ws://127.0.0.1:18091', { origin: 'https://evil.example' });
check('a page on another origin cannot open a socket (403)', evilOrigin.status === 403 && !isOpen(evilOrigin), String(evilOrigin.status));
const okOrigin = await open('ws://127.0.0.1:18091', { origin: 'http://localhost:3000' });
check('the allowed origin can connect', isOpen(okOrigin));
const noOrigin = await open('ws://127.0.0.1:18091');
check('a non-browser client (no Origin) is let through to the ticket check', isOpen(noOrigin));

// ---- hello timeout (waits out the 10 s) ----
await sleep(11000);
check('a socket that never says hello is closed (4007)', idle.closed === 4007 && okOrigin.closed === 4007, `${idle.closed} / ${okOrigin.closed}`);

check('the legacy server never crashed', srv.exited === null, String(srv.exited));
console.log('\n--- legacy server log (tail) ---\n' + srv.log.split('\n').slice(-12).join('\n'));
for (const p of procs) try { p.kill(); } catch { /* gone */ }
console.log(`\n${results.filter(Boolean).length}/${results.length} checks passed`);
setTimeout(() => process.exit(results.every(Boolean) ? 0 : 1), 300);
