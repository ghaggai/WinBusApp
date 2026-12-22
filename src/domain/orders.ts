import { Db } from '../db/types';
import { nowStamp } from '../utils/time';
import { formatAmount } from '../utils/money';
import { createProduct, ensureCategory, setProductActive, getProduct } from './catalog';
import { claimMpesaReceipt } from './mpesaReceipts';
import { createSale, PaymentInput, PaymentMethod, PAYMENT_METHODS } from './sales';
import { getNumberSetting, setSetting } from './settings';
import { NotFoundError, ValidationError, cleanText, requireNonNegativeInt, requirePositiveInt } from './errors';

export type OrderStatus = 'open' | 'ready' | 'completed' | 'cancelled';

export interface Order {
  id: number;
  orderNo: string;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  description: string;
  variantId: number | null;
  qty: number;
  total: number;
  cost: number;
  deposited: number;
  balance: number;
  dueDate: string | null;
  status: OrderStatus;
  saleId: number | null;
  keptDeposit: number;
  notes: string | null;
  createdAt: string;
}

const SELECT = `
  SELECT o.*, c.name AS customer_name, c.phone AS customer_phone,
         COALESCE((SELECT SUM(amount) FROM payments p WHERE p.order_id = o.id), 0) AS deposited
    FROM orders o LEFT JOIN customers c ON c.id = o.customer_id`;

const map = (r: any): Order => ({
  id: r.id,
  orderNo: r.order_no,
  customerId: r.customer_id,
  customerName: r.customer_name,
  customerPhone: r.customer_phone,
  description: r.description,
  variantId: r.variant_id,
  qty: r.qty,
  total: r.total,
  cost: r.cost,
  deposited: r.deposited,
  balance: r.status === 'open' || r.status === 'ready' ? r.total - r.deposited : 0,
  dueDate: r.due_date,
  status: r.status,
  saleId: r.sale_id,
  keptDeposit: r.kept_deposit,
  notes: r.notes,
  createdAt: r.created_at,
});

export async function listOrders(db: Db, opts: { openOnly?: boolean; customerId?: number } = {}): Promise<Order[]> {
  const where: string[] = [];
  const params: number[] = [];
  if (opts.openOnly) where.push("o.status IN ('open', 'ready')");
  if (opts.customerId) { where.push('o.customer_id = ?'); params.push(opts.customerId); }
  const rows = await db.all<any>(
    `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY o.status IN ('completed', 'cancelled'), o.due_date IS NULL, o.due_date, o.id DESC LIMIT 300`,
    params,
  );
  return rows.map(map);
}

export async function getOrder(db: Db, id: number): Promise<Order | null> {
  const r = await db.first<any>(`${SELECT} WHERE o.id = ?`, [id]);
  return r ? map(r) : null;
}

function checkMethod(method: string): void {
  if (!PAYMENT_METHODS.some((m) => m.id === method)) throw new ValidationError('Choose how the money was paid');
}

export async function createOrder(
  db: Db,
  input: {
    customerId: number;
    description: string;
    total: number;
    cost?: number;
    variantId?: number | null;
    qty?: number;
    dueDate?: string | null;
    notes?: string | null;
    deposit?: PaymentInput | null;
    createdBy?: number | null;
  },
): Promise<number> {
  const description = cleanText(input.description);
  if (!description) throw new ValidationError('Describe what is being ordered');
  const total = requirePositiveInt(input.total, 'Price');
  const cost = requireNonNegativeInt(input.cost ?? 0, 'Cost');
  const qty = requirePositiveInt(input.qty ?? 1, 'Quantity');
  const due = cleanText(input.dueDate);
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) throw new ValidationError('Due date must look like 2027-01-31');
  return db.transaction(async () => {
    if (!(await db.first('SELECT id FROM customers WHERE id = ?', [input.customerId]))) throw new NotFoundError('Customer');
    const n = await getNumberSetting(db, 'next_order_no', 1);
    await setSetting(db, 'next_order_no', String(n + 1));
    const now = nowStamp();
    const r = await db.run(
      `INSERT INTO orders (order_no, customer_id, description, variant_id, qty, total, cost, due_date, status, notes, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
      [`O${String(n).padStart(4, '0')}`, input.customerId, description, input.variantId ?? null, qty, total, cost, due, cleanText(input.notes), input.createdBy ?? null, now, now],
    );
    if (input.deposit && input.deposit.amount > 0) await addDeposit(db, r.lastInsertRowId, input.deposit, input.createdBy);
    return r.lastInsertRowId;
  });
}

async function openOrder(db: Db, id: number): Promise<Order> {
  const o = await getOrder(db, id);
  if (!o) throw new NotFoundError('Order');
  if (o.status === 'completed' || o.status === 'cancelled') throw new ValidationError('This order is already closed');
  return o;
}

export async function addDeposit(db: Db, orderId: number, pay: PaymentInput, createdBy?: number | null): Promise<void> {
  const amount = requirePositiveInt(pay.amount, 'Deposit');
  checkMethod(pay.method);
  await db.transaction(async () => {
    const o = await openOrder(db, orderId);
    if (amount > o.balance) throw new ValidationError(`Only ${formatAmount(o.balance)} is left to pay on this order`);
    const reference = pay.method === 'mpesa' ? await claimMpesaReceipt(db, cleanText(pay.reference), null) : cleanText(pay.reference);
    await db.run(
      `INSERT INTO payments (order_id, customer_id, kind, method, amount, reference, note, created_by, created_at)
       VALUES (?, ?, 'deposit', ?, ?, ?, ?, ?, ?)`,
      [orderId, o.customerId, pay.method, amount, reference, `Deposit for ${o.orderNo}`, createdBy ?? null, nowStamp()],
    );
  });
}

export async function markOrderReady(db: Db, id: number): Promise<void> {
  await openOrder(db, id);
  await db.run("UPDATE orders SET status = 'ready', updated_at = ? WHERE id = ?", [nowStamp(), id]);
}

/** Cancel an order, paying the deposit back or keeping it. */
export async function cancelOrder(db: Db, id: number, opts: { refund: boolean; method?: PaymentMethod; createdBy?: number | null }): Promise<void> {
  await db.transaction(async () => {
    const o = await openOrder(db, id);
    const now = nowStamp();
    if (opts.refund && o.deposited > 0) {
      const method = opts.method ?? 'cash';
      checkMethod(method);
      await db.run(
        `INSERT INTO payments (order_id, customer_id, kind, method, amount, note, created_by, created_at)
         VALUES (?, ?, 'deposit_refund', ?, ?, ?, ?, ?)`,
        [id, o.customerId, method, -o.deposited, `Cancelled ${o.orderNo}`, opts.createdBy ?? null, now],
      );
    }
    await db.run("UPDATE orders SET status = 'cancelled', kept_deposit = ?, cancelled_at = ?, updated_at = ? WHERE id = ?", [
      opts.refund ? 0 : o.deposited, now, now, id,
    ]);
  });
}

/**
 * The customer collects the order: it becomes a sale, the deposit counts as
 * already paid, and `payments` is what they pay now (the rest is credit).
 */
export async function completeOrder(
  db: Db,
  id: number,
  input: { payments: PaymentInput[]; dueDate?: string | null; createdBy?: number | null },
): Promise<{ saleId: number; receiptNo: string }> {
  return db.transaction(async () => {
    const o = await openOrder(db, id);
    let variantId = o.variantId;
    let qty = o.qty;
    let customProductId: number | null = null;
    if (!variantId) {
      // A one-off custom item: give it a hidden catalogue entry so cost and profit are tracked.
      qty = 1;
      customProductId = await createProduct(db, {
        name: `${o.description} (${o.orderNo})`,
        categoryId: await ensureCategory(db, 'Custom orders'),
        variants: [{ costPrice: o.cost, sellingPrice: o.total, openingStock: 1 }],
      });
      variantId = (await getProduct(db, customProductId))!.variants[0].id;
    }
    // Split the agreed price over the units; any odd cents come off as a discount.
    const unitPrice = Math.ceil(o.total / qty);
    const sale = await createSale(db, {
      customerId: o.customerId,
      items: [{ variantId, qty, unitPrice }],
      discount: unitPrice * qty - o.total,
      payments: input.payments,
      dueDate: input.dueDate,
      orderId: id,
      createdBy: input.createdBy,
      notes: `Order ${o.orderNo}`,
    });
    await db.run(
      `UPDATE unclaimed_mpesa_receipts SET sale_id = ?
        WHERE sale_id IS NULL AND status = 'claimed'
          AND transaction_code IN (SELECT reference FROM payments WHERE order_id = ? AND method = 'mpesa' AND amount > 0)`,
      [sale.saleId, id],
    );
    if (customProductId) await setProductActive(db, customProductId, false);
    await db.run("UPDATE orders SET status = 'completed', sale_id = ?, updated_at = ? WHERE id = ?", [sale.saleId, nowStamp(), id]);
    return { saleId: sale.saleId, receiptNo: sale.receiptNo };
  });
}
