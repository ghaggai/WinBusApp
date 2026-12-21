/** Phone helpers, tuned for Kenyan numbers but tolerant of international ones. */

/** Digits only, e.g. "+254 712-345-678" -> "254712345678". */
export function digitsOnly(phone: string): string {
  return phone.replace(/\D/g, '');
}

/**
 * Convert to international digits for wa.me / SMS links.
 * "0712 345 678" -> "254712345678"; "+254712345678" -> "254712345678"; "712345678" -> "254712345678".
 * Returns null if it doesn't look like a phone number.
 */
export function toInternational(phone: string | null | undefined, defaultCountryCode = '254'): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  let d = digitsOnly(trimmed);
  if (d.length < 7) return null;
  if (trimmed.startsWith('+')) return d;
  if (d.startsWith('00')) return d.slice(2);
  if (d.startsWith('0')) return defaultCountryCode + d.slice(1);
  if (d.startsWith(defaultCountryCode) && d.length >= defaultCountryCode.length + 8) return d;
  if (d.length === 9) return defaultCountryCode + d; // 712345678
  return d;
}

/** Key used to detect duplicate customers regardless of formatting. */
export function phoneKey(phone: string | null | undefined): string | null {
  const intl = toInternational(phone);
  return intl ? intl : null;
}

export function whatsappLink(phone: string | null | undefined, message?: string): string | null {
  const n = toInternational(phone);
  if (!n) return null;
  return `https://wa.me/${n}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
}

export function smsLink(phone: string | null | undefined, message?: string): string | null {
  const n = toInternational(phone);
  if (!n) return null;
  return `sms:+${n}${message ? `?body=${encodeURIComponent(message)}` : ''}`;
}

export function telLink(phone: string | null | undefined): string | null {
  const n = toInternational(phone);
  return n ? `tel:+${n}` : null;
}
