/** Till payments detected on the phone, waiting to be attached to a sale. */
import { Db } from '../db/types';
import { formatLocalDateTime, nowStamp } from '../utils/time';
import { parseTillReceipt, ReceiptSource, TillReceipt } from '../utils/mpesaParser';
import { ValidationError } from './errors';

/** A payment this recent is filled into the sale automatically. */
export const AUTOFILL_MINUTES = 10;
/** Older ones stay in the pick list this long. */
export const LIST_HOURS = 48;

export interface MpesaReceipt {
  id: number;
  transactionCode: string;
  /** Minor units, like all money in the app. */
  amount: number;
  customer: string;
  occurredAt: string;
  receivedAt: string;
  source: ReceiptSource;
  rawMessage: string;
  status: 'unclaimed' | 'claimed' | 'dismissed';
  saleId: number | null;
}

export interface IncomingMessage {
  source: 'sms' | 'app';
  title: string;
  text: string;
  postedAt: number;
}

const map = (r: any): MpesaReceipt => ({
  id: r.id,
  transactionCode: r.transaction_code,
  amount: r.amount,
  customer: r.customer,
  occurredAt: r.occurred_at,
  receivedAt: r.received_at,
  source: r.source,
  rawMessage: r.raw_message,
  status: r.status,
  saleId: r.sale_id,
});

const isCode = (t: string) => /^[A-Z0-9]{10}$/.test(t);
const isJumbeId = (t: string) => /^[A-Z]{1,3}_?\d{2}$/i.test(t);

/** The sale (not cancelled) or order deposit already using this code, if any. */
async function paymentUsing(db: Db, code: string): Promise<{ saleId: number | null; receiptNo: string | null } | null> {
  return db.first(
    `SELECT p.sale_id AS saleId, s.receipt_no AS receiptNo FROM payments p LEFT JOIN sales s ON s.id = p.sale_id
      WHERE p.method = 'mpesa' AND p.amount > 0 AND UPPER(p.reference) = ? AND COALESCE(s.status, 'completed') <> 'voided'
      LIMIT 1`,
    [code],
  );
}

export async function getReceipt(db: Db, code: string): Promise<MpesaReceipt | null> {
  const r = await db.first<any>('SELECT * FROM unclaimed_mpesa_receipts WHERE transaction_code = ?', [code.trim()]);
  return r ? map(r) : null;
}

/** Store a parsed receipt once, however many notifications announce it. */
export async function saveReceipt(db: Db, r: TillReceipt, source: ReceiptSource, receivedAt: string): Promise<{ added: boolean; receipt: MpesaReceipt }> {
  return db.transaction(async () => {
    const existing = await getReceipt(db, r.transactionCode);
    if (existing) {
      // A later alert may name the customer where the first gave only a JumbeID.
      const better = r.customerIdentifier && !isJumbeId(r.customerIdentifier) && (!existing.customer || isJumbeId(existing.customer));
      if (better) await db.run('UPDATE unclaimed_mpesa_receipts SET customer = ? WHERE id = ?', [r.customerIdentifier, existing.id]);
      return { added: false, receipt: (await getReceipt(db, r.transactionCode))! };
    }
    // The sale may already have been typed in by hand before this arrived.
    const used = await paymentUsing(db, r.transactionCode);
    await db.run(
      `INSERT INTO unclaimed_mpesa_receipts
         (transaction_code, amount, customer, occurred_at, received_at, source, raw_message, status, sale_id, claimed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.transactionCode, Math.round(r.amount * 100), r.customerIdentifier, r.timestamp, receivedAt, source, r.rawMessage,
        used ? 'claimed' : 'unclaimed', used?.saleId ?? null, used ? nowStamp() : null],
    );
    return { added: true, receipt: (await getReceipt(db, r.transactionCode))! };
  });
}

/** Turn one captured notification into a receipt, or note it as not understood. */
export async function ingestMessage(db: Db, m: IncomingMessage): Promise<boolean> {
  const receivedAt = formatLocalDateTime(new Date(m.postedAt));
  const options = { source: m.source, receivedAt };
  const withTitle = m.source === 'app' && m.title ? `${m.title}. ${m.text}` : null;
  const parsed = parseTillReceipt(m.text, options) ?? (withTitle ? parseTillReceipt(withTitle, options) : null);
  if (parsed) return (await saveReceipt(db, parsed, m.source, receivedAt)).added;

  // Never keep anything from the owner's personal wallet. A text is kept only if it looks like a collection.
  if (/m-?pesa\s+(?:account\s+)?balance/i.test(m.text)) return false;
  if (m.source === 'sms' && !/^\s*[A-Z0-9]{10}\s+confirmed[\s\S]*(?:ksh|kes)[\s\S]*received/i.test(m.text)) return false;
  await db.run('INSERT OR IGNORE INTO mpesa_unrecognized (source, raw_message, received_at) VALUES (?, ?, ?)', [m.source, withTitle ?? m.text, receivedAt]);
  await db.run('DELETE FROM mpesa_unrecognized WHERE id NOT IN (SELECT id FROM mpesa_unrecognized ORDER BY id DESC LIMIT 20)');
  return false;
}

/** The "paste the SMS" box. Uses the same parser as automatic capture. */
export async function addPastedMessage(db: Db, text: string): Promise<MpesaReceipt> {
  const now = nowStamp();
  const parsed = parseTillReceipt(text, { source: 'paste', receivedAt: now });
  if (!parsed) throw new ValidationError('That is not a Till payment message. Paste the whole message, or type the code under M-Pesa.');
  const { receipt } = await saveReceipt(db, parsed, 'paste', now);
  if (receipt.status === 'claimed') throw new ValidationError(`${receipt.transactionCode} is already recorded on a sale`);
  if (receipt.status === 'dismissed') await db.run("UPDATE unclaimed_mpesa_receipts SET status = 'unclaimed' WHERE id = ?", [receipt.id]);
  return { ...receipt, status: 'unclaimed' };
}

/** Newest first. */
export async function listUnclaimed(db: Db): Promise<MpesaReceipt[]> {
  const since = formatLocalDateTime(new Date(parseStamp(nowStamp()) - LIST_HOURS * 3_600_000));
  const rows = await db.all<any>(
    "SELECT * FROM unclaimed_mpesa_receipts WHERE status = 'unclaimed' AND received_at >= ? ORDER BY received_at DESC, id DESC",
    [since],
  );
  return rows.map(map);
}

function parseStamp(stamp: string): number {
  const [y, m, d, h, min, s] = stamp.split(/[-T:]/).map(Number);
  return new Date(y, m - 1, d, h, min, s || 0).getTime();
}

/** True if the payment arrived recently enough to fill in by itself. */
export function isFresh(r: MpesaReceipt, now: string = nowStamp()): boolean {
  return parseStamp(now) - parseStamp(r.receivedAt) <= AUTOFILL_MINUTES * 60_000;
}

export async function dismissReceipt(db: Db, id: number): Promise<void> {
  await db.run("UPDATE unclaimed_mpesa_receipts SET status = 'dismissed' WHERE id = ? AND status = 'unclaimed'", [id]);
}

export async function receiptsForSale(db: Db, saleId: number): Promise<MpesaReceipt[]> {
  return (await db.all<any>('SELECT * FROM unclaimed_mpesa_receipts WHERE sale_id = ? ORDER BY id', [saleId])).map(map);
}

/**
 * Call inside the transaction that records an M-Pesa payment, before inserting it.
 * Refuses a code that is already on another sale, and marks the detected receipt
 * as claimed. Returns the reference to store.
 */
export async function claimMpesaReceipt(db: Db, reference: string | null | undefined, saleId: number | null): Promise<string | null> {
  if (!reference) return null;
  const code = reference.trim().toUpperCase();
  if (!isCode(code)) return reference;
  const used = await paymentUsing(db, code);
  if (used) {
    throw new ValidationError(`M-Pesa code ${code} is already recorded${used.receiptNo ? ` on receipt ${used.receiptNo}` : ' on an order'}`);
  }
  await db.run(
    "UPDATE unclaimed_mpesa_receipts SET status = 'claimed', sale_id = ?, claimed_at = ? WHERE transaction_code = ?",
    [saleId, nowStamp(), code],
  );
  return code;
}

/** After a sale is cancelled its payments can be attached to the corrected sale. */
export async function releaseMpesaReceipts(db: Db, saleId: number): Promise<void> {
  // One debt payment can cover several sales, so look at every code this sale was paid with.
  const claimed = await db.all<{ id: number; transaction_code: string }>(
    `SELECT id, transaction_code FROM unclaimed_mpesa_receipts
      WHERE status = 'claimed' AND (sale_id = ?
         OR transaction_code IN (SELECT reference FROM payments WHERE sale_id = ? AND method = 'mpesa' AND amount > 0))`,
    [saleId, saleId],
  );
  for (const r of claimed) {
    if (await paymentUsing(db, r.transaction_code.toUpperCase())) continue;
    await db.run("UPDATE unclaimed_mpesa_receipts SET status = 'unclaimed', sale_id = NULL, claimed_at = NULL WHERE id = ?", [r.id]);
  }
}
