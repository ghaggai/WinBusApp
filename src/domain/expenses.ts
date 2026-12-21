import { Db } from '../db/types';
import { nowStamp, todayDate } from '../utils/time';
import { PAYMENT_METHODS, PaymentMethod } from './sales';
import { NotFoundError, ValidationError, cleanText, requirePositiveInt } from './errors';

export interface ExpenseCategory {
  id: number;
  name: string;
  /** False for money taken out by the owner, which is not a business cost. */
  affectsProfit: boolean;
}

export async function listExpenseCategories(db: Db): Promise<ExpenseCategory[]> {
  const rows = await db.all<any>('SELECT * FROM expense_categories ORDER BY affects_profit DESC, name COLLATE NOCASE');
  return rows.map((r) => ({ id: r.id, name: r.name, affectsProfit: !!r.affects_profit }));
}

export async function addExpenseCategory(db: Db, name: string, affectsProfit = true): Promise<number> {
  const n = cleanText(name);
  if (!n) throw new ValidationError('Category name is required');
  const dup = await db.first('SELECT id FROM expense_categories WHERE name = ? COLLATE NOCASE', [n]);
  if (dup) throw new ValidationError(`Category "${n}" already exists`);
  const r = await db.run('INSERT INTO expense_categories (name, affects_profit, created_at) VALUES (?, ?, ?)', [n, affectsProfit ? 1 : 0, nowStamp()]);
  return r.lastInsertRowId;
}

export async function renameExpenseCategory(db: Db, id: number, name: string): Promise<void> {
  const n = cleanText(name);
  if (!n) throw new ValidationError('Category name is required');
  const dup = await db.first('SELECT id FROM expense_categories WHERE name = ? COLLATE NOCASE AND id <> ?', [n, id]);
  if (dup) throw new ValidationError(`Category "${n}" already exists`);
  const r = await db.run('UPDATE expense_categories SET name = ? WHERE id = ?', [n, id]);
  if (r.changes === 0) throw new NotFoundError('Category');
}

export async function deleteExpenseCategory(db: Db, id: number): Promise<void> {
  const used = await db.first<{ n: number }>('SELECT COUNT(*) AS n FROM expenses WHERE category_id = ?', [id]);
  if ((used?.n ?? 0) > 0) throw new ValidationError('This category has expenses recorded against it, so it cannot be deleted');
  const r = await db.run('DELETE FROM expense_categories WHERE id = ?', [id]);
  if (r.changes === 0) throw new NotFoundError('Category');
}

export interface ExpenseInput {
  categoryId: number;
  description?: string | null;
  amount: number;
  method: PaymentMethod;
  /** 'YYYY-MM-DD'. Defaults to today. */
  date?: string;
  reference?: string | null;
  createdBy?: number | null;
}

export interface Expense {
  id: number;
  categoryId: number | null;
  categoryName: string | null;
  affectsProfit: boolean;
  description: string | null;
  amount: number;
  method: PaymentMethod;
  date: string;
  reference: string | null;
  status: 'active' | 'voided';
  voidReason: string | null;
  createdAt: string;
}

export async function createExpense(db: Db, input: ExpenseInput): Promise<number> {
  const amount = requirePositiveInt(input.amount, 'Amount');
  if (!PAYMENT_METHODS.some((m) => m.id === input.method)) throw new ValidationError('Choose how this was paid');
  const date = input.date ?? todayDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ValidationError('Date must be a valid date');
  const cat = await db.first('SELECT id FROM expense_categories WHERE id = ?', [input.categoryId]);
  if (!cat) throw new ValidationError('Choose a category for this expense');
  const r = await db.run(
    `INSERT INTO expenses (category_id, description, amount, method, expense_date, reference, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    [input.categoryId, cleanText(input.description), amount, input.method, date, cleanText(input.reference), input.createdBy ?? null, nowStamp()],
  );
  return r.lastInsertRowId;
}

export async function updateExpense(
  db: Db,
  id: number,
  input: Omit<ExpenseInput, 'createdBy'>,
): Promise<void> {
  const amount = requirePositiveInt(input.amount, 'Amount');
  if (!PAYMENT_METHODS.some((m) => m.id === input.method)) throw new ValidationError('Choose how this was paid');
  const date = input.date ?? todayDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ValidationError('Date must be a valid date');
  const cat = await db.first('SELECT id FROM expense_categories WHERE id = ?', [input.categoryId]);
  if (!cat) throw new ValidationError('Choose a category for this expense');
  const r = await db.run(
    `UPDATE expenses SET category_id = ?, description = ?, amount = ?, method = ?, expense_date = ?, reference = ?
      WHERE id = ? AND status = 'active'`,
    [input.categoryId, cleanText(input.description), amount, input.method, date, cleanText(input.reference), id],
  );
  if (r.changes === 0) throw new NotFoundError('Expense');
}

export async function voidExpense(db: Db, id: number, reason: string): Promise<void> {
  const why = cleanText(reason);
  if (!why) throw new ValidationError('Please give a reason');
  const r = await db.run("UPDATE expenses SET status = 'voided', void_reason = ? WHERE id = ? AND status = 'active'", [why, id]);
  if (r.changes === 0) throw new NotFoundError('Expense');
}

export async function listExpenses(
  db: Db,
  opts: { from?: string; to?: string; categoryId?: number; includeVoided?: boolean; limit?: number } = {},
): Promise<Expense[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (!opts.includeVoided) where.push("e.status = 'active'");
  if (opts.from) { where.push('e.expense_date >= ?'); params.push(opts.from); }
  if (opts.to) { where.push('e.expense_date <= ?'); params.push(opts.to); }
  if (opts.categoryId) { where.push('e.category_id = ?'); params.push(opts.categoryId); }
  const rows = await db.all<any>(
    `SELECT e.*, c.name AS category_name, c.affects_profit
       FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY e.expense_date DESC, e.id DESC LIMIT ?`,
    [...params, opts.limit ?? 500],
  );
  return rows.map((r) => ({
    id: r.id,
    categoryId: r.category_id,
    categoryName: r.category_name,
    affectsProfit: r.affects_profit === null ? true : !!r.affects_profit,
    description: r.description,
    amount: r.amount,
    method: r.method,
    date: r.expense_date,
    reference: r.reference,
    status: r.status,
    voidReason: r.void_reason,
    createdAt: r.created_at,
  }));
}

export interface ExpenseBreakdown {
  total: number;
  /** Excludes categories that are not business costs (owner drawings). */
  businessTotal: number;
  byCategory: { categoryId: number | null; name: string; affectsProfit: boolean; total: number; count: number }[];
}

export async function expenseBreakdown(db: Db, from: string, to: string): Promise<ExpenseBreakdown> {
  const rows = await db.all<any>(
    `SELECT e.category_id, COALESCE(c.name, 'Uncategorised') AS name, COALESCE(c.affects_profit, 1) AS affects_profit,
            SUM(e.amount) AS total, COUNT(*) AS n
       FROM expenses e LEFT JOIN expense_categories c ON c.id = e.category_id
      WHERE e.status = 'active' AND e.expense_date >= ? AND e.expense_date <= ?
      GROUP BY e.category_id ORDER BY total DESC`,
    [from, to],
  );
  const byCategory = rows.map((r) => ({ categoryId: r.category_id, name: r.name, affectsProfit: !!r.affects_profit, total: r.total, count: r.n }));
  return {
    total: byCategory.reduce((s, c) => s + c.total, 0),
    businessTotal: byCategory.filter((c) => c.affectsProfit).reduce((s, c) => s + c.total, 0),
    byCategory,
  };
}
