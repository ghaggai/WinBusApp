/**
 * Time helpers. Timestamps are stored as device-local 'YYYY-MM-DDTHH:MM:SS'
 * strings: they sort correctly as text and substr(1,10) gives the local date.
 * `now()` can be overridden in tests for deterministic data.
 */

let clock: () => Date = () => new Date();

/** Test hook: freeze or fake the current time. Pass null to restore the real clock. */
export function setClock(fn: (() => Date) | null): void {
  clock = fn ?? (() => new Date());
}

const pad = (n: number) => n.toString().padStart(2, '0');

export function formatLocalDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatLocalDateTime(d: Date): string {
  return `${formatLocalDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** Current local timestamp, e.g. '2026-12-21T08:30:00'. */
export function nowStamp(): string {
  return formatLocalDateTime(clock());
}

/** Current local date, e.g. '2026-12-21'. */
export function todayDate(): string {
  return formatLocalDate(clock());
}

/** Date n days from a 'YYYY-MM-DD' date (negative for the past). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d + days);
  return formatLocalDate(dt);
}

/** First day of the month containing `date`. */
export function startOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/** Last day of the month containing `date`. */
export function endOfMonth(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return formatLocalDate(new Date(y, m, 0));
}

/** Monday of the week containing `date`. */
export function startOfWeek(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const dow = (dt.getDay() + 6) % 7; // Monday = 0
  return formatLocalDate(new Date(y, m - 1, d - dow));
}

/** Whole days between two 'YYYY-MM-DD' dates (b - a). */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const ms = Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad);
  return Math.round(ms / 86400000);
}

/** '2026-12-21T08:30:00' -> '21 Dec 2026, 08:30'. */
export function prettyDateTime(stamp: string): string {
  const [date, time = ''] = stamp.split('T');
  return `${prettyDate(date)}${time ? ', ' + time.slice(0, 5) : ''}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** '2026-12-21' -> '21 Dec 2026'. */
export function prettyDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return date;
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
