import { test } from 'node:test'; import assert from 'node:assert/strict';
import { rig } from './helpers.ts'; import { makeApp } from '../src/server.ts'; import { Pilot } from '../src/jobs.ts';
async function up(r: Awaited<ReturnType<typeof rig>>, o: any) {
  const p = new Pilot(r.svc), app = makeApp(r.db, r.svc, p, o); await new Promise<void>((ok) => app.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(app.address() as any).port}`;
  return { p, app, base, post: async (u: string, b: any, h = {}) => { const x = await fetch(base + u, { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body: JSON.stringify(b) }); return { code: x.status, body: (await x.json()) as any }; } };
}
test('eval hooks: exact contract, retried start does not message twice', async () => {
  const r = await rig(), s = await up(r, { evalHooks: true }), n = r.tms.add('kk');
  const a = await s.post('/api/eval/conversations', { awb: n.awb, tms_api_key: 'kk' }), b = await s.post('/api/eval/conversations', { awb: n.awb, tms_api_key: 'kk' });
  assert.equal(a.code, 200); assert.deepEqual(Object.keys(a.body).sort(), ['conversation_id', 'messages']); assert.deepEqual(a.body, b.body);
  const m = await s.post(`/api/eval/conversations/${a.body.conversation_id}/messages`, { text: 'tomorrow evening' }); assert.ok(m.body.messages[0].text); assert.deepEqual(Object.keys(m.body), ['messages']);
  assert.equal((await s.post('/api/eval/conversations', { awb: 'NOPE', tms_api_key: 'kk' })).code, 404);
  assert.equal((await s.post('/api/eval/conversations', { awb: n.awb, tms_api_key: 'bad' })).code, 401);
  assert.equal((await s.post('/api/eval/conversations', {})).code, 400);
  s.app.closeAllConnections(); s.app.close(); await r.close();
});
test('hooks off by flag, console needs the password, keys are not stored in clear', async () => {
  const r = await rig(), s = await up(r, { evalHooks: false, password: 'pw' });
  assert.equal((await s.post('/api/eval/conversations', { awb: 'a', tms_api_key: 'b' })).code, 404);
  assert.equal((await fetch(s.base + '/api/ops/metrics')).status, 401);
  const ok = await fetch(s.base + '/api/ops/metrics', { headers: { authorization: 'Basic ' + Buffer.from('ops:pw').toString('base64') } }); assert.equal(ok.status, 200);
  await r.svc.addTenant('super-secret-key'); assert.ok(!JSON.stringify(await r.db.q('SELECT * FROM kv')).includes('super-secret-key'));
  s.app.closeAllConnections(); s.app.close(); await r.close();
});
test('no TMS key: labelled sample data, kept apart from the pilot, survives a restart; test hooks still use the real TMS', async () => {
  const { startSample, SAMPLE } = await import('../src/sample.ts'); const r = await rig(), s = await up(r, { evalHooks: true });
  await startSample(r.svc);
  const get = async (u: string) => (await fetch(s.base + '/api/ops/' + u)).json() as any;
  assert.equal((await get('metrics?source=sample')).contacted, 120); assert.equal((await get('metrics')).contacted, 0);
  const id = (await r.db.q("SELECT id FROM conversations WHERE source = 'sample' AND reason = 'CUSTOMER_NOT_REACHABLE' LIMIT 1"))[0]!.id;
  await r.svc.receive(id, 'day after tomorrow evening'); await r.svc.receive(id, 'yes'); const c = (await r.svc.get(id))!; assert.equal(c.outcome, 'reattempt');
  assert.match(JSON.stringify(await (await r.svc.client(SAMPLE)).shipment(c.awb)), /reattempt_scheduled/);
  const n = r.tms.add('kk'), a = await s.post('/api/eval/conversations', { awb: n.awb, tms_api_key: 'kk' }); assert.equal(a.code, 200); assert.equal((await get('metrics?source=eval')).contacted, 1);
  s.app.closeAllConnections(); s.app.close(); await r.close();
});
test('poll and webhook deliver the same NDR: one conversation', async () => {
  const r = await rig(), p = new Pilot(r.svc); for (let i = 0; i < 70; i++) r.tms.add('pilot'); p.tenant = await r.svc.addTenant('pilot');
  await p.poll(); const awb = [...r.tms.tenants.get('pilot')!.keys()][0]; await p.hook({ data: { awb } }); await p.poll();
  assert.equal((await r.db.q('SELECT id FROM conversations')).length, 70); await r.close();
});
test('idle app and open browsers make no database queries, so a serverless database can sleep', async () => {
  const r = await rig(), s = await up(r, { evalHooks: true }); for (let i = 0; i < 5; i++) r.tms.add('pilot'); s.p.tenant = await r.svc.addTenant('pilot');
  await s.p.poll(); const id = (await r.db.q('SELECT id FROM conversations LIMIT 1'))[0]!.id;
  await r.svc.receive(id, 'day after tomorrow evening'); await r.svc.receive(id, 'yes');
  await r.db.q("UPDATE conversations SET status = 'resolved'");
  const urls = ['/api/ops/state', '/api/ops/metrics', '/api/ops/conversations?page=1', `/api/ops/conversations/${id}`, `/api/chat/${id}`, '/healthz'];
  const round = async () => { for (const u of urls) assert.equal((await fetch(s.base + u)).status, 200); await r.svc.resumePending(); await r.svc.sweepSilent(); await s.p.poll(); };
  await round();
  const real = r.db.q; let n = 0; r.db.q = (...a: any[]) => { n++; return (real as any)(...a); };
  await round(); await round(); assert.equal(n, 0);
  r.db.q = real; await r.svc.takeover(id, true); // a change must show at once
  assert.equal(((await (await fetch(s.base + `/api/ops/conversations/${id}`)).json()) as any).human, true);
  s.app.closeAllConnections(); s.app.close(); await r.close();
});
