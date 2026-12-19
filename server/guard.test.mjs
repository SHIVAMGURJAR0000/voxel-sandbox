import test from 'node:test';
import assert from 'node:assert/strict';
import { TokenBucket, ConnectionLimiter, num, parseMessage, clientIp, originAllowed, logLimited } from './guard.js';

test('token bucket allows a burst, then the sustained rate, then refills', () => {
  let t = 0;
  const b = new TokenBucket(10, 5, () => t);
  for (let i = 0; i < 5; i++) assert.ok(b.take(), `burst ${i}`);
  assert.ok(!b.take(), 'burst spent');
  t += 100; // one token at 10/s
  assert.ok(b.take());
  assert.ok(!b.take());
  t += 60_000; // refill never exceeds the burst
  for (let i = 0; i < 5; i++) assert.ok(b.take());
  assert.ok(!b.take());
});

test('connection limiter caps per address and overall, and releases', () => {
  const l = new ConnectionLimiter(2, 3);
  assert.ok(l.acquire('a')); assert.ok(l.acquire('a'));
  assert.ok(!l.acquire('a'), 'per-ip cap');
  assert.ok(l.acquire('b'));
  assert.ok(!l.acquire('c'), 'total cap');
  l.release('a');
  assert.ok(l.acquire('c'));
  l.release('zzz'); // unknown address: no effect, no underflow
  assert.equal(l.total, 3);
  for (let i = 0; i < 5; i++) l.release('a');
  l.release('b'); l.release('c');
  assert.equal(l.total, 0);
  assert.equal(l.byIp.size, 0);
});

test('num accepts only real finite numbers in range', () => {
  assert.equal(num(5, 0, 10), 5);
  assert.equal(num(0, 0, 10), 0);
  assert.equal(num(10, 0, 10), 10);
  for (const bad of ['5', 'Infinity', Infinity, -Infinity, NaN, null, undefined, {}, [], true, 11, -1, 1e300]) {
    assert.equal(num(bad, 0, 10), null, String(bad));
  }
});

test('parseMessage returns an object with a string type, or null', () => {
  assert.deepEqual(parseMessage('{"type":"chat","text":"hi"}', false), { type: 'chat', text: 'hi' });
  assert.deepEqual(parseMessage(Buffer.from('{"type":"x"}'), false), { type: 'x' });
  for (const bad of ['null', '42', '"str"', '[]', '[{"type":"x"}]', '{}', '{"type":5}', '{"type":null}', 'not json', '', '{"type":"x"', '{"type":"x"}}']) {
    assert.equal(parseMessage(bad, false), null, bad);
  }
  assert.equal(parseMessage('{"type":"x"}', true), null, 'binary frames are refused');
});

test('clientIp: socket address by default, last forwarded address only when trusted', () => {
  const req = { socket: { remoteAddress: '10.0.0.1' }, headers: { 'x-forwarded-for': '6.6.6.6, 1.2.3.4' } };
  assert.equal(clientIp(req, false), '10.0.0.1');
  assert.equal(clientIp(req, true), '1.2.3.4'); // the proxy appends the real peer last; earlier entries are client-supplied
  assert.equal(clientIp({ socket: { remoteAddress: '10.0.0.1' }, headers: {} }, true), '10.0.0.1');
  assert.equal(clientIp({ socket: {}, headers: {} }, false), 'unknown');
});

test('origin check: allow-list, wildcard, and non-browser clients', () => {
  const list = ['http://localhost:3000'];
  assert.ok(originAllowed('http://localhost:3000', list));
  assert.ok(!originAllowed('https://evil.example', list));
  assert.ok(!originAllowed('http://localhost:3000.evil.example', list));
  assert.ok(originAllowed(undefined, list), 'no Origin header = not a browser page');
  assert.ok(originAllowed('https://anything', ['*']));
});

test('logLimited runs once per window per key', () => {
  let n = 0;
  logLimited('k', () => n++, 1000, 0);
  logLimited('k', () => n++, 1000, 500);
  logLimited('other', () => n++, 1000, 500);
  logLimited('k', () => n++, 1000, 1500);
  assert.equal(n, 3);
});
