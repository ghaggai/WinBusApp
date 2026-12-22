import { Db } from '../db/types';
import { nowStamp } from '../utils/time';
import { PAYMENT_METHODS, PaymentMethod } from './sales';
import { ValidationError, cleanText, requireNonNegativeInt } from './errors';

export type MethodTotals = Record<PaymentMethod, number>;

const zero = (): MethodTotals => Object.fromEntries(PAYMENT_METHODS.map((m) => [m.id, 0])) as MethodTotals;

export interface CashSummary {
  date: string;
  /** Money taken at the till for sales, by method. */
  salesReceived: MethodTotals;
  /** Money collected from customers who owed, by method. */
  debtCollected: MethodTotals;
  /** Money paid back to customers (returns and cancelled sales), as positive numbers. */
  refundsPaid: MethodTotals;
  /** Business expenses and drawings paid out. */
  expensesPaid: MethodTotals;
  /** Paid to suppliers, net of any refunds from them. */
  suppliersPaid: MethodTotals;
  /** Deposits taken for customer orders. */
  deposits: MethodTotals;
  /** salesReceived + debtCollected + deposits - refundsPaid - expensesPaid - suppliersPaid */
  net: MethodTotals;
}

/** All money movements for one day, grouped by how it was paid. */
export async function cashSummary(db: Db, date: string): Promise<CashSummary> {
  const s: CashSummary = {
    date,
    salesReceived: zero(),
    debtCollected: zero(),
    refundsPaid: zero(),
    deposits: zero(),
    expensesPaid: zero(),
    suppliersPaid: zero(),
    net: zero(),
  };
  const pays = await db.all<{ kind: string; method: PaymentMethod; total: number }>(
    `SELECT kind, method, SUM(amount) AS total FROM payments WHERE substr(created_at, 1, 10) = ? GROUP BY kind, method`,
    [date],
  );
  for (const p of pays) {
    if (p.kind === 'sale_payment') s.salesReceived[p.method] += p.total;
    else if (p.kind === 'debt_payment') s.debtCollected[p.method] += p.total;
    else if (p.kind === 'deposit') s.deposits[p.method] += p.total;
    else s.refundsPaid[p.method] += -p.total; // refunds of any kind are stored negative
  }
  const exps = await db.all<{ method: PaymentMethod; total: number }>(
    "SELECT method, SUM(amount) AS total FROM expenses WHERE status = 'active' AND expense_date = ? GROUP BY method",
    [date],
  );
  for (const e of exps) s.expensesPaid[e.method] += e.total;
  const sup = await db.all<{ method: PaymentMethod; total: number }>(
    'SELECT method, SUM(amount) AS total FROM supplier_payments WHERE substr(created_at, 1, 10) = ? GROUP BY method',
    [date],
  );
  for (const e of sup) s.suppliersPaid[e.method] += e.total;
  for (const m of PAYMENT_METHODS) {
    s.net[m.id] = s.salesReceived[m.id] + s.debtCollected[m.id] + s.deposits[m.id] - s.refundsPaid[m.id] - s.expensesPaid[m.id] - s.suppliersPaid[m.id];
  }
  return s;
}

export interface CashSession {
  id: number;
  date: string;
  openingFloat: number;
  expectedCash: number;
  countedCash: number;
  /** counted - expected: negative means cash is missing. */
  difference: number;
  notes: string | null;
  createdAt: string;
}

function mapSession(r: any): CashSession {
  return {
    id: r.id,
    date: r.session_date,
    openingFloat: r.opening_float,
    expectedCash: r.expected_cash,
    countedCash: r.counted_cash,
    difference: r.difference,
    notes: r.notes,
    createdAt: r.created_at,
  };
}

/** The cash that should be in the drawer at the end of `date`. */
export async function expectedCash(db: Db, date: string, openingFloat: number): Promise<number> {
  const s = await cashSummary(db, date);
  return openingFloat + s.net.cash;
}

/** A sensible opening float for a day: whatever was counted at the last close. */
export async function suggestedOpeningFloat(db: Db, date: string): Promise<number> {
  const r = await db.first<{ counted_cash: number }>(
    'SELECT counted_cash FROM cash_sessions WHERE session_date < ? ORDER BY session_date DESC LIMIT 1',
    [date],
  );
  return r?.counted_cash ?? 0;
}

/** Count the drawer and close the day. Closing the same date again replaces the earlier count. */
export async function closeCashSession(
  db: Db,
  input: { date: string; openingFloat: number; countedCash: number; notes?: string | null; closedBy?: number | null },
): Promise<CashSession> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new ValidationError('Date must be a valid date');
  const openingFloat = requireNonNegativeInt(input.openingFloat, 'Opening float');
  const counted = requireNonNegativeInt(input.countedCash, 'Counted cash');
  return db.transaction(async () => {
    const expected = await expectedCash(db, input.date, openingFloat);
    await db.run('DELETE FROM cash_sessions WHERE session_date = ?', [input.date]);
    const r = await db.run(
      `INSERT INTO cash_sessions (session_date, opening_float, expected_cash, counted_cash, difference, notes, closed_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.date, openingFloat, expected, counted, counted - expected, cleanText(input.notes), input.closedBy ?? null, nowStamp()],
    );
    const row = await db.first<any>('SELECT * FROM cash_sessions WHERE id = ?', [r.lastInsertRowId]);
    return mapSession(row);
  });
}

export async function getCashSession(db: Db, date: string): Promise<CashSession | null> {
  const r = await db.first<any>('SELECT * FROM cash_sessions WHERE session_date = ?', [date]);
  return r ? mapSession(r) : null;
}

export async function listCashSessions(db: Db, limit = 60): Promise<CashSession[]> {
  const rows = await db.all<any>('SELECT * FROM cash_sessions ORDER BY session_date DESC LIMIT ?', [limit]);
  return rows.map(mapSession);
}
