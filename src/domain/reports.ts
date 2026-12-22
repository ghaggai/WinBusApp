import { Db } from '../db/types';
import { addDays, daysBetween, endOfMonth, startOfMonth, startOfWeek, todayDate } from '../utils/time';
import { expenseBreakdown } from './expenses';
import { stockValuation } from './stock';

export interface DateRange {
  from: string; // 'YYYY-MM-DD' inclusive
  to: string;
}

export type RangeKey = 'today' | 'yesterday' | 'week' | 'month' | 'last_month' | 'year';

export function rangeFor(key: RangeKey, today: string = todayDate()): DateRange {
  switch (key) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const y = addDays(today, -1);
      return { from: y, to: y };
    }
    case 'week':
      return { from: startOfWeek(today), to: today };
    case 'month':
      return { from: startOfMonth(today), to: today };
    case 'last_month': {
      const prevEnd = addDays(startOfMonth(today), -1);
      return { from: startOfMonth(prevEnd), to: endOfMonth(prevEnd) };
    }
    case 'year':
      return { from: `${today.slice(0, 4)}-01-01`, to: today };
  }
}

/** The period of equal length immediately before `r`, for "vs previous" comparisons. */
export function previousRange(r: DateRange): DateRange {
  const len = daysBetween(r.from, r.to) + 1;
  return { from: addDays(r.from, -len), to: addDays(r.from, -1) };
}

/* ------------------------------------------------------------------ */
/* Sales                                                              */
/* ------------------------------------------------------------------ */

export interface SalesSummary {
  salesCount: number;
  /** Value of goods sold, after discounts, before returns. */
  grossSales: number;
  returns: number;
  /** grossSales - returns */
  netSales: number;
  discounts: number;
  tax: number;
  costOfGoods: number;
  grossProfit: number;
  /** Percent of net sales, 0 when there are no sales. */
  marginPercent: number;
  averageSale: number;
  unitsSold: number;
}

/**
 * Sales figures for a period. Cost of goods is what the goods that stayed sold
 * originally cost (returned items are taken out proportionally).
 */
export async function salesSummary(db: Db, r: DateRange): Promise<SalesSummary> {
  const s = await db.first<any>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS gross, COALESCE(SUM(returned_total), 0) AS ret,
            COALESCE(SUM(discount), 0) AS disc, COALESCE(SUM(tax), 0) AS tax
       FROM sales WHERE status = 'completed' AND substr(created_at, 1, 10) BETWEEN ? AND ?`,
    [r.from, r.to],
  );
  const c = await db.first<any>(
    `SELECT COALESCE(SUM((i.qty - i.returned_qty) * i.unit_cost), 0) AS cogs, COALESCE(SUM(i.qty - i.returned_qty), 0) AS units
       FROM sale_items i JOIN sales s ON s.id = i.sale_id
      WHERE s.status = 'completed' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?`,
    [r.from, r.to],
  );
  const net = s.gross - s.ret;
  const profit = net - c.cogs;
  return {
    salesCount: s.n,
    grossSales: s.gross,
    returns: s.ret,
    netSales: net,
    discounts: s.disc,
    tax: s.tax,
    costOfGoods: c.cogs,
    grossProfit: profit,
    marginPercent: net > 0 ? Math.round((profit / net) * 1000) / 10 : 0,
    averageSale: s.n > 0 ? Math.round(net / s.n) : 0,
    unitsSold: c.units,
  };
}

export interface DailyPoint {
  date: string;
  sales: number;
  profit: number;
  count: number;
}

/** One row per day in the range (days with no sales are zero), for charts. */
export async function dailySales(db: Db, r: DateRange): Promise<DailyPoint[]> {
  const sales = await db.all<{ d: string; sales: number; n: number }>(
    `SELECT substr(created_at, 1, 10) AS d, SUM(total - returned_total) AS sales, COUNT(*) AS n
       FROM sales WHERE status = 'completed' AND substr(created_at, 1, 10) BETWEEN ? AND ? GROUP BY d`,
    [r.from, r.to],
  );
  const cogs = await db.all<{ d: string; c: number }>(
    `SELECT substr(s.created_at, 1, 10) AS d, SUM((i.qty - i.returned_qty) * i.unit_cost) AS c
       FROM sale_items i JOIN sales s ON s.id = i.sale_id
      WHERE s.status = 'completed' AND substr(s.created_at, 1, 10) BETWEEN ? AND ? GROUP BY d`,
    [r.from, r.to],
  );
  const sMap = new Map(sales.map((x) => [x.d, x]));
  const cMap = new Map(cogs.map((x) => [x.d, x.c]));
  const out: DailyPoint[] = [];
  const days = daysBetween(r.from, r.to);
  for (let i = 0; i <= days; i++) {
    const date = addDays(r.from, i);
    const s = sMap.get(date);
    const total = s?.sales ?? 0;
    out.push({ date, sales: total, profit: total - (cMap.get(date) ?? 0), count: s?.n ?? 0 });
  }
  return out;
}

export interface ProductPerformance {
  variantId: number;
  name: string;
  unitsSold: number;
  revenue: number;
  profit: number;
}

/** Best (or worst) selling items by units, for a period. */
export async function productPerformance(
  db: Db,
  r: DateRange,
  opts: { order?: 'best' | 'worst'; limit?: number } = {},
): Promise<ProductPerformance[]> {
  const rows = await db.all<any>(
    `SELECT i.variant_id, i.product_name, i.variant_name,
            SUM(i.qty - i.returned_qty) AS units,
            SUM(i.line_total * (i.qty - i.returned_qty) * 1.0 / i.qty * CASE WHEN s.subtotal > 0 THEN s.total * 1.0 / s.subtotal ELSE 1 END) AS revenue,
            SUM((i.qty - i.returned_qty) * i.unit_cost) AS cost
       FROM sale_items i JOIN sales s ON s.id = i.sale_id
      WHERE s.status = 'completed' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?
      GROUP BY i.variant_id
     HAVING units > 0
      ORDER BY units ${opts.order === 'worst' ? 'ASC' : 'DESC'}, revenue DESC
      LIMIT ?`,
    [r.from, r.to, opts.limit ?? 10],
  );
  return rows.map((x) => ({
    variantId: x.variant_id,
    name: x.variant_name ? `${x.product_name} - ${x.variant_name}` : x.product_name,
    unitsSold: x.units,
    revenue: Math.round(x.revenue),
    profit: Math.round(x.revenue) - x.cost,
  }));
}

/** Items in stock that have not sold at all in the period: money sitting on the shelf. */
export async function slowMovers(db: Db, r: DateRange, limit = 20): Promise<{ variantId: number; name: string; stockQty: number; costValue: number }[]> {
  const rows = await db.all<any>(
    `SELECT v.id, p.name AS product_name, v.name AS variant_name, v.stock_qty, v.stock_qty * v.cost_price AS cost_value
       FROM variants v JOIN products p ON p.id = v.product_id
      WHERE v.active = 1 AND p.active = 1 AND v.stock_qty > 0
        AND NOT EXISTS (
          SELECT 1 FROM sale_items i JOIN sales s ON s.id = i.sale_id
           WHERE i.variant_id = v.id AND s.status = 'completed' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?)
      ORDER BY cost_value DESC LIMIT ?`,
    [r.from, r.to, limit],
  );
  return rows.map((x) => ({
    variantId: x.id,
    name: x.variant_name ? `${x.product_name} - ${x.variant_name}` : x.product_name,
    stockQty: x.stock_qty,
    costValue: x.cost_value,
  }));
}

export async function salesByPaymentMethod(db: Db, r: DateRange): Promise<{ method: string; total: number }[]> {
  return db.all(
    `SELECT p.method, SUM(p.amount) AS total FROM payments p JOIN sales s ON s.id = p.sale_id
      WHERE p.kind IN ('sale_payment', 'deposit') AND s.status = 'completed' AND substr(p.created_at, 1, 10) BETWEEN ? AND ?
      GROUP BY p.method ORDER BY total DESC`,
    [r.from, r.to],
  );
}

export async function salesByCategory(db: Db, r: DateRange): Promise<{ category: string; units: number; revenue: number }[]> {
  const rows = await db.all<any>(
    `SELECT COALESCE(c.name, 'Uncategorised') AS category,
            SUM(i.qty - i.returned_qty) AS units,
            SUM(i.line_total * (i.qty - i.returned_qty) * 1.0 / i.qty * CASE WHEN s.subtotal > 0 THEN s.total * 1.0 / s.subtotal ELSE 1 END) AS revenue
       FROM sale_items i JOIN sales s ON s.id = i.sale_id
       JOIN variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
       LEFT JOIN categories c ON c.id = p.category_id
      WHERE s.status = 'completed' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?
      GROUP BY c.id HAVING units > 0 ORDER BY revenue DESC`,
    [r.from, r.to],
  );
  return rows.map((x) => ({ category: x.category, units: x.units, revenue: Math.round(x.revenue) }));
}

export async function topCustomers(db: Db, r: DateRange, limit = 10): Promise<{ customerId: number; name: string; spent: number; visits: number }[]> {
  const rows = await db.all<any>(
    `SELECT c.id, c.name, SUM(s.total - s.returned_total) AS spent, COUNT(*) AS visits
       FROM sales s JOIN customers c ON c.id = s.customer_id
      WHERE s.status = 'completed' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?
      GROUP BY c.id ORDER BY spent DESC LIMIT ?`,
    [r.from, r.to, limit],
  );
  return rows.map((x) => ({ customerId: x.id, name: x.name, spent: x.spent, visits: x.visits }));
}

/* ------------------------------------------------------------------ */
/* Profit and loss                                                    */
/* ------------------------------------------------------------------ */

export interface ProfitAndLoss {
  range: DateRange;
  netSales: number;
  costOfGoods: number;
  grossProfit: number;
  expenses: { name: string; total: number }[];
  totalExpenses: number;
  /** Deposits kept from cancelled orders. */
  otherIncome: number;
  netProfit: number;
  /** Owner drawings in the period: shown for information, not deducted from profit. */
  drawings: number;
}

export async function profitAndLoss(db: Db, r: DateRange): Promise<ProfitAndLoss> {
  const s = await salesSummary(db, r);
  const e = await expenseBreakdown(db, r.from, r.to);
  const costs = e.byCategory.filter((c) => c.affectsProfit).map((c) => ({ name: c.name, total: c.total }));
  const kept = await db.first<{ t: number }>(
    "SELECT COALESCE(SUM(kept_deposit), 0) AS t FROM orders WHERE status = 'cancelled' AND substr(cancelled_at, 1, 10) BETWEEN ? AND ?",
    [r.from, r.to],
  );
  const otherIncome = kept?.t ?? 0;
  return {
    range: r,
    otherIncome,
    netSales: s.netSales,
    costOfGoods: s.costOfGoods,
    grossProfit: s.grossProfit,
    expenses: costs,
    totalExpenses: e.businessTotal,
    netProfit: s.grossProfit + otherIncome - e.businessTotal,
    drawings: e.total - e.businessTotal,
  };
}

/* ------------------------------------------------------------------ */
/* Who owes what                                                      */
/* ------------------------------------------------------------------ */

export interface ReceivableRow {
  customerId: number;
  name: string;
  phone: string | null;
  balance: number;
  oldestUnpaidDate: string;
  daysOverdue: number;
}

export interface AgeingBuckets {
  current: number; // 0-30 days
  d31_60: number;
  d61_90: number;
  over90: number;
}

/** Customers who owe money, biggest first, with how old their oldest unpaid sale is. */
export async function receivables(db: Db, today: string = todayDate()): Promise<{ total: number; rows: ReceivableRow[]; ageing: AgeingBuckets }> {
  const open = await db.all<any>(
    `SELECT s.customer_id, c.name, c.phone, substr(s.created_at, 1, 10) AS d, s.total - s.returned_total - s.amount_paid AS owing
       FROM sales s JOIN customers c ON c.id = s.customer_id
      WHERE s.status = 'completed' AND s.total - s.returned_total - s.amount_paid > 0
      ORDER BY s.created_at`,
  );
  const byCust = new Map<number, ReceivableRow>();
  const ageing: AgeingBuckets = { current: 0, d31_60: 0, d61_90: 0, over90: 0 };
  for (const o of open) {
    const age = daysBetween(o.d, today);
    if (age <= 30) ageing.current += o.owing;
    else if (age <= 60) ageing.d31_60 += o.owing;
    else if (age <= 90) ageing.d61_90 += o.owing;
    else ageing.over90 += o.owing;
    const row = byCust.get(o.customer_id);
    if (row) row.balance += o.owing;
    else byCust.set(o.customer_id, { customerId: o.customer_id, name: o.name, phone: o.phone, balance: o.owing, oldestUnpaidDate: o.d, daysOverdue: age });
  }
  const rows = [...byCust.values()].sort((a, b) => b.balance - a.balance);
  return { total: rows.reduce((s, r) => s + r.balance, 0), rows, ageing };
}

/** Credit sales past their promised due date. */
export async function overdueSales(db: Db, today: string = todayDate()): Promise<{ saleId: number; receiptNo: string; customerName: string; phone: string | null; owing: number; dueDate: string; daysLate: number }[]> {
  const rows = await db.all<any>(
    `SELECT s.id, s.receipt_no, c.name, c.phone, s.due_date, s.total - s.returned_total - s.amount_paid AS owing
       FROM sales s JOIN customers c ON c.id = s.customer_id
      WHERE s.status = 'completed' AND s.due_date IS NOT NULL AND s.due_date < ? AND s.total - s.returned_total - s.amount_paid > 0
      ORDER BY s.due_date`,
    [today],
  );
  return rows.map((x) => ({ saleId: x.id, receiptNo: x.receipt_no, customerName: x.name, phone: x.phone, owing: x.owing, dueDate: x.due_date, daysLate: daysBetween(x.due_date, today) }));
}

/* ------------------------------------------------------------------ */
/* Dashboard                                                          */
/* ------------------------------------------------------------------ */

export interface Dashboard {
  today: SalesSummary;
  yesterdayNetSales: number;
  month: SalesSummary;
  monthExpenses: number;
  monthNetProfit: number;
  owedByCustomers: number;
  owedToSuppliers: number;
  stock: { units: number; costValue: number; retailValue: number };
  lowStockCount: number;
  outOfStockCount: number;
}

export async function dashboard(db: Db, today: string = todayDate()): Promise<Dashboard> {
  const todayR = rangeFor('today', today);
  const monthR = rangeFor('month', today);
  const [t, y, m, pl, rec, sup, val, low] = await Promise.all([
    salesSummary(db, todayR),
    salesSummary(db, rangeFor('yesterday', today)),
    salesSummary(db, monthR),
    profitAndLoss(db, monthR),
    receivables(db, today),
    db.first<{ b: number }>("SELECT COALESCE(SUM(total - amount_paid), 0) AS b FROM purchases WHERE status = 'received'"),
    stockValuation(db),
    db.first<{ low: number; out: number }>(
      `SELECT COALESCE(SUM(CASE WHEN v.stock_qty > 0 AND v.reorder_level > 0 AND v.stock_qty <= v.reorder_level THEN 1 ELSE 0 END), 0) AS low,
              COALESCE(SUM(CASE WHEN v.stock_qty <= 0 THEN 1 ELSE 0 END), 0) AS out
         FROM variants v JOIN products p ON p.id = v.product_id WHERE v.active = 1 AND p.active = 1`,
    ),
  ]);
  return {
    today: t,
    yesterdayNetSales: y.netSales,
    month: m,
    monthExpenses: pl.totalExpenses,
    monthNetProfit: pl.netProfit,
    owedByCustomers: rec.total,
    owedToSuppliers: sup?.b ?? 0,
    stock: { units: val.units, costValue: val.costValue, retailValue: val.retailValue },
    lowStockCount: low?.low ?? 0,
    outOfStockCount: low?.out ?? 0,
  };
}
