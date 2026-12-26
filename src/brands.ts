// G2: per-brand config. Defaults below; the console can override any field and the change is stored in the database.
import { kvGet, kvSet, type DB } from './db.ts';
import type { Lang } from './agent/nlu.ts';

export type Action = 'reattempt' | 'address' | 'prepaid' | 'rto';
export interface BrandConfig { tone: 'friendly' | 'formal'; actions: Action[]; languages: Lang[] }
const ALL: BrandConfig = { tone: 'friendly', actions: ['reattempt', 'address', 'prepaid', 'rto'], languages: ['en', 'hinglish', 'hi', 'ta'] };
const DEFAULTS: Record<string, Partial<BrandConfig>> = { Wakefit: { tone: 'formal' }, 'Lenskart Lite': { tone: 'formal' }, 'Bombay Shaving Co': { tone: 'formal' } };

export async function brandConfig(db: DB, brand: string): Promise<BrandConfig> {
  const saved = await kvGet(db, `brand:${brand}`);
  return { ...ALL, ...DEFAULTS[brand], ...(saved ? JSON.parse(saved) : {}) };
}
export async function saveBrand(db: DB, brand: string, input: any): Promise<BrandConfig> {
  const cur = await brandConfig(db, brand);
  const pick = <T,>(v: unknown, allowed: readonly T[], d: T[]) => (Array.isArray(v) ? allowed.filter((x) => v.includes(x)) : d);
  const next: BrandConfig = {
    tone: input?.tone === 'formal' || input?.tone === 'friendly' ? input.tone : cur.tone,
    actions: pick(input?.actions, ALL.actions, cur.actions),
    languages: pick(input?.languages, ALL.languages, cur.languages),
  };
  if (!next.languages.length) next.languages = ['en'];
  await kvSet(db, `brand:${brand}`, JSON.stringify(next));
  return next;
}
