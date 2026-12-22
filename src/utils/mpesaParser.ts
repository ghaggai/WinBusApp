/**
 * Recognise money received on a Lipa Na M-PESA Till, and nothing else.
 *
 * It works from an allow-list: a message must have the shape of an incoming
 * Till collection. Anything else (money sent, withdrawals, airtime, paybills,
 * Fuliza, savings, personal money received) returns null.
 */
import { formatLocalDateTime, nowStamp } from './time';

/** sms = text from MPESA; app = M-Pesa Business notification; paste = typed or pasted by hand. */
export type ReceiptSource = 'sms' | 'app' | 'paste';

export interface TillReceipt {
  /** 10-character M-PESA transaction code. */
  transactionCode: string;
  /** Kenya shillings, e.g. 1500.5 */
  amount: number;
  /** Name and/or phone, or the JumbeID on a Jumbe alert. */
  customerIdentifier: string;
  senderName: string | null;
  senderPhone: string | null;
  /** Set on an M-PESA Jumbe alert, which shows no name or phone. */
  jumbeId: string | null;
  /** Local 'YYYY-MM-DDTHH:MM:SS'. From the message when it has one. */
  timestamp: string;
  /** The original text, kept for audit. */
  rawMessage: string;
}

export interface ParseOptions {
  source?: ReceiptSource;
  /** When the phone got the message; used when the text has no date. */
  receivedAt?: string;
}

const AMOUNT = String.raw`(?:ksh|kes)\.?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)`;
const WHEN = String.raw`on\s+(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\s+at\s+(\d{1,2}):(\d{2})\s*([ap])\.?m\.?`;
/** 0712345678, 254712345678, +254..., and masked forms such as 0712***678. */
const PHONE = String.raw`(?:\+?254|0)[17](?:[\d*]|\s(?=[\d*]{3})){6,11}[\d*]`;

/** "CODE Confirmed. [on D/M/YY at H:MM PM] Ksh500.00 received from ..." (Till and Jumbe). */
const TILL = new RegExp(
  String.raw`^([A-Z0-9]{10})\s+confirmed[.,!]?\s*(?:${WHEN}[.,]?\s*)?${AMOUNT}\s+(?:has\s+been\s+)?received\s+from\s+(.+)$`,
  'i',
);
/** "CODE Confirmed. You have received Ksh500.00 from ..." */
const YOU_RECEIVED = new RegExp(
  String.raw`^([A-Z0-9]{10})\s+confirmed[.,!]?\s*(?:${WHEN}[.,]?\s*)?you\s+have\s+received\s+${AMOUNT}\s+from\s+(.+)$`,
  'i',
);

/** Personal wallets say "M-PESA balance"; a Till talks about its account or business balance. */
const PERSONAL = /m-?pesa\s+(?:account\s+)?balance/i;
const REVERSED = /\brevers(?:ed|al)\b/i;
const NOT_A_CUSTOMER = /^(?:your\s+)?(?:m-?shwari|kcb\s*m-?pesa|fuliza)\b/i;
/** Extra guard for app notifications, whose wording is freer. */
const NOT_A_COLLECTION = /\b(?:sent to|paid to|withdraw|airtime|fuliza|m-?shwari|kcb m-?pesa|failed|declined|reversed|reversal|request)/i;

const tidy = (s: string) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();

function toStamp(d?: string, mo?: string, y?: string, h?: string, mi?: string, ap?: string): string | null {
  if (!d || !mo || !y || !h || !mi || !ap) return null;
  const year = y.length === 2 ? 2000 + Number(y) : Number(y);
  const hour = (Number(h) % 12) + (ap.toLowerCase() === 'p' ? 12 : 0);
  const date = new Date(year, Number(mo) - 1, Number(d), hour, Number(mi));
  // Reject impossible dates such as 31/2, which Date would roll forward.
  if (date.getMonth() !== Number(mo) - 1 || date.getDate() !== Number(d) || Number(h) > 12 || Number(mi) > 59) return null;
  return formatLocalDateTime(date);
}

/** Cut the sender off before the date, balance or closing sentence. */
function sender(rest: string): string {
  const end = rest.search(/\s+on\s+\d{1,2}\/|\s+at\s+\d{1,2}[:/]|\.\s|\.$|\s+new\s+[\w\s-]*balance|\s+for\s+account/i);
  const who = (end >= 0 ? rest.slice(0, end) : rest).trim();
  const phone = new RegExp(PHONE).exec(who)?.[0];
  if (!phone) return who.replace(/[\s,;:-]+$/, '');
  const name = who.replace(phone, ' ').replace(/[-,()]/g, ' ');
  return [tidy(name), phone.replace(/\s/g, '')].filter(Boolean).join(' ');
}

/** `who` is a name and/or phone (name first), or a JumbeID. */
function senderParts(who: string): Pick<TillReceipt, 'senderName' | 'senderPhone' | 'jumbeId'> {
  if (/^[A-Z]{1,3}_?\d{2}$/i.test(who)) return { senderName: null, senderPhone: null, jumbeId: who };
  const phone = new RegExp(`${PHONE}$`).exec(who)?.[0] ?? null;
  const name = (phone ? who.slice(0, -phone.length) : who).trim();
  return { senderName: name || null, senderPhone: phone, jumbeId: null };
}

function build(code: string, amountText: string, who: string, stamp: string | null, raw: string, opts: ParseOptions): TillReceipt | null {
  const amount = Number(amountText.replace(/,/g, ''));
  if (!(amount > 0)) return null;
  return {
    transactionCode: code.toUpperCase(),
    amount,
    customerIdentifier: who,
    ...senderParts(who),
    timestamp: stamp ?? opts.receivedAt ?? nowStamp(),
    rawMessage: raw,
  };
}

export function parseTillReceipt(message: string, options: ParseOptions = {}): TillReceipt | null {
  if (!message) return null;
  const text = tidy(message);
  if (PERSONAL.test(text) || REVERSED.test(text)) return null;

  const m = TILL.exec(text) ?? YOU_RECEIVED.exec(text);
  if (m) {
    const [, code, d, mo, y, h, mi, ap, amount, rest] = m;
    const who = sender(rest);
    if (NOT_A_CUSTOMER.test(who)) return null;
    // Some formats put the date after the sender instead of before the amount.
    const later = new RegExp(WHEN, 'i').exec(rest);
    const stamp = toStamp(d, mo, y, h, mi, ap) ?? (later ? toStamp(...(later.slice(1) as [string, string, string, string, string, string])) : null);
    return build(code, amount, who, stamp, message, options);
  }

  // M-Pesa Business app notifications (and their pasted text) may be worded differently.
  if (options.source === 'sms' || !/\breceived\b/i.test(text) || NOT_A_COLLECTION.test(text)) return null;
  const code = (text.match(/\b[A-Z0-9]{10}\b/g) ?? []).find((c) => /[A-Z]/.test(c) && /\d/.test(c));
  const amounts = text.replace(/balance(?:\s+is)?\s*:?\s*(?:ksh|kes)\.?\s*[\d,.]+/gi, '').match(new RegExp(AMOUNT, 'gi')) ?? [];
  if (!code || amounts.length === 0) return null;
  const amount = new RegExp(AMOUNT, 'i').exec(String(amounts[0]))![1];
  const from = /\bfrom\s+(.+?)(?=\.\s|\.$|[,;]|\s+(?:on|at|ref|txn|transaction|receipt|trans)\b|$)/i.exec(text);
  const later = new RegExp(WHEN, 'i').exec(text);
  const stamp = later ? toStamp(...(later.slice(1) as [string, string, string, string, string, string])) : null;
  return build(code, amount, from ? sender(from[1]) : '', stamp, message, options);
}
