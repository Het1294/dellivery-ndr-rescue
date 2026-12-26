// Stand-in data for the console while the real TMS will not give us a key. 120 shipments from the pilot pack live in an
// in-process TMS. They are stored under their own source, labelled in the console, and never mixed into pilot metrics.
import { readFileSync } from 'node:fs';
import { MockTMS } from '../mock/tms.ts';
import { now } from './time.ts';
import { log } from './pii.ts';
import { TMSClient, type NDR } from './tms/client.ts';
import type { Service } from './service.ts';

export const SAMPLE = 'sample';
let started = false;
export async function startSample(svc: Service): Promise<void> {
  if (started) return;
  started = true;
  try {
    const events = readFileSync(new URL('../data/sample_events.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l, i) => ({ ...JSON.parse(l), attempted_at: new Date(now() - (i + 1) * 11 * 60_000).toISOString() }) as NDR);
    const tms = await new MockTMS().listen();
    tms.server.unref(); tms.faults.perMinute = 1e9; tms.tenant(SAMPLE, events);
    const client = new TMSClient(SAMPLE, tms.url);
    // The stand-in forgets everything on restart: replay what the database says was already saved.
    for (const w of await svc.db.q("SELECT awb, op, payload, idem_key FROM writes WHERE tenant = ? AND status = 'done' ORDER BY done_at", [SAMPLE])) await tms.replay(SAMPLE, w.awb, w.op, JSON.parse(w.payload), w.idem_key);
    svc.useClient(SAMPLE, client);
    const have = new Set((await svc.db.q('SELECT awb FROM conversations WHERE tenant = ?', [SAMPLE])).map((r) => r.awb));
    for (const n of events) if (!have.has(n.awb)) await svc.start('sample', SAMPLE, n);
    log('sample.ready', { shipments: events.length });
  } catch (e: any) { started = false; log('sample.failed', { error: String(e?.message ?? e) }); }
}
