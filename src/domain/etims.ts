/**
 * eTIMS helper. ZKE Manager does not transmit to KRA: the invoice is issued in an
 * official eTIMS tool, and its number is recorded against the sale here.
 */
import { Db } from '../db/types';
import { formatAmount } from '../utils/money';
import { prettyDate, prettyDateTime } from '../utils/time';
import { reportHtml } from './documents';
import { BusinessProfile } from './settings';
import { DateRange } from './reports';
import { SaleDetail } from './sales';
import { NotFoundError, ValidationError, cleanText } from './errors';

/** What to type into eTIMS for one sale, net of returns and discounts. */
export function etimsDetails(sale: SaleDetail): string {
  const out = [`Sale ${sale.receiptNo}, ${prettyDateTime(sale.createdAt)}`];
  if (sale.customerName) out.push(`Customer: ${sale.customerName}`);
  // Discounts are shared out so the lines still add up after a return.
  let lines = 0;
  for (const i of sale.items) {
    const qty = i.qty - i.returnedQty;
    if (qty <= 0) continue;
    const discount = Math.round((i.discount * qty) / i.qty);
    lines += i.unitPrice * qty - discount;
    out.push(`${qty} x ${i.displayName} @ ${formatAmount(i.unitPrice)}${discount ? ` less ${formatAmount(discount)}` : ''}`);
  }
  const total = sale.total - sale.returnedTotal;
  if (lines > total) out.push(`Discount on whole sale: ${formatAmount(lines - total)}`);
  out.push(`Total: ${formatAmount(total)}`);
  return out.join('\n');
}

/** The same details as a branded page, to file or hand over. */
export function etimsSummaryHtml(sale: SaleDetail, p: BusinessProfile): string {
  const meta: [string, string][] = [['Sale', sale.receiptNo], ['Date', prettyDate(sale.createdAt.slice(0, 10))]];
  if (p.taxPin) meta.push(['PIN', p.taxPin]);
  meta.push(['eTIMS', sale.etimsNo ?? 'Not yet issued']);
  return reportHtml(p, 'eTIMS SUMMARY', meta, [{ rows: etimsDetails(sale).split('\n').slice(1).map((line) => [line]) }]);
}

export async function setEtimsNumber(db: Db, saleId: number, value: string): Promise<void> {
  const number = cleanText(value);
  await db.transaction(async () => {
    if (number) {
      const other = await db.first<{ receipt_no: string }>('SELECT receipt_no FROM sales WHERE etims_no = ? AND id <> ?', [number, saleId]);
      if (other) throw new ValidationError(`That eTIMS number is already on receipt ${other.receipt_no}`);
    }
    const r = await db.run('UPDATE sales SET etims_no = ? WHERE id = ?', [number, saleId]);
    if (r.changes === 0) throw new NotFoundError('Sale');
  });
}

export async function awaitingEtims(db: Db, r: DateRange): Promise<{ id: number; receiptNo: string; createdAt: string; total: number }[]> {
  return db.all(
    `SELECT id, receipt_no AS receiptNo, created_at AS createdAt, total - returned_total AS total
       FROM sales
      WHERE status = 'completed' AND total - returned_total > 0 AND COALESCE(etims_no, '') = ''
        AND substr(created_at, 1, 10) BETWEEN ? AND ?
      ORDER BY created_at, id`,
    [r.from, r.to],
  );
}
