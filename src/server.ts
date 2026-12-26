import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual, createHash } from 'node:crypto';
import { config } from './config.ts';
import { openDB, type DB } from './db.ts';
import { log } from './pii.ts';
import { Service, type Conv, type Op } from './service.ts';
import { Pilot } from './jobs.ts';
import { metrics } from './metrics.ts';
import { brandConfig, saveBrand } from './brands.ts';
import { llmReady } from './agent/llm.ts';
import { TMSError } from './tms/client.ts';
import { validDays } from './time.ts';

class Http extends Error { code: number; constructor(code: number, m: string) { super(m); this.code = code; } }
const page = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url));
const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
const maskPhone = (p?: string) => (p ? `${p.slice(0, 2)}••••••${p.slice(-2)}` : '');

async function readBody(req: IncomingMessage): Promise<any> {
  const parts: Buffer[] = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 100_000) throw new Http(413, 'body too large'); parts.push(c); }
  if (!n) return {};
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) ?? {}; } catch { throw new Http(400, 'invalid JSON'); }
}
/** The console list never carries more personal data than the desk needs. */
const card = (c: any) => ({ id: c.id, awb: c.awb, brand: c.brand, reason: c.reason, status: c.status, outcome: c.outcome, lang: c.lang, human: !!c.human, reminded: !!c.reminded, replied: !!c.replied, simulated: !!c.simulated, source: c.source, updated_at: Number(c.updated_at), attempted_at: c.attempted_at === null ? null : Number(c.attempted_at), name: (typeof c.ndr === 'string' ? JSON.parse(c.ndr) : c.ndr).customer.name });

export function makeApp(db: DB, svc: Service, pilot: Pilot, o: { evalHooks: boolean; password?: string }) {
  const started = Date.now();
  // Answers are reused until something changes, so polling browsers do not keep a serverless database awake.
  const cache = new Map<string, { v: number; out: unknown }>();
  const memo = async <T,>(key: string, fn: () => Promise<T>): Promise<T> => {
    const v = svc.version, hit = cache.get(key);
    if (hit && hit.v === v) return hit.out as T;
    const out = await fn();
    if (cache.size > 300) cache.clear();
    cache.set(key, { v, out });
    return out;
  };
  const conv = async (id: string): Promise<Conv> => { const c = await svc.get(id); if (!c) throw new Http(404, 'conversation not found'); return c; };

  async function route(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
    const url = new URL(req.url ?? '/', 'http://x'), P = url.pathname.replace(/\/+$/, '') || '/', M = req.method ?? 'GET', q = url.searchParams;
    const html = (f: string) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' }); res.end(page(f)); return undefined; };
    let m: RegExpMatchArray | null;

    if (P === '/healthz') return { ok: true, db: db.kind, llm: llmReady(), eval_hooks: o.evalHooks, pilot: pilot.tenant ? 'connected' : pilot.error || 'off', uptime_s: Math.round((Date.now() - started) / 1000) };
    if (P === '/' && M === 'GET') return html('index.html');

    // ----- test hooks (EVAL_HOOKS=1) -----
    if (P.startsWith('/api/eval/')) {
      if (!o.evalHooks) throw new Http(404, 'eval hooks are disabled');
      if (P === '/api/eval/conversations' && M === 'POST') {
        const b = await readBody(req);
        if (typeof b.awb !== 'string' || typeof b.tms_api_key !== 'string' || !b.awb || !b.tms_api_key) throw new Http(400, 'awb and tms_api_key are required');
        const tenant = await svc.addTenant(b.tms_api_key);
        return svc.lock(`start:${tenant}:${b.awb}`, async () => {
          // A repeated start (for example after a client timeout) returns the untouched conversation instead of messaging twice.
          const prior = (await db.q("SELECT id FROM conversations WHERE source = 'eval' AND tenant = ? AND awb = ? AND status = 'contacted' AND replied = 0 ORDER BY created_at DESC LIMIT 1", [tenant, b.awb]))[0];
          if (prior) return { conversation_id: prior.id, messages: (await svc.messages(prior.id)).filter((x) => x.sender === 'agent').map((x) => ({ text: x.text })) };
          const ndr = await (await svc.client(tenant)).ndrByAwb(b.awb);
          if (!ndr) throw new Http(404, 'no NDR found for this awb');
          const r = await svc.start('eval', tenant, ndr);
          return { conversation_id: r!.conv.id, messages: r!.out };
        });
      }
      if ((m = P.match(/^\/api\/eval\/conversations\/(\w+)\/messages$/)) && M === 'POST') {
        const b = await readBody(req); await conv(m[1]!);
        if (typeof b.text !== 'string') throw new Http(400, 'text is required');
        return { messages: await svc.receive(m[1]!, b.text) };
      }
      throw new Http(404, 'not found');
    }

    // ----- customer channel: the conversation id is an unguessable link token -----
    if ((m = P.match(/^\/chat\/(\w+)$/)) && M === 'GET') return html('chat.html');
    if ((m = P.match(/^\/api\/chat\/(\w+)$/))) {
      const id = m[1]!;
      if (M === 'POST') { const b = await readBody(req); if (typeof b.text !== 'string' || !b.text.trim()) throw new Http(400, 'text is required'); await conv(id); await svc.receive(id, b.text); }
      return memo(`chat:${id}`, async () => { const c = await conv(id); return { brand: c.brand, status: c.status, messages: (await svc.messages(c.id)).map((x) => ({ from: x.sender === 'customer' ? 'me' : x.sender, text: x.text, at: Number(x.at) })) }; });
    }
    if ((m = P.match(/^\/api\/webhooks\/tms\/(\w+)$/)) && M === 'POST') { if (!pilot.checkHook(m[1]!)) throw new Http(404, 'not found'); const b = await readBody(req); void pilot.hook(b).catch((e) => log('webhook.error', { error: String(e?.message) })); return { ok: true }; }

    // ----- ops console -----
    if (P === '/console' || P.startsWith('/api/ops/')) {
      if (o.password) {
        const [, pw = ''] = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString().split(/:(.*)/s);
        if (!same(pw, o.password)) { res.setHeader('www-authenticate', 'Basic realm="Dellivery ops"'); throw new Http(401, 'login required'); }
      }
      if (M === 'POST' && !(req.headers['content-type'] ?? '').startsWith('application/json')) throw new Http(415, 'JSON only'); // blocks cross-site form posts
      if (P === '/console') return html('console.html');
      if (P === '/api/ops/state') return { pilot: { connected: !!pilot.tenant, error: pilot.error, polling: pilot.polling, seen: pilot.seen, last_poll: pilot.lastPoll, simulating: pilot.simulating }, sample: !pilot.tenant && pilot.sample, llm: llmReady(), days: validDays(), brands: await memo('brands', async () => (await db.q('SELECT DISTINCT brand FROM conversations ORDER BY brand')).map((r) => r.brand)) };
      if (P === '/api/ops/metrics') return memo(req.url!, () => metrics(db, { source: q.get('source') ?? undefined, brand: q.get('brand') ?? undefined, simulated: q.get('simulated') ?? undefined }));
      if (P === '/api/ops/conversations') return memo(req.url!, async () => {
        const w = ['source = ?'], a: unknown[] = [['eval', 'sample'].includes(q.get('source') ?? '') ? q.get('source') : 'pilot'];
        for (const k of ['status', 'reason', 'brand', 'lang'] as const) if (q.get(k)) { w.push(`${k} = ?`); a.push(q.get(k)); }
        if (q.get('q')) { w.push('(LOWER(awb) LIKE ? OR LOWER(ndr) LIKE ?)'); const s = `%${q.get('q')!.toLowerCase().replace(/[%_]/g, '')}%`; a.push(s, s); }
        const size = 50, pg = Math.max(1, Number(q.get('page')) || 1);
        const total = Number((await db.q(`SELECT COUNT(*) AS n FROM conversations WHERE ${w.join(' AND ')}`, a))[0]!.n);
        const rows = await db.q(`SELECT * FROM conversations WHERE ${w.join(' AND ')} ORDER BY CASE WHEN status = 'needs_human' THEN 0 WHEN status = 'human' THEN 1 WHEN replied = 1 THEN 2 ELSE 3 END, updated_at DESC, id LIMIT ${size} OFFSET ${(pg - 1) * size}`, a);
        return { total, page: pg, pages: Math.max(1, Math.ceil(total / size)), items: rows.map(card) };
      });
      if ((m = P.match(/^\/api\/ops\/conversations\/(\w+)(?:\/(\w+))?$/))) {
        const id = m[1]!, act = m[2];
        if (M === 'GET' && !act) return memo(`ops:${id}`, async () => { const c = await conv(id); return { ...card({ ...c, updated_at: 0, attempted_at: c.ndr.attempted_at ? Date.parse(c.ndr.attempted_at) : null }), phone: maskPhone(c.ndr.customer.phone), address: c.ndr.address, remark: c.ndr.courier_remark, amount: c.ndr.cod_amount, items: c.ndr.items, saved: c.state.done, saving: !!c.state.committing, messages: (await svc.messages(c.id)).map((x) => ({ from: x.sender, text: x.text, at: Number(x.at) })), timeline: await svc.timeline(c) }; });
        const c = await conv(id);
        if (M === 'GET' && act === 'shipment') return (await svc.client(c.tenant)).shipment(c.awb);
        if (M !== 'POST') throw new Http(405, 'method not allowed');
        const b = await readBody(req); let err: string | null = null;
        if (act === 'takeover') await svc.takeover(c.id, true);
        else if (act === 'release') await svc.takeover(c.id, false);
        else if (act === 'remind') { if (!(await svc.remind(c.id))) err = 'A reminder was already sent, or this conversation is closed.'; }
        else if (act === 'reply') { if (typeof b.text !== 'string' || !b.text.trim()) throw new Http(400, 'text is required'); err = await svc.deskReply(c.id, b.text.trim()); }
        else if (act === 'action') {
          const op: Op | null = b.op === 'reattempt' ? { op: 'reattempt', date: String(b.date), slot: b.slot, note: 'Booked by the NDR desk' } : b.op === 'rto' ? { op: 'rto', reason: 'confirmed_by_desk' } : null;
          if (!op) throw new Http(400, 'unknown action');
          err = await svc.deskAction(c.id, op);
        } else throw new Http(404, 'not found');
        if (err) throw new Http(409, err);
        return { ok: true };
      }
      if ((m = P.match(/^\/api\/ops\/brands\/(.+)$/))) { const n = decodeURIComponent(m[1]!); return M === 'POST' ? saveBrand(db, n, await readBody(req)) : brandConfig(db, n); }
      if (P === '/api/ops/simulate' && M === 'POST') return { started: await pilot.simulate(Math.min(25, Math.max(1, Number((await readBody(req)).count) || 10))) };
    }
    throw new Http(404, 'not found');
  }

  return createServer(async (req, res) => {
    try {
      const out = await route(req, res);
      if (out !== undefined) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(out)); }
    } catch (e: any) {
      const code = e instanceof Http ? e.code : e instanceof TMSError ? (e.status === 401 ? 401 : 502) : 500;
      if (code === 500) log('http.error', { error: String(e?.message ?? e).slice(0, 200) });
      if (!res.headersSent) res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: code === 500 ? 'internal error' : e.message }));
    }
  });
}

if (import.meta.main ?? process.argv[1]?.endsWith('server.ts')) {
  let tmsBase = config.tmsBase;
  if (config.mockTms) { const { MockTMS } = await import('../mock/tms.ts'); const mock = await new MockTMS().listen(); mock.faults.error500 = 0.1; mock.faults.loseResponse = 0.1; tmsBase = mock.url; }
  const db = await openDB(config.databaseUrl, config.mockTms ? ':memory:' : config.sqlitePath);
  const svc = new Service(db, { tmsBase }), pilot = new Pilot(svc);
  makeApp(db, svc, pilot, { evalHooks: config.evalHooks, password: config.consolePassword }).listen(config.port, () => log('listening', { port: config.port, db: db.kind, llm: llmReady() }));
  pilot.run();
  process.on('unhandledRejection', (e: any) => log('unhandled', { error: String(e?.message ?? e) }));
}
