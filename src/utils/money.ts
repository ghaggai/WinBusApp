/** Money helpers. All amounts are integer minor units (cents). */

export const MINOR = 100;

/**
 * Parse what a person typed ("1500", "1,500.50", " 99.9 ") into minor units.
 * Returns null if it isn't a valid non-negative amount.
 */
export function parseMoney(input: string | number | null | undefined): number | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) return null;
    return Math.round(input * MINOR);
  }
  const cleaned = input.replace(/[\s,]/g, '').replace(/^(ksh|kes|ksh\.)/i, '');
  if (cleaned === '') return null;
  if (!/^\d*\.?\d{0,2}$/.test(cleaned) || cleaned === '.') return null;
  const [whole, frac = ''] = cleaned.split('.');
  return Number(whole || '0') * MINOR + Number(frac.padEnd(2, '0'));
}

/** Format minor units for display: 150050 -> "1,500.50"; 150000 -> "1,500". */
export function formatAmount(minor: number): string {
  const negative = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const whole = Math.floor(abs / MINOR);
  const frac = abs % MINOR;
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = frac === 0 ? wholeStr : `${wholeStr}.${frac.toString().padStart(2, '0')}`;
  return negative ? `-${body}` : body;
}

/** Format with a currency label: formatMoney(150000) -> "KSh 1,500". */
export function formatMoney(minor: number, currency: string = 'KSh'): string {
  const body = formatAmount(minor);
  return body.startsWith('-') ? `-${currency} ${body.slice(1)}` : `${currency} ${body}`;
}

/** Convert minor units to a plain string suitable for a text input: 150050 -> "1500.50". */
export function toInputString(minor: number): string {
  if (!minor) return '';
  const whole = Math.floor(minor / MINOR);
  const frac = minor % MINOR;
  return frac === 0 ? String(whole) : `${whole}.${frac.toString().padStart(2, '0')}`;
}

/** Multiply an amount by a whole quantity (no float math involved). */
export function lineTotal(unitPrice: number, qty: number): number {
  return unitPrice * qty;
}

/** Percentage of an amount, rounded to the nearest minor unit. */
export function percentOf(amount: number, percent: number): number {
  return Math.round((amount * percent) / 100);
}
