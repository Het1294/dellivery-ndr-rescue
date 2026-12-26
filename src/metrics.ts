import { config } from './config.ts';
import { costInr } from './agent/llm.ts';
import type { DB } from './db.ts';

export async function metrics(db: DB, f: { source?: string; brand?: string; simulated?: string } = {}) {
  const w = ['c.source = ?'], a: unknown[] = [f.source === 'eval' || f.source === 'sample' ? f.source : 'pilot'];
  if (f.brand) { w.push('c.brand = ?'); a.push(f.brand); }
  if (f.simulated === '0') w.push('c.simulated = 0');
  const W = w.join(' AND ');
  const rows = await db.q(`SELECT status, outcome, reason, brand, simulated, replied, reminded, last_out_at, created_at, resolved_at, attempted_at FROM conversations c WHERE ${W}`, a);
  const llm = (await db.q(`SELECT COUNT(*) AS n, COALESCE(SUM(l.tokens_in),0) AS ti, COALESCE(SUM(l.tokens_out),0) AS tos FROM llm_calls l JOIN conversations c ON c.id = l.conv_id WHERE ${W}`, a))[0]!;
  const contacted = rows.filter((r) => r.last_out_at !== null);
  const isRescue = (r: any) => /reattempt|address_update|prepaid/.test(r.outcome ?? '') && !/rto/.test(r.outcome ?? '');
  const closed = contacted.filter((r) => r.resolved_at !== null);
  const rescued = contacted.filter(isRescue);
  const mins = closed.map((r) => (Number(r.resolved_at) - Number(r.created_at)) / 60_000).sort((x, y) => x - y);
  const count = (k: string) => { const o: Record<string, number> = {}; for (const r of contacted) { const v = r[k] ?? 'open'; o[v] = (o[v] ?? 0) + 1; } return o; };
  const by = (k: string) => Object.entries(contacted.reduce((o: any, r) => { const x = (o[r[k]] ??= { contacted: 0, replied: 0, rescued: 0 }); x.contacted++; x.replied += r.replied; x.rescued += +isRescue(r); return o; }, {})).map(([name, v]: any) => ({ name, ...v })).sort((x, y) => y.contacted - x.contacted);
  const llmInr = costInr(Number(llm.ti), Number(llm.tos));
  const msgInr = (contacted.length + contacted.filter((r) => r.reminded).length) * config.templateMsgInr;
  const replied = contacted.filter((r) => r.replied).length;
  return {
    received: rows.length, contacted: contacted.length, replied, resolved: closed.length, rescued: rescued.length,
    rescued_pct: contacted.length ? (100 * rescued.length) / contacted.length : null, rescued_pct_of_replied: replied ? (100 * rescued.length) / replied : null,
    needs_human: contacted.filter((r) => r.status === 'needs_human').length, simulated: contacted.filter((r) => r.simulated).length,
    median_minutes_to_resolve: mins.length ? (mins.length % 2 ? mins[(mins.length - 1) / 2]! : (mins[mins.length / 2 - 1]! + mins[mins.length / 2]!) / 2) : null,
    outcomes: count('outcome'), statuses: count('status'), by_reason: by('reason'), by_brand: by('brand'),
    cost: { llm_calls: Number(llm.n), llm_inr: llmInr, messages_inr: msgInr, total_inr: llmInr + msgInr, per_rescued_inr: rescued.length ? (llmInr + msgInr) / rescued.length : null },
  };
}
