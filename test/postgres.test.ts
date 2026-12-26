// Runs only when TEST_DATABASE_URL points at a disposable Postgres. CI provides one.
import { test } from 'node:test'; import assert from 'node:assert/strict';
import { rig } from './helpers.ts'; import { openDB } from '../src/db.ts'; import { metrics } from '../src/metrics.ts'; import { Service } from '../src/service.ts';
test('Postgres: full flow, guards, metrics, restart in the middle of a write', { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const db = await openDB(process.env.TEST_DATABASE_URL!, ''); for (const t of ['conversations', 'messages', 'events', 'writes', 'opt_outs', 'kv', 'llm_calls']) await db.q(`DELETE FROM ${t}`);
  const r = await rig({ db });
  const a = await r.talk({}, ['tomorrow morning', 'yes', 'yes'], 'pilot'); assert.equal(a.ship.bookings.length, 1);
  const s = await r.talk({}, ['STOP'], 'pilot'); assert.equal(s.ship.optOut, 1);
  const b = await r.talk({}, ['tomorrow evening'], 'pilot'); r.tms.faults.down = true; await b.say('yes'); r.tms.faults.down = false;
  await new Service(db, { tmsBase: r.tms.url, backoffMs: 1 }).resumePending(); // a fresh process: only the database survives
  assert.equal(b.ship.bookings.length, 1);
  const m = await metrics(db, { source: 'pilot' }); assert.deepEqual([m.contacted, m.rescued], [3, 2]); assert.equal(typeof m.median_minutes_to_resolve, 'number');
  assert.equal((await r.svc.timeline(await a.conv())).at(-2)!.type, 'conversation.resolved'); await r.close();
});
