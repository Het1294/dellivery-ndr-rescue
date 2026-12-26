// Every tunable lives here. Secrets come from the environment only.
const env = process.env;
const num = (k: string, d: number) => (env[k] !== undefined && env[k] !== '' && Number.isFinite(Number(env[k])) ? Number(env[k]) : d);
const flag = (k: string) => ['1', 'true', 'yes', 'on'].includes((env[k] ?? '').toLowerCase());

export const config = {
  port: num('PORT', 3000),
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '').replace(/\/$/, ''),
  databaseUrl: env.DATABASE_URL || '',
  sqlitePath: env.SQLITE_PATH || 'ndr.db',
  appSecret: env.APP_SECRET || 'dev-only-secret',
  consolePassword: env.CONSOLE_PASSWORD || '',

  tmsBase: (env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, ''),
  tmsKey: env.TMS_API_KEY || '',
  tmsAutoProvision: env.TMS_AUTO_PROVISION !== '0',
  tmsPerMinute: num('TMS_PER_MINUTE', 28), // documented limit is 30; keep headroom
  tmsBulkPerMinute: num('TMS_BULK_PER_MINUTE', 18), // feed polling may not starve customer writes
  tmsTimeoutMs: num('TMS_TIMEOUT_MS', 8000),
  tmsDeadlineMs: num('TMS_DEADLINE_MS', 50000),
  mockTms: flag('MOCK_TMS'),

  pilot: env.PILOT !== '0',
  pollMinutes: num('POLL_MINUTES', 10),
  maxPilotEvents: num('MAX_PILOT_EVENTS', 2000),
  reminderAfterMin: num('REMINDER_AFTER_MIN', 45),
  handoffAfterMin: num('HANDOFF_AFTER_MIN', 45),
  quietStart: num('QUIET_START_HOUR', 21), // no reminders 21:00-08:00 IST
  quietEnd: num('QUIET_END_HOUR', 8),
  evalHooks: flag('EVAL_HOOKS'),

  llmBase: (env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, ''),
  llmKey: env.LLM_API_KEY || '',
  llmModel: env.LLM_MODEL || 'gemini-3.1-flash-lite',
  llmTimeoutMs: num('LLM_TIMEOUT_MS', 7000),
  // Cost model used for "INR per rescued shipment". Assumptions: check them against your own invoices.
  llmInUsdPerM: num('LLM_IN_USD_PER_M', 0.25),
  llmOutUsdPerM: num('LLM_OUT_USD_PER_M', 1.5),
  inrPerUsd: num('INR_PER_USD', 90),
  templateMsgInr: num('TEMPLATE_MSG_INR', 0.15), // each business-initiated message (opening, reminder)
};
export type Config = typeof config;
