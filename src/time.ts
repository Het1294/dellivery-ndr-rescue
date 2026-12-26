// All delivery dates are IST calendar dates. The clock is injectable so tests and evals are deterministic.
let clock: () => number = () => Date.now();
export const now = () => clock();
export const setClock = (fn: (() => number) | null) => { clock = fn ?? (() => Date.now()); };

const IST = 5.5 * 3600_000;
export const istDate = (ms = now()) => new Date(ms + IST).toISOString().slice(0, 10);
export const istHour = (ms = now()) => new Date(ms + IST).getUTCHours();
export const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400_000).toISOString().slice(0, 10);
export const weekday = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
export const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000);

export type Slot = 'morning' | 'afternoon' | 'evening';
export const SLOTS: Slot[] = ['morning', 'afternoon', 'evening'];
// A same-day slot is bookable only until it ends.
const SLOT_ENDS: Record<Slot, number> = { morning: 12, afternoon: 17, evening: 21 };
export const slotOpen = (date: string, slot: Slot) => date !== istDate() || istHour() < SLOT_ENDS[slot];

export type DayProblem = 'past' | 'sunday' | 'too_far' | null;
export function dayProblem(date: string): DayProblem {
  const diff = dayDiff(istDate(), date);
  if (diff < 0) return 'past';
  if (diff > 3) return 'too_far';
  if (weekday(date) === 0) return 'sunday';
  return null;
}
export function validDays(): string[] {
  const t = istDate();
  return [0, 1, 2, 3].map((n) => addDays(t, n)).filter((d) => !dayProblem(d) && SLOTS.some((s) => slotOpen(d, s)));
}
/** First bookable day on or after `from` (falls back to the last bookable day). */
export function nextValidDay(from: string, slot?: Slot): string {
  const days = validDays().filter((d) => !slot || slotOpen(d, slot));
  return days.find((d) => d >= from) ?? days[days.length - 1]!;
}
