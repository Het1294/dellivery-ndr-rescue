// Legal rule from the kick-off: no customer phone numbers or addresses in third-party AI prompts or in our logs.
import { normDigits, looksLikeAddress } from './agent/address.ts';

export interface Known { name?: string; phone?: string; line1?: string; city?: string; pincode?: string }
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function maskPII(input: string, known: Known = {}): string {
  let s = normDigits(input);
  if (known.line1) s = s.replace(new RegExp(esc(known.line1), 'gi'), '[ADDRESS]');
  s = s.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[EMAIL]');
  s = s.replace(/[\w.-]{2,}@[a-z]{2,}/gi, '[UPI_ID]');
  if (known.name) for (const part of [known.name, ...known.name.split(/\s+/)]) if (part.length > 2) s = s.replace(new RegExp(`(?<!\\p{L})${esc(part)}(?!\\p{L})`, 'giu'), '[NAME]');
  s = s.replace(/(?:\+?91[\s-]?)?(?<!\d)[6-9]\d(?:[\s-]?\d){8}(?!\d)/g, '[PHONE]');
  s = s.replace(/(?<!\d)\d{3}\s?\d{3}(?!\d)/g, '[PINCODE]');
  s = s.replace(/(?<!\d)\d{7,}(?!\d)/g, '[NUMBER]');
  s = s.replace(/https?:\/\/\S+/g, '[URL]');
  return s;
}
/**
 * Text that may go to a third-party LLM, or null when it must stay local.
 * Free-text addresses cannot be masked reliably, so anything address-like fails closed and is parsed by local code only.
 */
export function safeForLLM(text: string, known: Known): string | null {
  if (looksLikeAddress(text)) return null;
  const m = maskPII(text, known);
  return /\d{4,}/.test(m) ? null : m;
}

/** Structured logger. Never pass message bodies; everything is masked again as a second line of defence. */
export function log(event: string, data: Record<string, unknown> = {}) {
  if (process.env.LOG_SILENT) return;
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...JSON.parse(maskPII(JSON.stringify(data))) }));
}
