// In-memory stand-in for the TMS sandbox, built from its public docs. Used by tests, the eval harness and local development.
// Faults: 500 before the write, a lost response after the write, 429 with Retry-After. It counts real bookings, so double writes are visible.
import { createServer, type Server } from 'node:http';
import { dayProblem, now, SLOTS } from '../src/time.ts';

export interface Faults { error500: number; loseResponse: number; perMinute: number; down: boolean }
interface Ship { ndr: any; status: string; timeline: any[]; bookings: any[]; address?: any; mode: string; rto?: string; optOut: number; writes: number }
export class MockTMS {
  faults: Faults = { error500: 0, loseResponse: 0, perMinute: 30, down: false };
  tenants = new Map<string, Map<string, Ship>>();
  hits = new Map<string, number[]>();
  idem = new Map<string, { code: number; body: any }>();
  server!: Server; url = ''; calls = 0; tooMany = 0; private n = 0;
  rand: () => number; unserviceable = new Set(['999999', '110099']);
  constructor(rand: () => number = Math.random) { this.rand = rand; }

  tenant(key: string, events: any[] = []) { const m = new Map<string, Ship>(); for (const e of events) m.set(e.awb, this.ship(e)); this.tenants.set(key, m); return m; }
  ship(ndr: any): Ship { return { ndr, status: 'ndr_open', timeline: [{ type: 'ndr', at: ndr.attempted_at }], bookings: [], mode: 'COD', optOut: 0, writes: 0 }; }
  add(key: string, o: Partial<any> = {}) {
    const i = ++this.n, reason = o.reason_code ?? 'CUSTOMER_NOT_REACHABLE';
    const remark: Record<string, string> = { CUSTOMER_NOT_REACHABLE: 'Phone switched off, no answer at door', ADDRESS_ISSUE: 'Pincode mismatch', CUSTOMER_REFUSED: 'Refused at door', FUTURE_DELIVERY_REQUESTED: 'Customer asked to come later', COD_NOT_READY: 'Customer did not have cash' };
    const ndr = { ndr_id: `NDRT${i}`, awb: `DLVT${1000 + i}`, brand: o.brand ?? 'Plum', reason_code: reason, courier_remark: o.courier_remark ?? remark[reason], attempt_no: 1, attempted_at: new Date(now()).toISOString(), payment_mode: 'COD', cod_amount: 599,
      customer: { name: o.customer_name ?? 'Kavya Sharma', phone: o.phone ?? `98${String(10000000 + i)}`, preferred_language: o.language ?? null }, address: { line1: '108, Civil Lines', city: 'Mumbai', pincode: '400013' }, items: [{ sku: 'SKU1', name: 'Kurta', qty: 1 }] };
    (this.tenants.get(key) ?? this.tenant(key)).set(ndr.awb, this.ship(ndr));
    return ndr;
  }
  async listen(port = 0) {
    this.server = createServer(async (req, res) => {
      let body = ''; for await (const c of req) body += c;
      const send = (code: number, b: any, h: Record<string, string> = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(b)); };
      const fail = (code: number, c: string, m = c) => send(code, { error: { code: c, message: m } });
      this.calls++;
      const url = new URL(req.url!, 'http://x'), p = url.pathname.split('/').filter(Boolean), data = body ? JSON.parse(body) : {};
      if (req.method === 'POST' && url.pathname === '/v1/sandbox/tenants') { const key = 'mock_' + ++this.n; this.tenant(key); for (let i = 0; i < 60; i++) this.add(key, { reason_code: ['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'CUSTOMER_REFUSED', 'COD_NOT_READY', 'FUTURE_DELIVERY_REQUESTED'][i % 5], language: [null, 'en', 'hi', 'ta'][i % 4], brand: ['Plum', 'boAt', 'Snitch', 'Wakefit'][i % 4] }); return send(201, { api_key: key }); }
      const key = (req.headers.authorization ?? '').replace('Bearer ', ''), T = this.tenants.get(key);
      if (!T) return fail(401, 'UNAUTHORIZED', 'Missing or invalid API key');
      const h = (this.hits.get(key) ?? []).filter((t) => Date.now() - t < 60_000);
      if (h.length >= this.faults.perMinute) { this.tooMany++; return send(429, { error: { code: 'RATE_LIMITED' } }, { 'retry-after': '1' }); }
      h.push(Date.now()); this.hits.set(key, h);
      if (this.faults.down || this.rand() < this.faults.error500) return fail(500, 'INTERNAL');
      if (req.method === 'GET' && p[1] === 'ndr') {
        const awb = url.searchParams.get('awb'), page = Number(url.searchParams.get('page') ?? 1), per = Number(url.searchParams.get('per_page') ?? 50), st = url.searchParams.get('status');
        const all = [...T.values()].filter((s) => (!awb || s.ndr.awb === awb) && (!st || (st === 'open') === (s.status === 'ndr_open'))).map((s) => s.ndr);
        return send(200, { data: all.slice((page - 1) * per, page * per), page, next_page: page * per < all.length ? page + 1 : null });
      }
      if (req.method === 'GET' && p[1] === 'pincodes') return send(200, { pincode: p[2], serviceable: /^\d{6}$/.test(p[2]!) && !this.unserviceable.has(p[2]!) });
      if (p[1] === 'webhooks') return send(201, { ok: true });
      if (p[1] === 'sandbox') return send(201, this.add(key, data));
      const s = T.get(p[2] ?? '');
      if (!s) return fail(404, 'NOT_FOUND');
      if (req.method === 'GET') return send(200, { awb: s.ndr.awb, status: s.status, timeline: s.timeline });
      const ik = req.headers['idempotency-key'] ? `${key}:${req.headers['idempotency-key']}` : '';
      let r = ik ? this.idem.get(ik) : undefined;
      if (!r) { r = this.apply(s, p[3]!, data); if (ik && r.code < 400) this.idem.set(ik, r); }
      if (this.rand() < this.faults.loseResponse) { req.socket.destroy(); return; } // the write happened, the answer is lost
      return send(r.code, r.body);
    });
    await new Promise<void>((ok) => this.server.listen(port, '127.0.0.1', ok));
    this.url = `http://127.0.0.1:${(this.server.address() as any).port}`;
    return this;
  }
  /** Puts back a write that an earlier process made. */
  replay(key: string, awb: string, op: string, d: any, idemKey: string) { const s = this.tenants.get(key)?.get(awb); if (s) this.idem.set(`${key}:${idemKey}`, this.apply(s, op, d, true)); }
  private apply(s: Ship, op: string, d: any, trusted = false): { code: number; body: any } {
    const no = (code: string) => ({ code: 422, body: { error: { code, message: code } } }), t = (type: string) => { s.writes++; s.timeline.push({ type, at: new Date(now()).toISOString(), ...d }); return { code: 200, body: { ok: true, status: s.status } }; };
    if (op === 'reattempt') { if ((!trusted && dayProblem(d.date)) || !SLOTS.includes(d.slot)) return no('INVALID_DATE'); s.bookings.push(d); s.status = 'reattempt_scheduled'; return t('reattempt'); }
    if (op === 'address') { if (!/^\d{6}$/.test(d.pincode) || this.unserviceable.has(d.pincode)) return no('PINCODE_NOT_SERVICEABLE'); s.address = d; return t('address'); }
    if (op === 'payment-mode') { if (d.mode !== 'prepaid') return no('INVALID_MODE'); s.mode = 'prepaid'; return t('payment_mode'); }
    if (op === 'rto') { s.rto = d.reason; s.status = 'rto_confirmed'; return t('rto'); }
    if (op === 'opt-out') { s.optOut++; return t('opt_out'); }
    return { code: 404, body: { error: { code: 'NOT_FOUND' } } };
  }
  close() { this.server.closeAllConnections(); return new Promise((r) => this.server.close(r)); }
}
