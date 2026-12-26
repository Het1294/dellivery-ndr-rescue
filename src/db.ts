// One tiny SQL layer over Postgres (production) or SQLite (local, tests). Queries use "?" and portable SQL only.
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';

export type Row = Record<string, any>;
export interface DB { q(sql: string, args?: unknown[]): Promise<Row[]>; close(): Promise<void>; kind: string }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, tenant TEXT NOT NULL, awb TEXT NOT NULL, ndr_id TEXT NOT NULL,
  brand TEXT NOT NULL, reason TEXT NOT NULL, ndr TEXT NOT NULL, status TEXT NOT NULL, outcome TEXT, lang TEXT NOT NULL,
  state TEXT NOT NULL, human INTEGER NOT NULL DEFAULT 0, reminded INTEGER NOT NULL DEFAULT 0, replied INTEGER NOT NULL DEFAULT 0,
  simulated INTEGER NOT NULL DEFAULT 0, attempted_at DOUBLE PRECISION, created_at DOUBLE PRECISION NOT NULL,
  updated_at DOUBLE PRECISION NOT NULL, last_out_at DOUBLE PRECISION, resolved_at DOUBLE PRECISION);
CREATE INDEX IF NOT EXISTS conv_awb ON conversations(tenant, awb);
CREATE INDEX IF NOT EXISTS conv_status ON conversations(source, status, updated_at);
CREATE UNIQUE INDEX IF NOT EXISTS conv_pilot_ndr ON conversations(tenant, ndr_id) WHERE source = 'pilot';
CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, conv_id TEXT NOT NULL, seq INTEGER NOT NULL, sender TEXT NOT NULL, text TEXT NOT NULL, at DOUBLE PRECISION NOT NULL);
CREATE INDEX IF NOT EXISTS msg_conv ON messages(conv_id, seq);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, conv_id TEXT, tenant TEXT NOT NULL, awb TEXT NOT NULL, type TEXT NOT NULL, detail TEXT NOT NULL, at DOUBLE PRECISION NOT NULL, seq INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS ev_awb ON events(tenant, awb, at);
CREATE TABLE IF NOT EXISTS writes (idem_key TEXT PRIMARY KEY, conv_id TEXT NOT NULL, tenant TEXT NOT NULL, awb TEXT NOT NULL, guard TEXT UNIQUE, op TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, error TEXT, created_at DOUBLE PRECISION NOT NULL, done_at DOUBLE PRECISION);
CREATE INDEX IF NOT EXISTS wr_status ON writes(status);
CREATE TABLE IF NOT EXISTS opt_outs (scope TEXT PRIMARY KEY, at DOUBLE PRECISION NOT NULL);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS llm_calls (id TEXT PRIMARY KEY, conv_id TEXT NOT NULL, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL, ok INTEGER NOT NULL, ms INTEGER NOT NULL, at DOUBLE PRECISION NOT NULL)`;

export async function openDB(databaseUrl: string, sqlitePath: string): Promise<DB> {
  let db: DB;
  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
    pool.on('error', () => {}); // a serverless Postgres drops idle connections; the pool reconnects
    db = {
      kind: 'postgres',
      async q(sql, args = []) { let i = 0; return (await pool.query(sql.replace(/\?/g, () => `$${++i}`), args as any[])).rows; },
      close: () => pool.end(),
    };
  } else {
    const lite = new DatabaseSync(sqlitePath);
    lite.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    db = {
      kind: 'sqlite',
      async q(sql, args = []) { return lite.prepare(sql).all(...(args as any[])) as Row[]; },
      async close() { lite.close(); },
    };
  }
  for (const stmt of SCHEMA.split(';')) if (stmt.trim()) await db.q(stmt);
  return db;
}
export async function kvGet(db: DB, k: string) { return (await db.q('SELECT v FROM kv WHERE k = ?', [k]))[0]?.v as string | undefined; }
export async function kvSet(db: DB, k: string, v: string) { await db.q('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', [k, v]); }
