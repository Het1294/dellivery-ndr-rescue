// Live check against the real TMS sandbox. Uses TMS_API_KEY if set, otherwise creates its own sandbox key.
//   node scripts/smoke.ts                       runs the agent in this process
//   node scripts/smoke.ts https://your-app      runs through the deployed test hooks
process.env.LOG_SILENT ??= '1';
import { config } from '../src/config.ts';
import { openDB } from '../src/db.ts';
import { Service } from '../src/service.ts';
import { TMSClient } from '../src/tms/client.ts';
import { randomUUID } from 'node:crypto';

const app = process.argv[2]?.replace(/\/$/, ''), key = config.tmsKey || await TMSClient.provision('ndr-rescue-smoke').catch((e) => { console.log('STOPPED: ' + e.message); process.exit(1); }), tms = new TMSClient(key);
console.log(config.tmsKey ? '1. using TMS_API_KEY' : '1. sandbox key created');
const page = await tms.ndrPage(1); console.log(`2. feed page 1: ${page.items.length} events, next page ${page.next}`);
if (page.items.length !== 50 || page.next !== 2) console.log('   ! expected 50 events and next page 2: check ndrPage() in src/tms/client.ts');
console.log('3. pincode 560038:', JSON.stringify(await tms.call('/v1/pincodes/560038')), '-> parsed', JSON.stringify(await tms.pincode('560038')));
console.log('   pincode 999999 -> parsed', JSON.stringify(await tms.pincode('999999')));

const svc = app ? null : new Service(await openDB('', ':memory:'));
const post = async (p: string, b: unknown) => { const r = await fetch(app + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`); return (await r.json()) as any; };
const start = async (awb: string) => app ? post('/api/eval/conversations', { awb, tms_api_key: key }).then((r) => [r.conversation_id, r.messages[0].text]) : svc!.start('eval', await svc!.addTenant(key), (await tms.ndrByAwb(awb))!).then((r) => [r!.conv.id, r!.out[0]!.text]);
const say = async (id: string, text: string) => ((app ? (await post(`/api/eval/conversations/${id}/messages`, { text })).messages : await svc!.receive(id, text)) as any[]).map((m) => m.text).join(' | ');

const FLOWS: [string, string, string[]][] = [
  ['CUSTOMER_NOT_REACHABLE', 'hi', ['parso shaam ko bhej do', 'haan']],
  ['ADDRESS_ISSUE', 'en', ['Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 56003', 'Sorry, 560038', 'yes']],
  ['COD_NOT_READY', 'ta', ['ஆன்லைனில் செலுத்தலாமா?', 'ஆம்']],
  ['CUSTOMER_REFUSED', 'en', ['I never ordered this', 'yes']],
  ['CUSTOMER_NOT_REACHABLE', 'en', ['STOP']],
];
for (const [reason_code, language, turns] of FLOWS) {
  const made = await tms.call('/v1/sandbox/ndr', { method: 'POST', body: { reason_code, language, customer_name: 'Smoke Test' }, idemKey: randomUUID() });
  const awb = made.awb ?? made.ndr?.awb ?? made.data?.awb ?? made.shipment?.awb;
  if (!awb) { console.log('   ! no awb in', JSON.stringify(made)); continue; }
  const [id, hello] = await start(awb); console.log(`\n--- ${reason_code} (${awb})\nagent: ${hello.replace(/\n/g, ' / ')}`);
  for (const t of turns) console.log(`customer: ${t}\nagent: ${(await say(id!, t)).replace(/\n/g, ' / ')}`);
  console.log('TMS now holds:', JSON.stringify(await tms.shipment(awb)));
}
console.log('\nDone. Read each "TMS now holds" line: one write per confirmed outcome, no duplicates.', config.tmsBase);
process.exit(0);
