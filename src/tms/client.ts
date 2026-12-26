// TMS client: per-key rate limit, retries with backoff, tolerant parsing, and one idempotency key per logical write.
import { config } from '../config.ts';
import { log } from '../pii.ts';

export interface NDR {
  ndr_id: string; awb: string; brand: string; reason_code: string; courier_remark: string; attempt_no?: number; attempted_at?: string;
  payment_mode?: string; cod_amount?: number; status?: string;
  customer: { name: string; phone?: string; preferred_language?: string | null };
  address: { line1: string; city: string; pincode: string; landmark?: string };
  items?: { sku?: string; name: string; qty?: number }[];
}
export class TMSError extends Error {
  status: number; code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
  /** 4xx: the TMS understood us and said no. Everything else means "we do not know whether it happened". */
  get rejected() { return this.status >= 400 && this.status < 500 && this.status !== 429 && this.status !== 408; }
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Sliding-window limiter. Bulk work (feed polling) uses a smaller share so customer-facing calls always have room. */
export class RateLimiter {
  private hits: { at: number; bulk: boolean }[] = [];
  private blockedUntil = 0;
  private max: number; private bulkMax: number; private windowMs: number;
  constructor(max: number, bulkMax: number, windowMs = 60_000) { this.max = max; this.bulkMax = bulkMax; this.windowMs = windowMs; }
  pause(ms: number) { this.blockedUntil = Math.max(this.blockedUntil, Date.now() + ms); }
  async take(bulk: boolean, deadline: number) {
    for (;;) {
      const t = Date.now();
      this.hits = this.hits.filter((h) => t - h.at < this.windowMs);
      const bulkHits = this.hits.filter((h) => h.bulk);
      let wait = this.blockedUntil - t;
      if (this.hits.length >= this.max) wait = Math.max(wait, this.hits[this.hits.length - this.max]!.at + this.windowMs - t);
      if (bulk && bulkHits.length >= this.bulkMax) wait = Math.max(wait, bulkHits[bulkHits.length - this.bulkMax]!.at + this.windowMs - t);
      if (wait <= 0) { this.hits.push({ at: t, bulk }); return; }
      if (t + wait > deadline) throw new TMSError(429, 'LOCAL_RATE_LIMIT', 'rate limit wait exceeds deadline');
      await sleep(wait + 5);
    }
  }
}
const limiters = new Map<string, RateLimiter>();
const limiterFor = (key: string) => {
  let l = limiters.get(key);
  if (!l) limiters.set(key, (l = new RateLimiter(config.tmsPerMinute, config.tmsBulkPerMinute)));
  return l;
};

interface CallOpts { method?: string; body?: unknown; idemKey?: string; bulk?: boolean; deadlineMs?: number }

export class TMSClient {
  private key: string; private base: string; private backoffMs: number;
  constructor(key: string, base = config.tmsBase, backoffMs = 300) { this.key = key; this.base = base; this.backoffMs = backoffMs; }

  async call(path: string, o: CallOpts = {}): Promise<any> {
    const method = o.method ?? 'GET';
    // Without a key a lost response would make a retry unsafe, so a write without one is a programming error.
    if (method !== 'GET' && !o.idemKey) throw new Error(`write without Idempotency-Key: ${path}`);
    const deadline = Date.now() + (o.deadlineMs ?? config.tmsDeadlineMs);
    let last = new TMSError(0, 'NETWORK', 'TMS unreachable');
    for (let attempt = 0; attempt < 8; attempt++) {
      await limiterFor(this.key).take(!!o.bulk, deadline);
      let retryAfter = 0;
      try {
        const res = await fetch(this.base + path, {
          method,
          headers: { authorization: `Bearer ${this.key}`, ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(o.idemKey ? { 'idempotency-key': o.idemKey } : {}) },
          body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
          signal: AbortSignal.timeout(Math.max(500, Math.min(config.tmsTimeoutMs, deadline - Date.now()))),
        });
        const text = await res.text(); // a dropped body also lands in catch and is retried with the same key
        let json: any = null;
        try { json = text ? JSON.parse(text) : {}; } catch { /* handled below */ }
        if (res.ok && json !== null) return json;
        last = res.ok ? new TMSError(502, 'BAD_BODY', 'unreadable response')
          : new TMSError(res.status, String(json?.error?.code ?? json?.code ?? res.status), String(json?.error?.message ?? json?.message ?? res.statusText));
        if (last.rejected) throw last;
        if (res.status === 429) {
          const ra = res.headers.get('retry-after');
          retryAfter = ra ? (Number.isFinite(Number(ra)) ? Number(ra) * 1000 : Math.max(0, Date.parse(ra) - Date.now())) || 1000 : 2000;
          limiterFor(this.key).pause(retryAfter);
        }
      } catch (e: any) {
        if (e instanceof TMSError) { if (e.rejected) throw e; last = e; }
        else last = new TMSError(0, 'NETWORK', e?.name === 'TimeoutError' ? 'timeout' : 'connection lost');
      }
      const backoff = Math.max(retryAfter, Math.min(8000, this.backoffMs * 2 ** attempt) * (0.7 + Math.random() * 0.6));
      log('tms.retry', { path: path.split('?')[0], attempt: attempt + 1, code: last.code });
      if (Date.now() + backoff > deadline) break;
      await sleep(backoff);
    }
    throw last;
  }

  /** One page of the feed. The docs give no response schema, so accept any wrapper around the array. */
  async ndrPage(page: number, status = 'open', perPage = 50): Promise<{ items: NDR[]; next: number | null }> {
    const r = await this.call(`/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`, { bulk: true, deadlineMs: 180_000 });
    const next = r?.next_page ?? r?.pagination?.next_page ?? r?.meta?.next_page ?? null;
    return { items: listOf(r), next: next === null ? null : Number(next) };
  }
  async *ndrFeed(status = 'open'): AsyncGenerator<NDR> {
    const seen = new Set<string>();
    for (let page: number | null = 1; page !== null; ) {
      const { items, next }: { items: NDR[]; next: number | null } = await this.ndrPage(page, status);
      for (const n of items) if (n?.ndr_id && !seen.has(n.ndr_id)) { seen.add(n.ndr_id); yield n; }
      page = next !== null && next > page ? next : null; // never loop on a bad cursor
    }
  }
  async ndrByAwb(awb: string): Promise<NDR | null> {
    const r = await this.call(`/v1/ndr?awb=${encodeURIComponent(awb)}`);
    const all = r?.awb && r?.ndr_id ? [r as NDR] : listOf(r).filter((n) => n.awb === awb);
    const open = all.filter((n) => n.status !== 'closed');
    const pick = (open.length ? open : all).sort((a, b) => String(a.attempted_at ?? '').localeCompare(String(b.attempted_at ?? '')));
    return pick[pick.length - 1] ?? null;
  }
  shipment(awb: string) { return this.call(`/v1/shipments/${encodeURIComponent(awb)}`); }

  async pincode(pin: string): Promise<{ serviceable: boolean; city?: string }> {
    try {
      const raw = await this.call(`/v1/pincodes/${pin}`);
      const r = raw?.data ?? raw?.pincode_info ?? raw ?? {};
      const f = r.serviceable ?? r.is_serviceable ?? r.serviceability ?? r.deliverable ?? true;
      return { serviceable: f === true || f === 'true' || f === 'yes' || f === 1 || f === 'serviceable', city: typeof r.city === 'string' ? r.city : undefined };
    } catch (e) {
      if (e instanceof TMSError && [400, 404, 422].includes(e.status)) return { serviceable: false };
      throw e;
    }
  }
  write(awb: string, op: string, payload: unknown, idemKey: string, deadlineMs?: number) {
    return this.call(`/v1/shipments/${encodeURIComponent(awb)}/${op}`, { method: 'POST', body: payload, idemKey, deadlineMs });
  }
  registerWebhook(url: string, idemKey: string) { return this.call('/v1/webhooks', { method: 'POST', body: { url }, idemKey }); }

  /** Creates a sandbox tenant. Each try uses a new name, because a repeated name may be refused. */
  static async provision(name: string, base = config.tmsBase, waitMs = 700): Promise<string> {
    let last = 'no response';
    for (let i = 0; i < 6; i++) {
      try {
        const unique = `${name}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const res = await fetch(`${base}/v1/sandbox/tenants`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: unique }), signal: AbortSignal.timeout(10_000) });
        const j: any = await res.json().catch(() => null), key = res.ok ? findKey(j) : undefined;
        if (key) return key;
        last = res.ok ? `HTTP ${res.status}, but no key found in fields: ${Object.keys(j ?? {}).join(', ')}` : `HTTP ${res.status} ${j?.error?.code ?? ''} ${j?.error?.message ?? ''}`.trim();
        if (res.ok) break; // it worked but we cannot read it: more tries would only create more tenants
      } catch (e: any) { last = e?.name === 'TimeoutError' ? 'timeout' : 'connection failed'; }
      await sleep(waitMs * 2 ** i);
    }
    throw new Error(`could not create a sandbox key (${last}). Try again later or set TMS_API_KEY`);
  }
}
/** The docs do not name the key field, so look for the usual names at any depth. */
export function findKey(j: any): string | undefined {
  if (!j || typeof j !== 'object') return undefined;
  for (const re of [/^(?:tms_?)?api_?key$/i, /^(?:access_?|secret_?|tenant_?)?key$/i, /token|secret/i]) for (const [k, v] of Object.entries(j)) if (re.test(k) && typeof v === 'string' && v) return v;
  for (const v of Object.values(j)) { const hit = findKey(v); if (hit) return hit; }
  return undefined;
}
function listOf(r: any): NDR[] {
  if (Array.isArray(r)) return r;
  for (const v of Object.values(r ?? {})) if (Array.isArray(v)) return v as NDR[];
  for (const v of Object.values(r ?? {})) if (v && typeof v === 'object') for (const w of Object.values(v)) if (Array.isArray(w) && (w[0] as any)?.awb) return w as NDR[];
  return [];
}
