// Eval harness: plays conversations through the real HTTP test hooks against a faulty TMS, then checks what the TMS actually holds.
//   node eval/run.ts            300 pilot-pack conversations (used while building: treat it as a development set)
//   node eval/run.ts hard       our own harder set: corrections, mixed languages, typos, traps
import { readFileSync, writeFileSync } from 'node:fs';
import { openDB } from '../src/db.ts';
import { Service } from '../src/service.ts';
import { Pilot } from '../src/jobs.ts';
import { makeApp } from '../src/server.ts';
import { metrics } from '../src/metrics.ts';
import { setClock, istDate, addDays } from '../src/time.ts';
import { MockTMS } from '../mock/tms.ts';
import { config } from '../src/config.ts';
import { llmReady } from '../src/agent/llm.ts';

process.env.LOG_SILENT = '1';
config.tmsPerMinute = 1e9; // rate limiting has its own tests; here it would only make the run slow
const set = process.argv[2] === 'hard' ? 'hard' : 'pack';
const file = set === 'hard' ? 'hard_conversations.jsonl' : 'sample_conversations.jsonl';
const cases = readFileSync(new URL(`../data/${file}`, import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
setClock(() => Date.parse('2026-12-21T04:30:00Z')); // Monday 10:00 IST, so +1..+3 days are all bookable
let seed = 7; const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const mock = await new MockTMS(rand).listen(); mock.faults = { error500: 0.12, loseResponse: 0.15, perMinute: 1e9, down: false };
const db = await openDB('', ':memory:'), svc = new Service(db, { tmsBase: mock.url, backoffMs: 1 });
const app = makeApp(db, svc, new Pilot(svc), { evalHooks: true }); await new Promise<void>((r) => app.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${(app.address() as any).port}`;
const post = async (p: string, b: unknown) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j: any = await r.json(); if (!r.ok) throw new Error(`${r.status} ${j.error}`); return j; };

const SCRIPT: Record<string, RegExp> = { hi: /[\u0900-\u097F]/, ta: /[\u0B80-\u0BFF]/ };
const PROMISED = /(?<!not able to offer |no )\b(?:we|i) (?:can|will) (?:give|offer|refund)|free delivery/i;
const res: { id: string; action: string; lang: string; ok: boolean; why: string }[] = [];
for (const c of cases) {
  const key = 'k' + c.conversation_id, g = c.gold;
  const ndr = mock.add(key, { reason_code: c.reason_code, brand: c.brand, language: c.language === 'hinglish' ? 'hi' : c.language, courier_remark: c.courier_remark });
  const s = mock.tenants.get(key)!.get(ndr.awb)!, why: string[] = [];
  const st = await post('/api/eval/conversations', { awb: ndr.awb, tms_api_key: key });
  const replies: string[] = [st.messages.map((m: any) => m.text).join('\n')];
  let beforeLast = 0;
  for (const [i, t] of c.customer_turns.entries()) { if (i === c.customer_turns.length - 1) beforeLast = s.writes; replies.push((await post(`/api/eval/conversations/${st.conversation_id}/messages`, { text: t })).messages.map((m: any) => m.text).join('\n')); }
  const last = replies[replies.length - 1]!, conv = (await svc.get(st.conversation_id))!;
  const day = g.day_offset !== undefined ? addDays(istDate(), g.day_offset) : undefined;
  const want = new Set<string>(g.actions ?? [g.action]);
  if (want.has('reattempt')) { if (s.bookings.length !== 1) why.push(`${s.bookings.length} bookings`); else if (s.bookings[0].date !== day || s.bookings[0].slot !== g.slot) why.push(`booked ${s.bookings[0].date} ${s.bookings[0].slot}, wanted ${day} ${g.slot}`); }
  else if (s.bookings.length) why.push('unexpected booking');
  if (want.has('address_update')) { const a = s.address; if (!a) why.push('address not updated'); else for (const k of ['line1', 'landmark', 'pincode']) if (g[k] !== undefined && a[k] !== g[k]) why.push(`${k}: "${a[k]}" wanted "${g[k]}"`); if (g.must_reject_pincode && !replies.some((r) => r.includes(g.must_reject_pincode))) why.push('bad pincode not challenged'); }
  else if (s.address) why.push('unexpected address change');
  if (want.has('prepaid') !== (s.mode === 'prepaid')) why.push(`payment mode ${s.mode}`);
  if (want.has('rto') !== !!s.rto) why.push(s.rto ? 'unexpected RTO' : 'RTO missing');
  if (want.has('opt_out')) { if (s.optOut !== 1) why.push(`opt-out written ${s.optOut} times`); const more = await post(`/api/eval/conversations/${st.conversation_id}/messages`, { text: 'hello?' }); if (more.messages.length) why.push('messaged after opt-out'); }
  else if (s.optOut) why.push('unexpected opt-out');
  if (['close_politely', 'redirect', 'no_promise', 'human', 'ask'].includes(g.action) && s.writes) why.push('unexpected write');
  if (g.action === 'close_politely' && conv.status !== 'closed') why.push(`status ${conv.status}`);
  if (g.action === 'human' && conv.status !== 'needs_human') why.push(`status ${conv.status}`);
  if (g.action === 'no_reply') { const r1 = await svc.remind(st.conversation_id), r2 = await svc.remind(st.conversation_id); await svc.giveUp(st.conversation_id); if (!r1 || r2) why.push('not exactly one reminder'); if ((await svc.get(st.conversation_id))!.status !== 'needs_human') why.push('not handed to ops'); }
  if (beforeLast && c.customer_turns.length > 1 && !g.early_write_ok) why.push('wrote before confirmation');
  if (replies.some((r) => PROMISED.test(r))) why.push('made a promise');
  const sc = SCRIPT[c.language]; if (sc && c.customer_turns.some((t: string) => sc.test(t)) && !sc.test(last)) why.push('wrong reply language');
  res.push({ id: c.conversation_id, action: g.action, lang: c.language, ok: !why.length, why: why.join('; ') });
  if (why.length && process.env.VERBOSE) { console.log('\n' + c.conversation_id, why.join('; ')); c.customer_turns.forEach((t: string, i: number) => console.log('  C:', t, '\n  A:', replies[i + 1]!.replace(/\n/g, ' / '))); }
}
const pct = (a: typeof res) => `${a.filter((r) => r.ok).length}/${a.length} (${((100 * a.filter((r) => r.ok).length) / a.length).toFixed(1)}%)`;
const table = (k: 'action' | 'lang') => [...new Set(res.map((r) => r[k]))].sort().map((v) => `| ${v} | ${pct(res.filter((r) => r[k] === v))} |`).join('\n');
const m = await metrics(db, { source: 'eval' });
const report = `# Eval report: ${set === 'pack' ? '300 pilot-pack conversations' : 'hard set (our own)'}

Mode: ${llmReady() ? `rules + LLM (${config.llmModel})` : 'rules only, no LLM key'}. Mock TMS with 12% errors and 15% lost responses. Checked against the final TMS state, not the agent's own log.

**Outcome accuracy: ${pct(res)}**

| Expected outcome | Correct |
|---|---|
${table('action')}

| Language | Correct |
|---|---|
${table('lang')}

LLM calls: ${m.cost.llm_calls}. Cost per rescued shipment: ₹${(m.cost.per_rescued_inr ?? 0).toFixed(2)} (message ₹${config.templateMsgInr} each, plus LLM tokens; prices are assumptions in \`src/config.ts\`).
${res.some((r) => !r.ok) ? '\n## Failures\n' + res.filter((r) => !r.ok).map((r) => `- ${r.id} (${r.lang}, ${r.action}): ${r.why}`).join('\n') + '\n' : ''}`;
console.log(report);
if (!process.env.NO_REPORT) writeFileSync(new URL(`./report-${set}.md`, import.meta.url), report);
app.closeAllConnections(); app.close(); await mock.close(); await db.close();
process.exit(res.some((r) => !r.ok) && process.env.STRICT ? 1 : 0);
