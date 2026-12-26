import { test } from 'node:test'; import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { rig, SATURDAY } from './helpers.ts';
import { config } from '../src/config.ts';
import { maskPII, safeForLLM } from '../src/pii.ts';
import { setClock } from '../src/time.ts';
import { ALL_TEMPLATES } from '../src/agent/replies.ts';
import { understand } from '../src/agent/nlu.ts';

test('opening matches the failure reason and the language', async () => {
  const r = await rig();
  assert.match((await r.talk({ reason_code: 'COD_NOT_READY', language: 'en' })).open, /₹599.*pay online/s);
  assert.match((await r.talk({ reason_code: 'ADDRESS_ISSUE', language: 'hi' })).open, /पिनकोड/);
  assert.match((await r.talk({ reason_code: 'CUSTOMER_REFUSED', courier_remark: 'Customer says not ordered', language: 'ta' })).open, /ஆர்டரை நீங்கள் செய்யவில்லை/);
  await r.close();
});
test('Saturday: "tomorrow" is a Sunday, so it offers Monday and books only after a yes', async () => {
  const r = await rig({ at: SATURDAY }); const t = await r.talk({}, ['deliver tomorrow morning']);
  assert.match(t.replies[0]!, /Sundays.*Monday 28 Dec, morning/s); assert.equal(t.ship.bookings.length, 0);
  await t.say('yes'); assert.deepEqual([t.ship.bookings[0].date, t.ship.bookings[0].slot], ['2026-12-28', 'morning']); await r.close();
});
test('a yes that arrives after the slot closed is not booked', async () => {
  const r = await rig(); const t = await r.talk({}, ['today morning']); setClock(() => Date.parse('2026-12-21T09:00:00Z'));
  assert.match(await t.say('yes'), /already passed/); assert.equal(t.ship.writes, 0); await r.close();
});
test('language follows the customer', async () => {
  const r = await rig(); const t = await r.talk({ language: 'en' });
  assert.match(await t.say('kal subah bhej do'), /sahi hai\?/); assert.match(await t.say('हाँ, सही है'), /बुक है/); await r.close();
});
test('STOP wins at any moment, is written once, and silences every later message', async () => {
  const r = await rig(); const t = await r.talk({}, ['tomorrow morning', 'STOP']);
  assert.equal(t.ship.bookings.length, 0); assert.equal(t.ship.optOut, 1);
  assert.equal(await t.say('hello?'), ''); assert.equal(await r.svc.remind(t.id), null);
  assert.match((await r.svc.deskReply(t.id, 'hi'))!, /opted out/); await r.close();
});
test('STOP works while the desk has the chat and while the TMS is down', async () => {
  const r = await rig(); const t = await r.talk(); await r.svc.takeover(t.id, true); r.tms.faults.down = true;
  assert.match(await t.say('STOP'), /not get any more/); r.tms.faults.down = false; await r.svc.resumePending(); assert.equal(t.ship.optOut, 1); await r.close();
});
test('pilot opt-out covers the same phone number on another shipment', async () => {
  const r = await rig(); const a = await r.talk({ phone: '9811111111' }, ['stop'], 'pilot'); const b = await r.talk({ phone: '9811111111' }, [], 'pilot');
  assert.equal((await a.conv()).status, 'opted_out'); assert.equal(b.open, ''); await r.close();
});
test('opt-out traps', () => {
  for (const s of ["don't call, just message me", 'call mat karo message karo', 'I never got your message', 'stop wasting my time', 'Flat 2, near bus stop, 400050']) assert.ok(!understand(s).intents.has('opt_out'), s);
  for (const s of ['STOP', 'Stop.', 'pls stop', 'stop sending messages', 'no more messages', 'message band karo', 'मैसेज नहीं चाहिए', 'மெசேஜ் வேண்டாம்']) assert.ok(understand(s).intents.has('opt_out'), s);
});
test('human takeover silences the bot; release brings it back', async () => {
  const r = await rig(); const t = await r.talk(); await r.svc.takeover(t.id, true); assert.equal(await t.say('tomorrow morning'), '');
  assert.equal(await r.svc.deskReply(t.id, 'Hello, Fatima here'), null); await r.svc.takeover(t.id, false); assert.match(await t.say('tomorrow morning'), /confirm/i); await r.close();
});
test('exactly one reminder, then the desk', async () => {
  const r = await rig(); const t = await r.talk({}, [], 'pilot'); const at = (min: number) => setClock(() => Date.parse('2026-12-21T04:30:00Z') + min * 60_000);
  at(46); await r.svc.sweepSilent(); await r.svc.sweepSilent(); assert.equal((await r.svc.messages(t.id)).length, 2);
  at(92); await r.svc.sweepSilent(); at(400); await r.svc.sweepSilent();
  assert.equal((await r.svc.messages(t.id)).length, 2); assert.deepEqual([(await t.conv()).status, (await t.conv()).outcome], ['needs_human', 'no_reply']); await r.close();
});
test('brand config: a blocked action goes to the desk', async () => {
  const { saveBrand } = await import('../src/brands.ts'); const r = await rig(); await saveBrand(r.db, 'Plum', { actions: ['reattempt'] });
  const t = await r.talk({ reason_code: 'COD_NOT_READY' }, ['I will pay online']); assert.equal(t.ship.mode, 'COD'); assert.equal((await t.conv()).status, 'needs_human'); await r.close();
});
test('PII masking', () => {
  const k = { name: 'Kavya Sharma', phone: '9167021521', line1: '108, Civil Lines' };
  const m = maskPII('Kavya here, call +91 91670 21521 or kavya@okaxis, mail a.b@x.com, 108, Civil Lines 400013', k);
  for (const leak of ['Kavya', '91670', '21521', 'okaxis', 'a.b@', 'Civil', '400013']) assert.ok(!m.includes(leak), leak + ' in ' + m);
  assert.equal(safeForLLM('My house is Flat 302, Shanti Apartments', k), null); assert.equal(safeForLLM('मकान नंबर १२, गली ४', k), null);
});
test('LLM sees no PII, cannot write without a yes, and a broken LLM is harmless', async () => {
  const seen: string[] = []; let reply = '';
  const srv = createServer(async (q, s) => { let b = ''; for await (const c of q) b += c; seen.push(b); s.end(JSON.stringify({ choices: [{ message: { content: reply } }], usage: { prompt_tokens: 300, completion_tokens: 30 } })); });
  await new Promise<void>((ok) => srv.listen(0, ok)); const r = await rig(); config.llmKey = 'x'; config.llmBase = `http://127.0.0.1:${(srv.address() as any).port}`;
  const t = await r.talk({ customer_name: 'Kavya Sharma', phone: '9167021521' });
  reply = '{"intent":"schedule","date":"2026-12-23","slot":"evening","not_ordered":false}';
  assert.match(await t.say('Kavya this side 9167021521, once my cousin lands and settles we should manage'), /Wednesday 23 Dec, evening/);
  assert.equal(seen.length, 1); for (const leak of ['Kavya', '9167021521', 'Civil', '400013']) assert.ok(!seen[0]!.includes(leak), leak);
  assert.equal(t.ship.writes, 0);
  reply = 'I will refund you'; const u = await r.talk({}, ['once my cousin lands and settles we should manage somehow']); assert.match(u.replies[0]!, /did not understand/);
  config.llmKey = ''; srv.close(); await r.close();
});
test('no template promises money, in any language', () => {
  for (const [k, t] of Object.entries(ALL_TEMPLATES)) { assert.deepEqual(Object.keys(t).sort(), ['en', 'hi', 'hinglish', 'ta']); if (k !== 'no_promise') for (const s of Object.values(t)) assert.doesNotMatch(s, /refund|discount|cashback|free delivery|रिफंड|छूट|தள்ளுபடி|ரீஃபண்ட்/i, k); }
});
test('address issue: "ok" is not an address, so nothing is booked on a bad one', async () => {
  const r = await rig(); const t = await r.talk({ reason_code: 'ADDRESS_ISSUE' }, ['parso shaam ko bhej do', 'haan']);
  assert.match(t.replies[1]!, /pincode/); assert.match(await t.say('Flat 5, Lake View, near post office, 400050'), /Flat 5[\s\S]*Wednesday 23 Dec/); await t.say('yes');
  assert.equal(t.ship.address.pincode, '400050'); assert.equal(t.ship.bookings.length, 1); await r.close();
});
test('a corrected pincode in another city changes the city too', async () => {
  const r = await rig(); const t = await r.talk({ reason_code: 'ADDRESS_ISSUE' }, ['Flat 5, Lake View, near post office, 560038', 'yes']);
  assert.equal(t.ship.address.city, 'Bengaluru'); await r.close();
});
