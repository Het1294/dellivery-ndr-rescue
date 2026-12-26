process.env.LOG_SILENT = '1';
import { openDB, type DB } from '../src/db.ts';
import { Service } from '../src/service.ts';
import { config } from '../src/config.ts';
import { setClock } from '../src/time.ts';
import { MockTMS } from '../mock/tms.ts';
export const MONDAY = Date.parse('2026-12-21T04:30:00Z'), SATURDAY = Date.parse('2026-12-26T04:30:00Z');
export async function rig(o: { at?: number; db?: DB } = {}) {
  setClock(() => o.at ?? MONDAY);
  config.tmsPerMinute = 1e9; config.tmsBulkPerMinute = 1e9; config.tmsDeadlineMs = 3000; config.llmKey = '';
  const tms = await new MockTMS(() => 0.5).listen(); tms.faults.perMinute = 1e9;
  const db = o.db ?? (await openDB('', ':memory:')), svc = new Service(db, { tmsBase: tms.url, backoffMs: 1 });
  let n = 0;
  return {
    tms, db, svc,
    async talk(ndr: any = {}, turns: string[] = [], source: 'eval' | 'pilot' = 'eval') {
      const key = `key${++n}`, x = tms.add(key, ndr), ship = tms.tenants.get(key)!.get(x.awb)!;
      const r = (await svc.start(source, await svc.addTenant(key), x as any))!;
      const say = async (t: string) => (await svc.receive(r.conv.id, t)).map((m) => m.text).join('\n');
      const replies: string[] = []; for (const t of turns) replies.push(await say(t));
      return { id: r.conv.id, ship, ndr: x, open: r.out[0]?.text ?? '', replies, say, conv: async () => (await svc.get(r.conv.id))!, key };
    },
    close: async () => { await tms.close(); await db.close(); setClock(null); },
  };
}
