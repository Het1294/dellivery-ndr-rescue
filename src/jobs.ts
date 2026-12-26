// Pilot background work: feed polling, webhook intake, reminders, resuming writes, simulated customers.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { config } from './config.ts';
import { kvGet, kvSet } from './db.ts';
import { log } from './pii.ts';
import { TMSClient } from './tms/client.ts';
import { startSample } from './sample.ts';
import type { Service } from './service.ts';

export class Pilot {
  svc: Service; tenant = ''; error = ''; lastPoll = 0; polling = false; seen = 0; simulating = 0; sample = false;
  private known: Set<string> | null = null; private savedChecked = false;
  constructor(svc: Service) { this.svc = svc; }
  private secret = () => createHash('sha256').update('hook:' + config.appSecret).digest('hex').slice(0, 32);
  checkHook = (s: string) => s === this.secret();

  async connect(): Promise<boolean> {
    if (this.tenant) return true;
    try {
      if (config.tmsKey) this.tenant = await this.svc.addTenant(config.tmsKey);
      else {
        const saved = this.savedChecked ? undefined : await kvGet(this.svc.db, 'pilot_tenant');
        this.savedChecked = true;
        if (saved) { await this.svc.client(saved); this.tenant = saved; }
        else if (config.tmsAutoProvision) { this.tenant = await this.svc.addTenant(await TMSClient.provision('ndr-rescue-pilot', this.svc.tmsBase)); await kvSet(this.svc.db, 'pilot_tenant', this.tenant); }
        else { this.error = 'TMS_API_KEY is not set'; return false; }
      }
      this.error = '';
      if (config.publicUrl) {
        const url = `${config.publicUrl}/api/webhooks/tms/${this.secret()}`;
        (await this.svc.client(this.tenant)).registerWebhook(url, 'hook-' + createHash('sha256').update(url).digest('hex').slice(0, 24)).catch((e) => log('webhook.register_failed', { error: String(e?.message) }));
      }
      return true;
    } catch (e: any) { this.error = String(e?.message ?? e); log('pilot.connect_failed', { error: this.error }); return false; }
  }
  /** The webhook drops events, so the poll is the source of truth. Duplicates are ignored by a unique index. */
  async poll() {
    if (this.polling || !(await this.connect())) return;
    this.polling = true; this.seen = 0;
    try {
      const have = (this.known ??= new Set((await this.svc.db.q("SELECT ndr_id FROM conversations WHERE source = 'pilot' AND tenant = ?", [this.tenant])).map((r) => r.ndr_id)));
      for await (const n of (await this.svc.client(this.tenant)).ndrFeed('open')) {
        this.seen++;
        if (!have.has(n.ndr_id) && have.size < config.maxPilotEvents) { have.add(n.ndr_id); await this.svc.start('pilot', this.tenant, n); }
      }
      this.lastPoll = Date.now(); this.error = '';
    } catch (e: any) { this.error = `poll: ${e?.message ?? e}`; log('poll.failed', { error: this.error }); }
    finally { this.polling = false; }
  }
  /** No key yet: show labelled sample shipments so the console is usable. Real data takes over as soon as a key works. */
  async pollOrSample() {
    await this.poll();
    if (!this.tenant && !this.sample) { await startSample(this.svc); this.sample = true; }
  }
  /** The body only tells us which shipment to look up; the facts come from the TMS. */
  async hook(body: any) {
    const awb = body?.awb ?? body?.data?.awb ?? body?.ndr?.awb ?? body?.event?.awb;
    if (typeof awb !== 'string' || !/^[\w-]{4,40}$/.test(awb) || !(await this.connect())) return false;
    const n = await (await this.svc.client(this.tenant)).ndrByAwb(awb);
    if (n) await this.svc.start('pilot', this.tenant, n);
    return !!n;
  }
  /** Demo aid: scripted customers from the pilot pack answer open pilot conversations through the real agent and the real TMS. */
  async simulate(n: number) {
    if (this.simulating) return 0;
    const samples = readFileSync(new URL('../data/sample_conversations.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((s) => s.customer_turns.length);
    const open = await this.svc.db.q("SELECT id, reason FROM conversations WHERE source = ? AND status = 'contacted' AND human = 0 ORDER BY created_at DESC LIMIT 400", [this.tenant ? 'pilot' : 'sample']);
    const pairs: [string, any][] = [];
    for (const r of open.sort(() => Math.random() - 0.5)) { if (pairs.length >= n) break; const fit = samples.filter((s) => s.reason_code === r.reason); if (fit.length) pairs.push([r.id, fit[Math.floor(Math.random() * fit.length)]]); }
    this.simulating = pairs.length;
    void (async () => {
      for (const [id, s] of pairs) {
        try { await this.svc.db.q('UPDATE conversations SET simulated = 1 WHERE id = ?', [id]); for (const t of s.customer_turns) await this.svc.receive(id, t); }
        catch (e: any) { log('simulate.error', { error: String(e?.message) }); }
        this.simulating--;
      }
      this.simulating = 0;
    })();
    return pairs.length;
  }
  run() {
    const every = (ms: number, fn: () => Promise<unknown>) => { let busy = false; setInterval(async () => { if (busy) return; busy = true; try { await fn(); } catch (e: any) { log('job.error', { error: String(e?.message ?? e) }); } busy = false; }, ms).unref(); };
    every(30_000, () => this.svc.resumePending());
    if (config.pilot) { void this.pollOrSample(); every(20 * 60_000, () => this.svc.sweepSilent()); every(3 * 60_000, async () => { if (!this.tenant) await this.pollOrSample(); }); every(config.pollMinutes * 60_000, () => this.poll()); }
    if (config.publicUrl.startsWith('https')) every(10 * 60_000, () => fetch(`${config.publicUrl}/healthz`, { signal: AbortSignal.timeout(20_000) })); // keeps a free instance awake
  }
}
