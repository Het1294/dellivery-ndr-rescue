import { test } from 'node:test'; import assert from 'node:assert/strict';
import { rig } from './helpers.ts';
import { createServer } from 'node:http';
import { findKey, RateLimiter, TMSClient, TMSError } from '../src/tms/client.ts';

test('feed: follows every page, retries 500s, yields each NDR once', async () => {
  const r = await rig(); for (let i = 0; i < 123; i++) r.tms.add('k');
  let i = 0; r.tms.rand = () => (++i % 3 === 0 ? 0 : 1); r.tms.faults.error500 = 0.5;
  const ids = []; for await (const n of new TMSClient('k', r.tms.url, 1).ndrFeed()) ids.push(n.ndr_id);
  assert.equal(ids.length, 123); assert.equal(new Set(ids).size, 123); await r.close();
});
test('429: waits for Retry-After, then succeeds', async () => {
  const r = await rig(); const n = r.tms.add('k429'); r.tms.faults.perMinute = 0;
  setTimeout(() => (r.tms.faults.perMinute = 100), 300);
  const t = Date.now(); assert.equal((await new TMSClient('k429', r.tms.url, 1).ndrByAwb(n.awb))!.awb, n.awb);
  assert.ok(Date.now() - t >= 900); await r.close();
});
test('limiter: never exceeds the window, and bulk work leaves room for customers', async () => {
  const l = new RateLimiter(5, 3, 400), at: number[] = [], t0 = Date.now(), far = t0 + 10_000;
  for (let i = 0; i < 3; i++) await l.take(true, far);
  await l.take(false, far); await l.take(false, far); assert.ok(Date.now() - t0 < 200, 'customer calls were not blocked by polling');
  await Promise.all(Array.from({ length: 10 }, async () => { await l.take(false, far); at.push(Date.now()); }));
  at.sort((a, b) => a - b); for (let i = 5; i < at.length; i++) assert.ok(at[i]! - at[i - 5]! >= 380);
});
test('4xx is not retried, a write without a key is refused', async () => {
  const r = await rig(); const n = r.tms.add('k'), c = new TMSClient('k', r.tms.url, 1); const before = r.tms.calls;
  await assert.rejects(c.write(n.awb, 'reattempt', { date: '2027-05-01', slot: 'morning' }, 'x'), (e: TMSError) => e.rejected);
  assert.equal(r.tms.calls, before + 1);
  await assert.rejects(c.call('/v1/shipments/x/rto', { method: 'POST', body: {} }), /Idempotency-Key/); await r.close();
});
test('lost response: the write landed once, the customer gets a true confirmation', async () => {
  const r = await rig(); const t = await r.talk({}, ['tomorrow morning']);
  let lost = 0; r.tms.rand = () => (lost++ < 6 ? 0 : 1); r.tms.faults.loseResponse = 0.5;
  assert.match(await t.say('yes'), /booked/); assert.equal(t.ship.bookings.length, 1); await r.close();
});
test('outage: tells the truth, queues the write, finishes later exactly once', async () => {
  const r = await rig(); const t = await r.talk({}, ['tomorrow morning']); r.tms.faults.down = true;
  assert.match(await t.say('yes'), /still saving/); assert.equal((await t.conv()).status, 'active');
  r.tms.faults.down = false; await r.svc.resumePending(); await r.svc.resumePending();
  assert.equal(t.ship.bookings.length, 1); assert.equal((await t.conv()).status, 'resolved');
  const m = await r.svc.messages(t.id); assert.match(m[m.length - 1]!.text, /booked/); await r.close();
});
test('two simultaneous yes messages book once', async () => {
  const r = await rig(); const t = await r.talk({}, ['tomorrow evening']);
  await Promise.all([t.say('yes'), t.say('yes'), t.say('yes')]); assert.equal(t.ship.bookings.length, 1); await r.close();
});
test('one final outcome per NDR, across conversations and the desk', async () => {
  const r = await rig(); const t = await r.talk({}, ['tomorrow evening', 'yes']);
  assert.match((await r.svc.deskAction(t.id, { op: 'reattempt', date: '2026-12-23', slot: 'morning', note: '' }))!, /already has/);
  const again = (await r.svc.start('eval', await r.svc.addTenant(t.key), t.ndr as any))!.conv.id;
  await r.svc.receive(again, 'day after tomorrow morning'); await r.svc.receive(again, 'yes');
  assert.equal(t.ship.bookings.length, 1); assert.equal((await r.svc.get(again))!.status, 'needs_human'); await r.close();
});
test('sandbox key: new name per try, any field name, real error in the message', async () => {
  const names: string[] = []; let fail = 2;
  const srv = createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; names.push(JSON.parse(b).name); if (fail-- > 0) { r.statusCode = 500; r.end('{"error":{"code":"INTERNAL","message":"Unexpected error"}}'); } else r.end('{"tenant_id":"t1","sandbox":{"apiKey":"sk_1"}}'); });
  await new Promise<void>((ok) => srv.listen(0, ok)); const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  assert.equal(await TMSClient.provision('x', base, 1), 'sk_1'); assert.equal(new Set(names).size, 3);
  fail = 99; await assert.rejects(TMSClient.provision('x', base, 1), /HTTP 500 INTERNAL/);
  assert.equal(findKey({ id: 1, key: 'k' }), 'k'); assert.equal(findKey({ name: 'x' }), undefined); srv.closeAllConnections(); srv.close();
});
