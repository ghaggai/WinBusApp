import { Db } from '../db/types';
import { nowStamp, todayDate } from '../utils/time';
import { formatAmount } from '../utils/money';
import { getSetting } from './settings';
import { getSellable } from './catalog';
import { recordMovement } from './stock';
import { PAYMENT_METHODS, PaymentMethod } from './sales';
import { NotFoundError, ValidationError, cleanText, requireNonNegativeInt, requirePositiveInt } from './errors';

export interface PurchaseItemInput {
  variantId: number;
  qty: number;
  /** What you paid per unit, minor units. */
  unitCost: number;
  /** Optionally update the shelf price at the same time. */
  newSellingPrice?: number;
}

export interface SupplierPaymentInput {
  method: PaymentMethod;
  amount: number;
  reference?: string | null;
}

export interface PurchaseInput {
  supplierId?: number | null;
  refNo?: string | null;
  /** 'YYYY-MM-DD'. Defaults to today. */
  purchaseDate?: string;
  items: PurchaseItemInput[];
  /** Paid now. Anything unpaid is owed to the supplier. */
  payments?: SupplierPaymentInput[];
  dueDate?: string | null;
  notes?: string | null;
  createdBy?: number | null;
}

export interface Purchase {
  id: number;
  supplierId: number | null;
  supplierName: string | null;
  refNo: string | null;
  purchaseDate: string;
  total: number;
  amountPaid: number;
  balance: number;
  status: 'received' | 'voided';
  voidReason: string | null;
  notes: string | null;
  dueDate: string | null;
  createdAt: string;
}

export interface PurchaseDetail extends Purchase {
  items: { id: number; variantId: number; itemName: string; qty: number; unitCost: number; lineTotal: number }[];
  payments: { id: number; kind: string; method: PaymentMethod; amount: number; reference: string | null; note: string | null; createdAt: string }[];
}

function assertMethod(method: string): PaymentMethod {
  if (!PAYMENT_METHODS.some((m) => m.id === method)) throw new ValidationError(`Unknown payment method "${method}"`);
  return method as PaymentMethod;
}

/**
 * Cost of what is on the shelf after receiving more stock.
 * 'average' blends old and new cost by quantity; 'latest' just uses the new cost.
 */
export function blendedCost(oldQty: number, oldCost: number, newQty: number, newCost: number, method: 'average' | 'latest'): number {
  if (method === 'latest' || oldQty <= 0) return newCost;
  return Math.round((oldQty * oldCost + newQty * newCost) / (oldQty + newQty));
}

export async function createPurchase(db: Db, input: PurchaseInput): Promise<{ purchaseId: number; total: number; balance: number }> {
  if (!input.items || input.items.length === 0) throw new ValidationError('Add at least one item to the purchase');
  const date = input.purchaseDate ?? todayDate();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ValidationError('Purchase date must be a valid date');
  const dueDate = cleanText(input.dueDate);
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new ValidationError('Due date must be a valid date');
  const payments = (input.payments ?? []).map((p) => ({
    method: assertMethod(p.method),
    amount: requirePositiveInt(p.amount, 'Payment amount'),
    reference: cleanText(p.reference),
  }));

  return db.transaction(async () => {
    if (input.supplierId) {
      const s = await db.first('SELECT id FROM suppliers WHERE id = ?', [input.supplierId]);
      if (!s) throw new NotFoundError('Supplier');
    }
    const costMethod = ((await getSetting(db, 'cost_method')) === 'latest' ? 'latest' : 'average') as 'average' | 'latest';

    const lines: { item: NonNullable<Awaited<ReturnType<typeof getSellable>>>; qty: number; unitCost: number; newPrice?: number }[] = [];
    for (const it of input.items) {
      const qty = requirePositiveInt(it.qty, 'Quantity');
      const unitCost = requireNonNegativeInt(it.unitCost, 'Cost');
      const item = await getSellable(db, it.variantId);
      if (!item) throw new NotFoundError('Item');
      const newPrice = it.newSellingPrice === undefined ? undefined : requireNonNegativeInt(it.newSellingPrice, 'Selling price');
      lines.push({ item, qty, unitCost, newPrice });
    }
    const total = lines.reduce((s, l) => s + l.qty * l.unitCost, 0);
    const paid = payments.reduce((s, p) => s + p.amount, 0);
    if (paid > total) throw new ValidationError('Payments add up to more than the purchase total');

    const now = nowStamp();
    const p = await db.run(
      `INSERT INTO purchases (supplier_id, ref_no, purchase_date, total, amount_paid, status, notes, due_date, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'received', ?, ?, ?, ?)`,
      [input.supplierId ?? null, cleanText(input.refNo), date, total, paid, cleanText(input.notes), total > paid ? dueDate : null, input.createdBy ?? null, now],
    );
    const purchaseId = p.lastInsertRowId;

    for (const l of lines) {
      await db.run(
        'INSERT INTO purchase_items (purchase_id, variant_id, item_name, qty, unit_cost, line_total) VALUES (?, ?, ?, ?, ?, ?)',
        [purchaseId, l.item.variantId, l.item.displayName, l.qty, l.unitCost, l.qty * l.unitCost],
      );
      const before = await db.first<{ stock_qty: number; cost_price: number }>('SELECT stock_qty, cost_price FROM variants WHERE id = ?', [l.item.variantId]);
      const newCost = blendedCost(Math.max(0, before!.stock_qty), before!.cost_price, l.qty, l.unitCost, costMethod);
      await recordMovement(db, {
        variantId: l.item.variantId,
        qtyChange: l.qty,
        type: 'purchase',
        refType: 'purchase',
        refId: purchaseId,
        unitCost: l.unitCost,
        reason: input.refNo ? `Purchase ${input.refNo}` : `Purchase #${purchaseId}`,
      });
      await db.run('UPDATE variants SET cost_price = ?, selling_price = COALESCE(?, selling_price), updated_at = ? WHERE id = ?', [
        newCost,
        l.newPrice ?? null,
        now,
        l.item.variantId,
      ]);
    }
    for (const pay of payments) {
      await db.run(
        `INSERT INTO supplier_payments (purchase_id, supplier_id, kind, method, amount, reference, created_by, created_at)
         VALUES (?, ?, 'payment', ?, ?, ?, ?, ?)`,
        [purchaseId, input.supplierId ?? null, pay.method, pay.amount, pay.reference, input.createdBy ?? null, now],
      );
    }
    return { purchaseId, total, balance: total - paid };
  });
}

function mapPurchase(r: any): Purchase {
  return {
    id: r.id,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name ?? null,
    refNo: r.ref_no,
    purchaseDate: r.purchase_date,
    total: r.total,
    amountPaid: r.amount_paid,
    balance: r.status === 'voided' ? 0 : r.total - r.amount_paid,
    status: r.status,
    voidReason: r.void_reason,
    notes: r.notes,
    dueDate: r.due_date,
    createdAt: r.created_at,
  };
}

export async function getPurchase(db: Db, id: number): Promise<PurchaseDetail | null> {
  const r = await db.first<any>(
    'SELECT p.*, s.name AS supplier_name FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = ?',
    [id],
  );
  if (!r) return null;
  const items = await db.all<any>('SELECT * FROM purchase_items WHERE purchase_id = ? ORDER BY id', [id]);
  const pays = await db.all<any>('SELECT * FROM supplier_payments WHERE purchase_id = ? ORDER BY created_at, id', [id]);
  return {
    ...mapPurchase(r),
    items: items.map((i) => ({ id: i.id, variantId: i.variant_id, itemName: i.item_name, qty: i.qty, unitCost: i.unit_cost, lineTotal: i.line_total })),
    payments: pays.map((p) => ({ id: p.id, kind: p.kind, method: p.method, amount: p.amount, reference: p.reference, note: p.note, createdAt: p.created_at })),
  };
}

export async function listPurchases(
  db: Db,
  opts: { from?: string; to?: string; supplierId?: number; onlyOwing?: boolean; status?: 'received' | 'voided'; limit?: number } = {},
): Promise<Purchase[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.from) { where.push('p.purchase_date >= ?'); params.push(opts.from); }
  if (opts.to) { where.push('p.purchase_date <= ?'); params.push(opts.to); }
  if (opts.supplierId) { where.push('p.supplier_id = ?'); params.push(opts.supplierId); }
  if (opts.status) { where.push('p.status = ?'); params.push(opts.status); }
  if (opts.onlyOwing) where.push("p.status = 'received' AND p.total - p.amount_paid > 0");
  const rows = await db.all<any>(
    `SELECT p.*, s.name AS supplier_name FROM purchases p LEFT JOIN suppliers s ON s.id = p.supplier_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY p.purchase_date DESC, p.id DESC LIMIT ?`,
    [...params, opts.limit ?? 200],
  );
  return rows.map(mapPurchase);
}

/** What you currently owe one supplier. */
export async function supplierBalance(db: Db, supplierId: number): Promise<number> {
  const r = await db.first<{ b: number }>(
    "SELECT COALESCE(SUM(total - amount_paid), 0) AS b FROM purchases WHERE supplier_id = ? AND status = 'received'",
    [supplierId],
  );
  return r?.b ?? 0;
}

export async function listSupplierBalances(db: Db): Promise<{ supplierId: number; name: string; balance: number; purchaseCount: number; totalBought: number }[]> {
  const rows = await db.all<any>(
    `SELECT s.id, s.name,
            COALESCE(SUM(CASE WHEN p.status = 'received' THEN p.total - p.amount_paid END), 0) AS balance,
            COUNT(CASE WHEN p.status = 'received' THEN 1 END) AS purchase_count,
            COALESCE(SUM(CASE WHEN p.status = 'received' THEN p.total END), 0) AS total_bought
       FROM suppliers s LEFT JOIN purchases p ON p.supplier_id = s.id
      WHERE s.active = 1 GROUP BY s.id ORDER BY balance DESC, s.name COLLATE NOCASE`,
  );
  return rows.map((r) => ({ supplierId: r.id, name: r.name, balance: r.balance, purchaseCount: r.purchase_count, totalBought: r.total_bought }));
}

/** Pay a supplier what you owe, oldest purchases first (or one chosen purchase). */
export async function paySupplier(
  db: Db,
  input: { supplierId: number; amount: number; method: PaymentMethod; reference?: string | null; note?: string | null; purchaseId?: number; createdBy?: number | null },
): Promise<{ applied: { purchaseId: number; amount: number }[]; remainingBalance: number }> {
  const amount = requirePositiveInt(input.amount, 'Payment amount');
  const method = assertMethod(input.method);
  return db.transaction(async () => {
    const s = await db.first('SELECT id FROM suppliers WHERE id = ?', [input.supplierId]);
    if (!s) throw new NotFoundError('Supplier');
    const open = await db.all<{ id: number; owing: number }>(
      `SELECT id, total - amount_paid AS owing FROM purchases
        WHERE supplier_id = ? AND status = 'received' AND total - amount_paid > 0 ${input.purchaseId ? 'AND id = ?' : ''}
        ORDER BY purchase_date, id`,
      input.purchaseId ? [input.supplierId, input.purchaseId] : [input.supplierId],
    );
    const owed = open.reduce((s, o) => s + o.owing, 0);
    if (owed === 0) throw new ValidationError('You do not owe this supplier anything');
    if (amount > owed) throw new ValidationError(`You only owe ${formatAmount(owed)}. Enter that amount or less.`);
    const now = nowStamp();
    const applied: { purchaseId: number; amount: number }[] = [];
    let left = amount;
    for (const p of open) {
      if (left === 0) break;
      const part = Math.min(left, p.owing);
      await db.run(
        `INSERT INTO supplier_payments (purchase_id, supplier_id, kind, method, amount, reference, note, created_by, created_at)
         VALUES (?, ?, 'payment', ?, ?, ?, ?, ?, ?)`,
        [p.id, input.supplierId, method, part, cleanText(input.reference), cleanText(input.note), input.createdBy ?? null, now],
      );
      await db.run('UPDATE purchases SET amount_paid = amount_paid + ? WHERE id = ?', [part, p.id]);
      applied.push({ purchaseId: p.id, amount: part });
      left -= part;
    }
    return { applied, remainingBalance: owed - amount };
  });
}

/**
 * Cancel a purchase (entered by mistake). Stock is taken back out, so it only
 * works while that stock is still on the shelf. Money paid is recorded as refunded.
 */
export async function voidPurchase(db: Db, input: { purchaseId: number; reason: string; createdBy?: number | null }): Promise<void> {
  const reason = cleanText(input.reason);
  if (!reason) throw new ValidationError('Please give a reason for cancelling the purchase');
  await db.transaction(async () => {
    const p = await db.first<any>('SELECT * FROM purchases WHERE id = ?', [input.purchaseId]);
    if (!p) throw new NotFoundError('Purchase');
    if (p.status === 'voided') throw new ValidationError('This purchase is already cancelled');
    const items = await db.all<any>('SELECT * FROM purchase_items WHERE purchase_id = ?', [input.purchaseId]);
    for (const it of items) {
      await recordMovement(db, {
        variantId: it.variant_id,
        qtyChange: -it.qty,
        type: 'purchase_void',
        refType: 'purchase',
        refId: input.purchaseId,
        unitCost: it.unit_cost,
        reason: `Cancelled purchase #${input.purchaseId}`,
      });
    }
    const now = nowStamp();
    const byMethod = await db.all<{ method: string; net: number }>(
      'SELECT method, SUM(amount) AS net FROM supplier_payments WHERE purchase_id = ? GROUP BY method HAVING SUM(amount) > 0',
      [input.purchaseId],
    );
    for (const m of byMethod) {
      await db.run(
        `INSERT INTO supplier_payments (purchase_id, supplier_id, kind, method, amount, note, created_by, created_at)
         VALUES (?, ?, 'void_refund', ?, ?, ?, ?, ?)`,
        [input.purchaseId, p.supplier_id, m.method, -m.net, 'Purchase cancelled', input.createdBy ?? null, now],
      );
    }
    await db.run("UPDATE purchases SET status = 'voided', void_reason = ?, amount_paid = 0 WHERE id = ?", [reason, input.purchaseId]);
  });
}
