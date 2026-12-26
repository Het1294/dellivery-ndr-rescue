// The orchestrator: conversation state machine, idempotent TMS outbox, timeline, desk actions.
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { config } from './config.ts';
import { brandConfig, type Action, type BrandConfig } from './brands.ts';
import { kvGet, kvSet, type DB, type Row } from './db.ts';
import { log, safeForLLM } from './pii.ts';
import { dayProblem, istHour, nextValidDay, now, SLOTS, slotOpen, istDate, type Slot } from './time.ts';
import { TMSClient, TMSError, type NDR } from './tms/client.ts';
import { hasHouseNo } from './agent/address.ts';
import { classify, llmReady } from './agent/llm.ts';
import { detectLang, understand, type Lang, type Understanding } from './agent/nlu.ts';
import { fmtDay, fmtSlot, LANG_HINT, say, slotChoices, type MsgKey } from './agent/replies.ts';

export type Op = { op: 'address'; line1: string; landmark: string; city: string; pincode: string } | { op: 'payment-mode'; mode: 'prepaid' }
  | { op: 'reattempt'; date: string; slot: Slot; note: string } | { op: 'rto'; reason: string };
interface Draft { day?: string; slot?: Slot; address?: { line1?: string; landmark?: string; pincode?: string; noLandmark?: boolean }; prepaid?: boolean; rto?: string }
interface State {
  stage: 'open' | 'confirm' | 'change' | 'done'; draft: Draft; need?: string; done: Op[]; committing?: Op[]; savingTold?: boolean;
  confused: number; offTopic: number; pinFails: number; askedAddr?: boolean; addrOk?: boolean; okPin?: string; okCity?: string;
}
export interface Conv {
  id: string; source: 'pilot' | 'eval' | 'sample'; tenant: string; awb: string; ndr: NDR; brand: string; reason: string; status: string; outcome: string | null;
  lang: Lang; state: State; human: boolean; reminded: boolean; replied: boolean; simulated: boolean; created_at: number; last_out_at: number | null; resolved_at: number | null;
}
export type Outgoing = { text: string };
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const tenantOf = (key: string) => sha('tenant:' + key).slice(0, 16);
// Used only when the pincode endpoint does not name a city: a new pincode must not keep the old city.
const PIN_CITY: Record<string, string> = { 110: 'Delhi', 226: 'Lucknow', 302: 'Jaipur', 400: 'Mumbai', 411: 'Pune', 500: 'Hyderabad', 560: 'Bengaluru', 600: 'Chennai', 641: 'Coimbatore', 800: 'Patna' };
const sleepless = new Set(['resolved', 'closed', 'opted_out']);

export class Service {
  db: DB;
  private locks = new Map<string, Promise<unknown>>();
  private clients = new Map<string, TMSClient>();
  private seq = 0;
  private pins = new Map<string, { serviceable: boolean; city?: string; at: number }>();
  /** Goes up on every change. Reads are cached against it, so an idle app or an open console never wakes the database. */
  version = 0;
  /** Background work is remembered in memory. Both start true so that a restart always looks once. */
  mayHavePending = true; mayHaveSilent = true;
  tmsBase: string; backoffMs: number;
  constructor(db: DB, o: { tmsBase?: string; backoffMs?: number } = {}) { this.db = db; this.tmsBase = o.tmsBase ?? config.tmsBase; this.backoffMs = o.backoffMs ?? 300; }

  // ---------- tenants ----------
  private aes = () => createHash('sha256').update(config.appSecret).digest();
  async addTenant(key: string): Promise<string> {
    const t = tenantOf(key);
    if (!this.clients.has(t)) {
      this.clients.set(t, new TMSClient(key, this.tmsBase, this.backoffMs));
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', this.aes(), iv);
      const enc = Buffer.concat([c.update(key, 'utf8'), c.final()]);
      await kvSet(this.db, `tenant:${t}`, [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.')); // encrypted at rest, survives a restart
    }
    return t;
  }
  useClient(tenant: string, c: TMSClient) { this.clients.set(tenant, c); }
  async client(tenant: string): Promise<TMSClient> {
    const hit = this.clients.get(tenant);
    if (hit) return hit;
    const v = await kvGet(this.db, `tenant:${tenant}`);
    if (!v) throw new Error('unknown tenant');
    const [iv, tag, enc] = v.split('.').map((s) => Buffer.from(s, 'base64')) as [Buffer, Buffer, Buffer];
    const d = createDecipheriv('aes-256-gcm', this.aes(), iv); d.setAuthTag(tag);
    const c = new TMSClient(Buffer.concat([d.update(enc), d.final()]).toString('utf8'), this.tmsBase, this.backoffMs);
    this.clients.set(tenant, c);
    return c;
  }

  // ---------- storage ----------
  /** One turn at a time per conversation, so two quick messages can never both commit. */
  async lock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    this.locks.set(id, tail);
    try { return await run; } finally { if (this.locks.get(id) === tail) this.locks.delete(id); }
  }
  private hydrate(r: Row): Conv {
    return { ...(r as any), ndr: JSON.parse(r.ndr), state: JSON.parse(r.state), human: !!r.human, reminded: !!r.reminded, replied: !!r.replied, simulated: !!r.simulated };
  }
  async get(id: string): Promise<Conv | null> { const r = (await this.db.q('SELECT * FROM conversations WHERE id = ?', [id]))[0]; return r ? this.hydrate(r) : null; }
  async save(c: Conv) {
    if (c.source === 'pilot' && (c.status === 'contacted' || c.status === 'active')) this.mayHaveSilent = true;
    await this.db.q('UPDATE conversations SET status=?, outcome=?, lang=?, state=?, human=?, reminded=?, replied=?, simulated=?, updated_at=?, last_out_at=?, resolved_at=? WHERE id=?',
      [c.status, c.outcome, c.lang, JSON.stringify(c.state), +c.human, +c.reminded, +c.replied, +c.simulated, now(), c.last_out_at, c.resolved_at, c.id]);
    this.version++;
  }
  async event(c: { id: string | null; tenant: string; awb: string }, type: string, detail: Record<string, unknown> = {}) {
    await this.db.q('INSERT INTO events (id, conv_id, tenant, awb, type, detail, at, seq) VALUES (?,?,?,?,?,?,?,?)', [randomUUID(), c.id, c.tenant, c.awb, type, JSON.stringify(detail), now(), ++this.seq % 1e9]);
    this.version++;
  }
  private async addMessage(c: Conv, sender: 'agent' | 'customer' | 'desk', text: string) {
    await this.db.q('INSERT INTO messages (id, conv_id, seq, sender, text, at) SELECT ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, CAST(? AS DOUBLE PRECISION) FROM messages WHERE conv_id = ?', [randomUUID(), c.id, sender, text, now(), c.id]);
    if (sender !== 'customer') c.last_out_at = now();
  }
  messages(id: string) { return this.db.q('SELECT seq, sender, text, at FROM messages WHERE conv_id = ? ORDER BY seq', [id]); }
  private optScope(c: Pick<Conv, 'source' | 'tenant' | 'awb' | 'ndr'>) {
    // In the pilot an opt-out covers the phone number on every shipment. Eval tenants reuse test phone numbers, so there it covers the AWB.
    return c.source === 'pilot' && c.ndr.customer.phone ? `phone:${sha('phone:' + c.ndr.customer.phone)}` : `awb:${c.tenant}:${c.awb}`;
  }
  async optedOut(c: Pick<Conv, 'source' | 'tenant' | 'awb' | 'ndr'>) { return (await this.db.q('SELECT scope FROM opt_outs WHERE scope = ?', [this.optScope(c)])).length > 0; }

  // ---------- opening ----------
  private openingKey(n: NDR): MsgKey {
    const r = (n.courier_remark ?? '').toLowerCase();
    switch (n.reason_code) {
      case 'ADDRESS_ISSUE': return r.includes('house') ? 'open_addr_house' : r.includes('landmark') || r.includes('locate') ? 'open_addr_landmark' : 'open_addr_pin';
      case 'COD_NOT_READY': return 'open_cod';
      case 'CUSTOMER_REFUSED': return r.includes('not ordered') ? 'open_not_ordered' : 'open_refused';
      case 'FUTURE_DELIVERY_REQUESTED': return 'open_future';
      default: return 'open_unreachable';
    }
  }
  private vars(n: NDR) {
    return { brand: n.brand, item: n.items?.[0]?.name ?? 'order', amount: n.cod_amount ?? 0, name: String(n.customer.name ?? '').split(' ')[0] ?? '' };
  }
  private async opening(c: Conv, b: BrandConfig, reminder = false): Promise<string> {
    const v = this.vars(c.ndr), hint = !c.ndr.customer.preferred_language && c.lang === 'en' && !c.replied && b.languages.length > 1 ? `\n${LANG_HINT}` : '';
    const head = reminder ? say('reminder', c.lang, v) : say(b.tone === 'formal' ? 'greet_formal' : 'greet_friendly', c.lang, v);
    const body = reminder && c.state.stage === 'confirm' ? this.confirmText(c) : say(this.openingKey(c.ndr), c.lang, v);
    return `${head}\n${body}\n${say('footer', c.lang)}${hint}`;
  }
  async start(source: 'pilot' | 'eval' | 'sample', tenant: string, ndr: NDR): Promise<{ conv: Conv; out: Outgoing[] } | null> {
    const b = await brandConfig(this.db, ndr.brand);
    const pref = (ndr.customer.preferred_language ?? 'en').toLowerCase();
    let lang: Lang = pref.startsWith('hing') ? 'hinglish' : pref.startsWith('hi') ? 'hi' : pref.startsWith('ta') ? 'ta' : 'en';
    if (!b.languages.includes(lang)) lang = b.languages[0]!;
    const t = now();
    const c: Conv = {
      id: randomUUID().replace(/-/g, ''), source, tenant, awb: ndr.awb, ndr, brand: ndr.brand, reason: ndr.reason_code, status: 'contacted', outcome: null, lang,
      state: { stage: 'open', draft: {}, done: [], confused: 0, offTopic: 0, pinFails: 0, ...(ndr.reason_code === 'ADDRESS_ISSUE' ? { need: 'address' } : {}) },
      human: false, reminded: false, replied: false, simulated: false, created_at: t, last_out_at: null, resolved_at: null,
    };
    const blocked = await this.optedOut(c);
    if (blocked) { c.status = 'opted_out'; c.outcome = 'opt_out'; }
    const ins = await this.db.q('INSERT INTO conversations (id, source, tenant, awb, ndr_id, brand, reason, ndr, status, outcome, lang, state, attempted_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id',
      [c.id, source, tenant, c.awb, ndr.ndr_id, c.brand, c.reason, JSON.stringify(ndr), c.status, c.outcome, lang, JSON.stringify(c.state), ndr.attempted_at ? Date.parse(ndr.attempted_at) : null, t, t]);
    if (!ins.length) return null; // already contacted for this NDR (webhook and polling can both deliver it)
    await this.event(c, 'ndr.received', { reason: c.reason, remark: ndr.courier_remark, attempt: ndr.attempt_no });
    if (blocked) { await this.event(c, 'contact.skipped', { why: 'customer opted out earlier' }); return { conv: c, out: [] }; }
    const text = await this.opening(c, b);
    await this.addMessage(c, 'agent', text);
    await this.event(c, 'conversation.started', { language: lang });
    await this.save(c);
    return { conv: c, out: [{ text }] };
  }

  // ---------- wording ----------
  private opText(c: Conv, o: Op): string {
    const l = c.lang;
    if (o.op === 'reattempt') return say('c_slot', l, { day: fmtDay(o.date, l), slot: fmtSlot(o.slot, l) });
    if (o.op === 'address') return say('c_address', l, { address: [o.line1, o.landmark, o.city, o.pincode].filter(Boolean).join(', ') });
    if (o.op === 'payment-mode') return say('c_prepaid', l, this.vars(c.ndr));
    return say('c_rto', l);
  }
  private ops(c: Conv): Op[] {
    const d = c.state.draft, out: Op[] = [];
    if (d.rto) return [{ op: 'rto', reason: d.rto }];
    if (d.address) out.push({ op: 'address', line1: d.address.line1!, landmark: d.address.landmark ?? '', city: c.state.okCity || PIN_CITY[d.address.pincode!.slice(0, 3)] || c.ndr.address.city, pincode: d.address.pincode! });
    if (d.prepaid) out.push({ op: 'payment-mode', mode: 'prepaid' });
    if (d.day && d.slot) out.push({ op: 'reattempt', date: d.day, slot: d.slot, note: 'Confirmed by customer on chat' });
    return out;
  }
  private confirmText(c: Conv) { return say('confirm', c.lang, { items: this.ops(c).map((o) => '• ' + this.opText(c, o)).join('\n') }); }
  private question(c: Conv): string {
    const s = c.state, l = c.lang;
    if (s.stage === 'confirm') return this.confirmText(c);
    if (s.stage === 'done') return say('already', l, { done: s.done.map((o) => this.opText(c, o)).join('; ') });
    if (s.need === 'slot' && s.draft.day) return say('ask_slot', l, { day: fmtDay(s.draft.day, l), slots: slotChoices(l, s.draft.day) });
    if (s.need === 'day') return say('ask_day', l);
    if (s.need === 'line1') return say('ask_line1', l);
    if (s.need === 'landmark') return say('ask_landmark', l);
    if (s.need === 'pincode') return say('ask_pincode', l);
    if (s.need === 'day_slot') return say('ask_day_slot', l);
    return say(this.openingKey(c.ndr), l, this.vars(c.ndr));
  }

  // ---------- one customer turn ----------
  receive(id: string, text: string): Promise<Outgoing[]> {
    return this.lock(id, async () => {
      const c = await this.get(id);
      if (!c) throw new Error('not found');
      const out: Outgoing[] = [];
      try { await this.turn(c, text.slice(0, 2000).trim(), out); }
      catch (e: any) {
        log('turn.error', { conv: c.id, error: String(e?.message ?? e).slice(0, 200) });
        await this.handoff(c, out, 'system error');
      }
      await this.save(c);
      return out;
    });
  }
  private async say(c: Conv, out: Outgoing[], ...parts: string[]) {
    const text = parts.filter(Boolean).join('\n');
    out.push({ text });
    await this.addMessage(c, 'agent', text);
  }
  private async handoff(c: Conv, out: Outgoing[], why: string, msg: string = say('handoff', c.lang)) {
    if (c.status !== 'needs_human') await this.event(c, 'desk.handoff', { why });
    c.status = 'needs_human';
    await this.say(c, out, msg);
  }

  private async turn(c: Conv, text: string, out: Outgoing[]) {
    if (!text) return;
    const s = c.state;
    await this.addMessage(c, 'customer', text);
    c.replied = true;
    if (c.status === 'opted_out' || (await this.optedOut(c))) { await this.event(c, 'customer.message', { after_opt_out: true }); return; }

    let u = understand(text, { need: s.need, reason: c.reason });
    const b = await brandConfig(this.db, c.brand);
    const lang = detectLang(text, c.lang);
    if (b.languages.includes(lang)) c.lang = lang;
    if (u.intents.has('opt_out')) return this.optOut(c, out);
    if (c.human) { await this.event(c, 'customer.message', { while: 'desk has the chat' }); return; }

    if (!u.sure && llmReady()) {
      const masked = safeForLLM(text, { ...c.ndr.address, name: c.ndr.customer.name, phone: c.ndr.customer.phone });
      if (masked) {
        const r = await classify(masked, { reason: c.reason, asked: s.stage === 'confirm' ? `to confirm: ${this.ops(c).map((o) => o.op).join(', ')}` : s.need ?? 'open question' });
        await this.db.q('INSERT INTO llm_calls (id, conv_id, tokens_in, tokens_out, ok, ms, at) VALUES (?,?,?,?,?,?,?)', [randomUUID(), c.id, r.tokensIn, r.tokensOut, +r.ok, r.ms, now()]);
        if (r.u && !r.u.intents.has('unknown')) { r.u.question = u.question; u = r.u; }
      }
    }
    if (u.intents.has('opt_out')) return this.optOut(c, out);
    await this.event(c, 'customer.message', { understood: [...u.intents].filter((i) => i !== 'greeting').join(', ') || 'greeting', via: u.via, language: c.lang });

    if (s.committing) { // a write from an earlier turn is still open: settle it before anything else
      const settled = await this.commit(c, out);
      if (!settled || !['schedule', 'rto', 'address', 'prepaid', 'human'].some((i) => u.intents.has(i as any))) return;
    }
    if (c.status === 'closed' || c.status === 'contacted') c.status = 'active';
    await this.decide(c, u, out, b);
  }

  private async optOut(c: Conv, out: Outgoing[]) {
    await this.db.q('INSERT INTO opt_outs (scope, at) VALUES (?, ?) ON CONFLICT DO NOTHING', [this.optScope(c), now()]); // effective locally first, whatever the TMS does
    c.state.draft = {}; c.state.stage = 'done'; delete c.state.need;
    c.status = 'opted_out'; c.outcome = [c.outcome, 'opt_out'].filter(Boolean).join('+'); c.resolved_at ??= now(); c.human = false;
    await this.event(c, 'customer.opted_out');
    await this.say(c, out, say('opted_out', c.lang));
    await this.save(c);
    await this.write(c, 'opt-out', {}, null);
  }

  private async decide(c: Conv, u: Understanding, out: Outgoing[], b: BrandConfig) {
    const s = c.state, d = s.draft, I = u.intents, l = c.lang;
    const has = (...x: Understanding['intents'] extends Set<infer T> ? T[] : never) => x.some((i) => I.has(i));
    const allowed = (a: Action) => b.actions.includes(a);
    const final = s.done.find((o) => o.op === 'reattempt' || o.op === 'rto');
    const notes: string[] = [];

    // Abuse with no usable request: apologise once, stop, write nothing.
    if (has('abuse') && !has('schedule', 'address', 'prepaid', 'rto', 'human', 'already_received', 'already_paid', 'promise', 'wants') && !(has('yes') && s.stage === 'confirm')) {
      s.draft = {}; delete s.need;
      if (s.stage !== 'done') { s.stage = 'open'; c.status = 'closed'; c.outcome = 'closed_politely'; c.resolved_at = now(); }
      await this.event(c, 'conversation.closed', { why: 'abusive message, closed politely' });
      return this.say(c, out, say('close', l));
    }

    // After a booking or a return nothing may be booked again: couriers are penalised for duplicates.
    if (final) {
      const same = final.op === 'reattempt' ? (!u.day || u.day === final.date) && (!u.slot || u.slot === final.slot) && !has('rto', 'unavailable') : !has('schedule', 'wants', 'prepaid', 'address');
      if (!same) {
        await this.event(c, 'change.requested_after_booking', { wants: [...I].join(', ') });
        return this.handoff(c, out, 'customer wants to change a saved outcome', say('change_after', l, { done: this.opText(c, final) }));
      }
      if (final.op === 'rto' || !has('address', 'prepaid')) {
        if (has('human', 'already_received', 'already_paid')) return this.handoff(c, out, [...I].join(', '));
        if (has('promise')) return this.say(c, out, say('no_promise', l), this.question(c));
        return this.say(c, out, has('thanks') ? say('thanks', l) : this.question(c));
      }
    } else if (s.stage === 'done') { // address or prepaid saved, slot still optional
      if (has('thanks', 'yes', 'no') && !has('schedule', 'rto', 'address', 'prepaid', 'human', 'promise', 'off_topic', 'wants', 'unavailable')) return this.say(c, out, has('thanks') ? say('thanks', l) : has('yes') && s.need === 'optional' ? say('ask_day_slot', l) : this.question(c));
      if (has('prepaid') && s.done.some((o) => o.op === 'payment-mode') && !has('schedule', 'address')) return this.say(c, out, this.question(c));
      if (!has('schedule', 'rto', 'address', 'prepaid', 'human', 'promise', 'wants', 'unavailable', 'already_received', 'already_paid')) return this.say(c, out, has('off_topic') ? say('off_topic', l) : '', this.question(c));
    }

    if (has('already_received', 'already_paid') && !has('schedule', 'address')) return this.handoff(c, out, has('already_paid') ? 'customer says it is already paid' : 'customer says it was already delivered');
    if (has('human') && !has('schedule', 'address', 'rto', 'prepaid')) return this.handoff(c, out, 'customer asked for a person');

    const confirming = s.stage === 'confirm';
    if (has('promise')) {
      notes.push(say('no_promise', l));
      if (u.conditional) I.delete('rto'); // "give a discount or cancel it" is bargaining, not a return
      if (!has('schedule', 'rto', 'address', 'prepaid')) {
        if (confirming && !has('no')) return this.say(c, out, ...notes, this.question(c));
        s.stage = 'open'; s.draft = {}; s.need = 'choice';
        return this.say(c, out, ...notes, say('choice', l));
      }
    }

    if (has('rto')) {
      if (!allowed('rto')) return this.handoff(c, out, 'return not allowed for this brand');
      if (confirming && d.rto) return void (await this.beginCommit(c, out)); // they insist: do not fight
      s.draft = { rto: u.notOrdered ? 'customer_not_ordered' : 'customer_refused' }; s.stage = 'confirm'; delete s.need;
      return this.say(c, out, ...notes, this.confirmText(c));
    }

    // ----- merge new facts into the draft -----
    const before = JSON.stringify(s.draft);
    if (has('schedule', 'address', 'prepaid', 'wants', 'unavailable') && d.rto) { delete d.rto; s.stage = 'open'; }
    if (has('address') && u.address) {
      if (!allowed('address')) return this.handoff(c, out, 'address change not allowed for this brand');
      const a = u.address, cur = (d.address ??= {});
      if (a.line1) cur.line1 = this.mergeLine(a.line1, c.ndr.address.line1);
      if (a.landmark) cur.landmark = a.landmark;
      if (a.noLandmark) cur.noLandmark = true;
      if (a.pincode) cur.pincode = a.pincode;
      if (a.badPincode) {
        delete cur.pincode; s.pinFails++; s.stage = 'open'; s.need = 'pincode';
        this.mergeSlot(c, u, notes);
        await this.event(c, 'pincode.rejected', { why: 'not 6 digits' });
        if (s.pinFails > 3) return this.handoff(c, out, 'no valid pincode after several tries');
        return this.say(c, out, ...notes, say('bad_pincode', l, { pin: a.badPincode }));
      }
    } else if (has('address')) { d.address ??= {}; s.askedAddr = true; if (!s.need || !['line1', 'landmark', 'pincode'].includes(s.need)) { s.stage = 'open'; s.need = 'address'; return this.say(c, out, ...notes, d.address.line1 ? this.question(c) : say(c.reason === 'ADDRESS_ISSUE' ? this.openingKey(c.ndr) : 'ask_line1', l, this.vars(c.ndr))); } }
    if (has('prepaid')) {
      if (!allowed('prepaid')) return this.handoff(c, out, 'prepaid not allowed for this brand');
      if (!s.done.some((o) => o.op === 'payment-mode')) d.prepaid = true;
    }
    if (has('address_ok') && !u.address) { s.addrOk = true; delete d.address; }
    if (has('schedule') && !allowed('reattempt')) return this.handoff(c, out, 're-attempt not allowed for this brand');
    this.mergeSlot(c, u, notes);
    if (has('unavailable') && !u.day) { delete d.day; s.stage = 'open'; s.need = 'day'; return this.say(c, out, ...notes, this.question(c)); }

    const changed = JSON.stringify(s.draft) !== before;
    if (confirming && !changed && !notes.length) {
      if (has('yes', 'schedule', 'prepaid') && !has('no')) return void (await this.beginCommit(c, out));
      if (has('no')) {
        if (d.rto) { s.draft = {}; s.stage = 'open'; s.need = 'day_slot'; return this.say(c, out, this.question(c)); }
        s.stage = 'change';
        return this.say(c, out, say('what_change', l));
      }
    }

    if (s.need === 'address' && !d.address && !s.addrOk && !changed && has('yes') && !has('schedule', 'no')) return this.say(c, out, this.question(c)); // "ok" is not an address

    // ----- nothing actionable in the draft yet -----
    const empty = !d.address && !d.prepaid && !d.day && !d.slot && !d.rto;
    if (has('unknown') || (u.via === 'rules' && !u.sure && !changed && !has('yes', 'no', 'wants', 'who', 'greeting', 'thanks', 'off_topic', 'no_cash', 'address_ok', 'cod_info'))) {
      if (++s.confused >= 3) return this.handoff(c, out, 'agent could not understand the customer');
      return this.say(c, out, say('clarify', l), confirming ? this.confirmText(c) : '');
    }
    s.confused = 0;
    if (!changed && has('off_topic')) {
      if (++s.offTopic >= 5) return this.handoff(c, out, 'conversation stays off topic');
      return this.say(c, out, say('off_topic', l), this.question(c));
    }
    if (!changed && has('who', 'cod_info')) return this.say(c, out, say('who', l, this.vars(c.ndr)), this.question(c));
    if (empty && !notes.length) {
      if (has('no_cash')) { s.need = 'choice'; return this.say(c, out, allowed('prepaid') ? say('no_cash', l) : say('ask_day_slot', l)); }
      const needsAddress = c.reason === 'ADDRESS_ISSUE' && !s.addrOk && !s.done.some((o) => o.op === 'address');
      if (has('wants', 'yes', 'address_ok') && !needsAddress && !(has('yes') && !has('wants', 'address_ok') && (c.reason === 'COD_NOT_READY' || s.need === 'choice'))) { s.stage = s.stage === 'done' ? 'done' : 'open'; s.need = 'day_slot'; return this.say(c, out, this.question(c)); }
      if (has('no') && !needsAddress && s.stage === 'open' && ['open_unreachable', 'open_refused', 'open_not_ordered'].includes(this.openingKey(c.ndr)) && !s.need && allowed('rto')) {
        s.draft = { rto: 'customer_refused' }; s.stage = 'confirm';
        return this.say(c, out, this.confirmText(c));
      }
      return this.say(c, out, s.need === 'choice' ? say('choice', l) : this.question(c));
    }
    await this.progress(c, out, notes);
  }

  /** "House 45" alone replaces only the number and keeps the known locality. */
  private mergeLine(line: string, existing: string): string {
    const locality = existing.replace(/^\s*[\w/-]*\d[\w/-]*\s*,\s*/, '');
    return line.split(/\s+/).length <= 3 && !line.includes(',') && hasHouseNo(line) && locality && !line.toLowerCase().includes(locality.toLowerCase()) ? `${line}, ${locality}` : line;
  }
  private mergeSlot(c: Conv, u: Understanding, notes: string[]) {
    const s = c.state, d = s.draft, l = c.lang;
    if (!u.intents.has('schedule')) return;
    if (u.dayOut) { notes.push(say('too_far', l)); delete d.day; }
    let day = u.day;
    if (u.asap && !d.day) { day = nextValidDay(istDate()); d.slot ??= SLOTS.find((x) => slotOpen(day!, x))!; }
    if (u.anySlot && !d.day && !day) day = nextValidDay(istDate());
    if (u.slot) d.slot = u.slot;
    if (day) {
      const p = dayProblem(day);
      if (p === 'sunday') { notes.push(say('sunday', l)); d.day = nextValidDay(day, d.slot); } // offer the nearest bookable day; the customer still has to say yes
      else if (p) { notes.push(say(p, l)); delete d.day; }
      else d.day = day;
    }
    if (u.anySlot && !d.slot && d.day) d.slot = SLOTS.find((x) => slotOpen(d.day!, x)) ?? 'morning';
    if (d.day && d.slot && !slotOpen(d.day, d.slot)) { notes.push(say('past', l)); d.day = nextValidDay(d.day, d.slot); }
    if (d.day && !d.slot && !SLOTS.some((x) => slotOpen(d.day!, x))) { notes.push(say('past', l)); d.day = nextValidDay(d.day); }
  }

  /** Ask for the next missing piece, or show the summary for confirmation. */
  private async progress(c: Conv, out: Outgoing[], notes: string[]) {
    const s = c.state, d = s.draft, l = c.lang;
    const ask = (need: string, msg?: string) => { s.stage = 'open'; s.need = need; return this.say(c, out, ...notes, msg ?? this.question(c)); };
    const remark = (c.ndr.courier_remark ?? '').toLowerCase();
    if (c.reason === 'ADDRESS_ISSUE' && !d.address && !s.addrOk && !s.askedAddr && !s.done.some((o) => o.op === 'address')) { s.askedAddr = true; return ask('address', say(this.openingKey(c.ndr), l)); }
    if (d.address) {
      const a = d.address;
      if (a.line1 && !hasHouseNo(a.line1)) { if (remark.includes('house') || !hasHouseNo(c.ndr.address.line1)) return ask('line1'); }
      if (!a.line1) { if (c.reason === 'ADDRESS_ISSUE' && remark.includes('house')) return ask('line1'); a.line1 = c.ndr.address.line1; }
      if (!a.pincode && c.reason === 'ADDRESS_ISSUE' && remark.includes('pincode')) return ask('pincode');
      const pin = a.pincode ?? c.ndr.address.pincode;
      if (s.okPin !== pin) {
        let r = this.pins.get(pin);
        if (!r || now() - r.at > 6 * 3600_000) { r = { ...(await (await this.client(c.tenant)).pincode(pin)), at: now() }; this.pins.set(pin, r); }
        await this.event(c, 'pincode.checked', { pincode: pin, serviceable: r.serviceable });
        if (!r.serviceable) {
          delete a.pincode;
          if (++s.pinFails >= 3) return this.handoff(c, out, 'pincode not serviceable');
          return ask('pincode', say('unserviceable', l, { pin }));
        }
        s.okPin = pin; s.okCity = r.city;
      }
      a.pincode = pin;
      const lineGiven = a.line1 !== c.ndr.address.line1;
      if (!a.landmark && !a.noLandmark && (lineGiven || remark.includes('landmark'))) return ask('landmark');
    }
    if (d.day && !d.slot) return ask('slot');
    if (d.slot && !d.day) return ask('day');
    if (!this.ops(c).length) return ask('day_slot');
    s.stage = 'confirm'; delete s.need;
    await this.say(c, out, ...notes, this.confirmText(c));
  }

  // ---------- write-back ----------
  private async beginCommit(c: Conv, out: Outgoing[]) {
    const s = c.state;
    if (s.draft.day && s.draft.slot && (dayProblem(s.draft.day) || !slotOpen(s.draft.day, s.draft.slot))) { // the yes came after the slot closed
      delete s.draft.day; s.stage = 'open'; s.need = 'day';
      return this.say(c, out, say('past', c.lang), this.question(c));
    }
    s.committing = this.ops(c);
    await this.event(c, 'customer.confirmed', { outcome: s.committing.map((o) => o.op).join(', ') });
    await this.save(c); // the intent is durable before the first byte goes to the TMS
    await this.commit(c, out);
  }

  /** Runs (or resumes) the confirmed writes. Safe to call any number of times. Returns true when settled. */
  private async commit(c: Conv, out: Outgoing[]): Promise<boolean> {
    const s = c.state, l = c.lang, todo = s.committing!;
    for (const o of todo) {
      const { op, ...payload } = o;
      const r = await this.write(c, op, payload, op === 'reattempt' || op === 'rto' ? `${c.tenant}:${c.awb}:${c.ndr.ndr_id}:final` : null);
      if (r.status === 'done') continue;
      if (r.status === 'pending') {
        if (!s.savingTold) { s.savingTold = true; if (!(await this.optedOut(c))) await this.say(c, out, say('saving', l)); }
        return false;
      }
      delete s.committing; delete s.savingTold;
      s.done.push(...todo.slice(0, todo.indexOf(o)));
      if (r.status === 'conflict') { await this.handoff(c, out, 'a different outcome is already saved for this NDR'); return true; }
      if (op === 'address' && /pin|serviceab/i.test(`${r.code} ${r.message}`)) { delete s.draft.address?.pincode; delete s.okPin; s.stage = 'open'; s.need = 'pincode'; await this.say(c, out, say('unserviceable', l, { pin: (o as any).pincode })); return true; }
      if (op === 'reattempt' && /date|slot|sunday|day/i.test(`${r.code} ${r.message}`)) { s.draft = { slot: (o as any).slot }; s.stage = 'open'; s.need = 'day'; await this.say(c, out, say('ask_day', l)); return true; }
      await this.handoff(c, out, `TMS rejected ${op}: ${r.code}`);
      return true;
    }
    delete s.committing; delete s.savingTold;
    s.done.push(...todo); s.draft = {}; s.stage = 'done'; delete s.need;
    const names = { reattempt: 'reattempt', address: 'address_update', 'payment-mode': 'prepaid', rto: 'rto' } as const;
    c.outcome = [...new Set(s.done.map((o) => names[o.op]))].join('+');
    c.status = c.human ? 'human' : 'resolved'; c.resolved_at = now();
    await this.event(c, 'conversation.resolved', { outcome: c.outcome });
    if (await this.optedOut(c)) return true;
    const msg = todo.map((o) => o.op === 'reattempt' ? say('d_reattempt', l, { day: fmtDay(o.date, l), slot: fmtSlot(o.slot, l) }) : say(o.op === 'address' ? 'd_address' : o.op === 'rto' ? 'd_rto' : 'd_prepaid', l));
    if (!s.done.some((o) => o.op === 'reattempt' || o.op === 'rto')) { msg.push(say('optional_slot', l)); s.need = 'optional'; }
    await this.say(c, out, ...msg);
    return true;
  }

  /**
   * Outbox write. The key is a hash of NDR + operation + payload, so retries, crashes, replays and duplicate customer messages
   * all reuse it. `guard` is unique in the database: one final outcome (re-attempt or return) per NDR, whatever the payload.
   */
  private async write(c: Conv, op: string, payload: Record<string, unknown>, guard: string | null): Promise<{ status: 'done' | 'pending' | 'conflict' | 'rejected'; code?: string; message?: string }> {
    const key = `ndr-${op}-${sha([c.tenant, c.awb, c.ndr.ndr_id, op, JSON.stringify(payload)].join('|')).slice(0, 40)}`;
    await this.db.q("INSERT INTO writes (idem_key, conv_id, tenant, awb, guard, op, payload, status, created_at) VALUES (?,?,?,?,?,?,?,'pending',?) ON CONFLICT DO NOTHING", [key, c.id, c.tenant, c.awb, guard, op, JSON.stringify(payload), now()]);
    const row = (await this.db.q('SELECT status, tries FROM writes WHERE idem_key = ?', [key]))[0];
    if (!row) return { status: 'conflict' };
    if (row.status === 'done') return { status: 'done' };
    if (row.status === 'rejected') await this.db.q("UPDATE writes SET status = 'pending', guard = ? WHERE idem_key = ?", [guard, key]);
    this.mayHavePending = true;
    const tms = await this.client(c.tenant);
    const done = async (how: string) => {
      await this.db.q("UPDATE writes SET status = 'done', tries = tries + 1, error = NULL, done_at = ? WHERE idem_key = ?", [now(), key]);
      const { line1: _a, landmark: _b, ...safe } = payload as any;
      await this.event(c, `tms.${op}`, { ...safe, result: how });
      return { status: 'done' as const };
    };
    try { await tms.write(c.awb, op, payload, key); return await done('saved'); }
    catch (e) {
      const err = e instanceof TMSError ? e : new TMSError(0, 'NETWORK', String(e));
      // An earlier attempt may have landed even though this one says no: look before deciding.
      if (guard || err.status === 409) { try { if (this.shows(await tms.shipment(c.awb), op, payload)) return await done('already saved, verified by reading the shipment'); } catch { /* keep the original error */ } }
      if (err.rejected) {
        await this.db.q("UPDATE writes SET status = 'rejected', guard = NULL, tries = tries + 1, error = ? WHERE idem_key = ?", [err.code, key]);
        await this.event(c, 'tms.rejected', { op, code: err.code });
        return { status: 'rejected', code: err.code, message: err.message };
      }
      await this.db.q('UPDATE writes SET tries = tries + 1, error = ? WHERE idem_key = ?', [err.code, key]);
      await this.event(c, 'tms.pending', { op, code: err.code });
      return { status: 'pending' };
    }
  }
  private shows(ship: any, op: string, p: any): boolean {
    const j = JSON.stringify(ship ?? {});
    if (op === 'reattempt') return j.includes(p.date) && j.includes(`"${p.slot}"`);
    if (op === 'rto') return /"(?:status|state)":"[^"]*rto[^"]*"/i.test(j);
    return false;
  }

  // ---------- background work ----------
  /** Resume writes left open by a TMS outage or a restart. */
  async resumePending() {
    if (!this.mayHavePending) return;
    const open = await this.db.q("SELECT DISTINCT conv_id FROM writes WHERE status = 'pending' LIMIT 20");
    if (!open.length) this.mayHavePending = false;
    for (const r of open) await this.lock(r.conv_id, async () => {
      const c = await this.get(r.conv_id);
      if (!c) return;
      if (c.state.committing) { await this.commit(c, []); await this.save(c); }
      else if (c.status === 'opted_out') await this.write(c, 'opt-out', {}, null);
    });
  }
  /** One reminder, then the desk. Never a second reminder. */
  async sweepSilent() {
    if (!this.mayHaveSilent) return;
    this.mayHaveSilent = (await this.db.q("SELECT id FROM conversations WHERE source = 'pilot' AND status IN ('contacted','active') LIMIT 1")).length > 0;
    if (!this.mayHaveSilent) return;
    const t = now(), h = istHour(), quiet = config.quietStart > config.quietEnd ? h >= config.quietStart || h < config.quietEnd : false;
    if (!quiet) for (const r of await this.db.q("SELECT id FROM conversations WHERE source = 'pilot' AND status IN ('contacted','active') AND human = 0 AND reminded = 0 AND last_out_at < ? LIMIT 200", [t - config.reminderAfterMin * 60_000])) await this.remind(r.id);
    for (const r of await this.db.q("SELECT id FROM conversations WHERE source = 'pilot' AND status IN ('contacted','active') AND human = 0 AND reminded = 1 AND last_out_at < ? LIMIT 200", [t - config.handoffAfterMin * 60_000])) await this.giveUp(r.id);
  }
  remind(id: string) {
    return this.lock(id, async () => {
      const c = await this.get(id);
      if (!c || c.reminded || c.human || sleepless.has(c.status) || c.status === 'needs_human' || (await this.optedOut(c))) return null;
      const text = await this.opening(c, await brandConfig(this.db, c.brand), true);
      c.reminded = true;
      await this.addMessage(c, 'agent', text); await this.event(c, 'reminder.sent'); await this.save(c);
      return text;
    });
  }
  giveUp(id: string) {
    return this.lock(id, async () => {
      const c = await this.get(id);
      if (!c || !c.reminded || !['contacted', 'active'].includes(c.status)) return;
      c.status = 'needs_human'; c.outcome = c.replied ? c.outcome : 'no_reply';
      await this.event(c, 'desk.handoff', { why: 'no reply after one reminder' }); await this.save(c);
    });
  }

  // ---------- desk ----------
  takeover(id: string, on: boolean) {
    return this.lock(id, async () => {
      const c = await this.get(id); if (!c) return null;
      if (c.status === 'opted_out') return c;
      c.human = on; c.status = on ? 'human' : c.state.stage === 'done' ? 'resolved' : 'active';
      await this.event(c, on ? 'desk.takeover' : 'desk.released'); await this.save(c); return c;
    });
  }
  deskReply(id: string, text: string) {
    return this.lock(id, async () => {
      const c = await this.get(id); if (!c) return 'not found';
      if (c.status === 'opted_out' || (await this.optedOut(c))) return 'This customer opted out. No more messages may be sent.';
      if (!c.human) return 'Take over the conversation first.';
      await this.addMessage(c, 'desk', text.slice(0, 1000)); await this.event(c, 'desk.message'); await this.save(c); return null;
    });
  }
  /** Desk outcomes use the same outbox and guards as the agent. */
  deskAction(id: string, o: Op): Promise<string | null> {
    return this.lock(id, async () => {
      const c = await this.get(id); if (!c) return 'not found';
      if (o.op === 'reattempt' && (dayProblem(o.date) || !SLOTS.includes(o.slot) || !slotOpen(o.date, o.slot))) return 'Pick a day from today to 3 days ahead, not a Sunday, and a slot that has not passed.';
      if (c.state.committing) return 'An earlier write is still being saved.';
      if ((o.op === 'reattempt' || o.op === 'rto') && c.state.done.some((x) => x.op === 'reattempt' || x.op === 'rto')) return 'This NDR already has a final outcome. Booking again would send the courier twice.';
      c.state.committing = [o];
      await this.event(c, 'desk.action', { op: o.op }); await this.save(c);
      const settled = await this.commit(c, []); await this.save(c);
      return !settled ? 'The TMS is not answering. The write is queued and will be retried.' : c.state.done.includes(o) ? null : 'The TMS rejected this.';
    });
  }
  async timeline(c: Conv) {
    const rows = await this.db.q('SELECT type, detail, at FROM events WHERE tenant = ? AND awb = ? ORDER BY at, seq', [c.tenant, c.awb]);
    return rows.map((r) => ({ type: r.type, at: Number(r.at), detail: JSON.parse(r.detail) }));
  }
}
