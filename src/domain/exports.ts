import { Db } from '../db/types';
import { DateRange } from './reports';
import { paymentLabel } from './sales';

const money = (n: number) => (n / 100).toFixed(2);

/** Quote for CSV, and stop spreadsheet apps treating typed text as a formula. */
export function csvCell(value: string | number | null | undefined): string {
  if (typeof value === 'number') return String(value);
  let s = value ?? '';
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csv = (rows: (string | number | null)[][]) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

/** One row per sale, with VAT split out, for the accountant or KRA filing. */
export async function salesRows(db: Db, r: DateRange): Promise<(string | number | null)[][]> {
  const rows = await db.all<any>(
    `SELECT s.*, c.name AS customer FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
      WHERE substr(s.created_at, 1, 10) BETWEEN ? AND ? ORDER BY s.created_at, s.id`,
    [r.from, r.to],
  );
  return [
    ['Receipt', 'Date', 'Customer', 'Status', 'Total', 'VAT', 'Excl VAT', 'Returned', 'Paid', 'eTIMS invoice'],
    ...rows.map((s) => [
      s.receipt_no, s.created_at.slice(0, 10), s.customer, s.status,
      money(s.total), money(s.tax), money(s.total - s.tax), money(s.returned_total), money(s.amount_paid), s.etims_no,
    ]),
  ];
}

export async function salesCsv(db: Db, r: DateRange): Promise<string> {
  return csv(await salesRows(db, r));
}

export async function expensesRows(db: Db, r: DateRange): Promise<(string | number | null)[][]> {
  const rows = await db.all<any>(
    `SELECT e.*, c.name AS category FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
      WHERE e.status = 'active' AND e.expense_date BETWEEN ? AND ? ORDER BY e.expense_date, e.id`,
    [r.from, r.to],
  );
  return [
    ['Date', 'Category', 'Description', 'Amount', 'Paid by', 'Reference'],
    ...rows.map((e) => [e.expense_date, e.category, e.description, money(e.amount), paymentLabel(e.method), e.reference]),
  ];
}

export async function expensesCsv(db: Db, r: DateRange): Promise<string> {
  return csv(await expensesRows(db, r));
}

/** VAT on sales that were not cancelled, after returns. */
export async function vatSummary(db: Db, r: DateRange): Promise<{ sales: number; vat: number }> {
  const x = await db.first<{ sales: number; vat: number }>(
    `SELECT COALESCE(SUM(total - returned_total), 0) AS sales,
            COALESCE(SUM(CASE WHEN total > 0 THEN ROUND(tax * 1.0 * (total - returned_total) / total) ELSE 0 END), 0) AS vat
       FROM sales WHERE status = 'completed' AND substr(created_at, 1, 10) BETWEEN ? AND ?`,
    [r.from, r.to],
  );
  return { sales: x?.sales ?? 0, vat: x?.vat ?? 0 };
}
