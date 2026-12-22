import { Db } from '../db/types';
import { nowStamp } from '../utils/time';
import { formatAmount } from '../utils/money';
import { getBusinessProfile, getNumberSetting, getSetting, setSetting } from './settings';
import { getSellable } from './catalog';
import { recordMovement } from './stock';
import { discountForCode, loyaltyFor } from './promos';
import { claimMpesaReceipt, releaseMpesaReceipts } from './mpesaReceipts';
import { NotFoundError, ValidationError, cleanText, requireNonNegativeInt, requirePositiveInt } from './errors';

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export type PaymentMethod = 'cash' | 'mpesa' | 'card' | 'bank' | 'other';

export const PAYMENT_METHODS: { id: PaymentMethod; label: string }[] = [
  { id: 'cash', label: 'Cash' },
  { id: 'mpesa', label: 'M-Pesa' },
  { id: 'card', label: 'Card' },
  { id: 'bank', label: 'Bank transfer' },
  { id: 'other', label: 'Other' },
];

export function paymentLabel(method: string): string {
  return PAYMENT_METHODS.find((m) => m.id === method)?.label ?? method;
}

function assertMethod(method: string): PaymentMethod {
  if (!PAYMENT_METHODS.some((m) => m.id === method)) throw new ValidationError(`Unknown payment method "${method}"`);
  return method as PaymentMethod;
}

export interface SaleItemInput {
  variantId: number;
  qty: number;
  /** Override the catalogue price (haggling). Minor units per unit. */
  unitPrice?: number;
  /** Total discount on this line, minor units. */
  discount?: number;
}

export interface PaymentInput {
  method: PaymentMethod;
  amount: number;
  reference?: string | null;
}

export interface SaleInput {
  customerId?: number | null;
  items: SaleItemInput[];
  /** Discount on the whole sale, minor units. */
  discount?: number;
  /** Money received now. If less than the total, the rest is credit (needs a customer). */
  payments: PaymentInput[];
  notes?: string | null;
  /** Expected date of payment for any credit balance, 'YYYY-MM-DD'. */
  dueDate?: string | null;
  createdBy?: number | null;
  /** A discount code to apply on top of any manual discount. */
  discountCode?: string | null;
  /** Loyalty points the customer is spending on this sale. */
  redeemPoints?: number;
  /** Customer order being collected: its deposits count toward this sale. */
  orderId?: number | null;
}

export interface SaleItem {
  id: number;
  variantId: number;
  productName: string;
  variantName: string;
  displayName: string;
  qty: number;
  unitPrice: number;
  unitCost: number;
  discount: number;
  lineTotal: number;
  returnedQty: number;
}

export interface Payment {
  id: number;
  saleId: number | null;
  customerId: number | null;
  kind: 'sale_payment' | 'debt_payment' | 'refund' | 'void_refund' | 'deposit' | 'deposit_refund';
  method: PaymentMethod;
  amount: number;
  reference: string | null;
  note: string | null;
  createdAt: string;
}

export interface SaleReturn {
  id: number;
  saleId: number;
  total: number;
  refunded: number;
  reason: string | null;
  createdAt: string;
  items: { saleItemId: number; variantId: number; displayName: string; qty: number; amount: number; restocked: boolean }[];
}

export interface Sale {
  id: number;
  receiptNo: string;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  amountPaid: number;
  returnedTotal: number;
  /** What the customer still owes on this sale. */
  balance: number;
  status: 'completed' | 'voided';
  voidReason: string | null;
  voidedAt: string | null;
  notes: string | null;
  dueDate: string | null;
  createdBy: number | null;
  createdAt: string;
  /** KRA eTIMS invoice number, once one has been issued. */
  etimsNo: string | null;
}

export interface SaleDetail extends Sale {
  items: SaleItem[];
  payments: Payment[];
  returns: SaleReturn[];
}

/* ------------------------------------------------------------------ */
/* Creating a sale                                                    */
/* ------------------------------------------------------------------ */

async function nextReceiptNo(db: Db): Promise<string> {
  const prefix = (await getSetting(db, 'receipt_prefix')) ?? 'R';
  const n = await getNumberSetting(db, 'next_receipt_no', 1);
  await setSetting(db, 'next_receipt_no', String(n + 1));
  return `${prefix}${String(n).padStart(5, '0')}`;
}

/** VAT contained in a VAT-inclusive total. */
export function vatIncluded(total: number, ratePercent: number): number {
  if (ratePercent <= 0) return 0;
  return Math.round((total * ratePercent) / (100 + ratePercent));
}

export async function customerBalance(db: Db, customerId: number): Promise<number> {
  const r = await db.first<{ b: number }>(
    `SELECT COALESCE(SUM(total - returned_total - amount_paid), 0) AS b
       FROM sales WHERE customer_id = ? AND status = 'completed'`,
    [customerId],
  );
  return r?.b ?? 0;
}

export async function createSale(db: Db, input: SaleInput): Promise<{ saleId: number; receiptNo: string; total: number; balance: number }> {
  if (!input.items || input.items.length === 0) throw new ValidationError('Add at least one item to the sale');
  const payments = (input.payments ?? []).map((p) => ({
    method: assertMethod(p.method),
    amount: requirePositiveInt(p.amount, 'Payment amount'),
    reference: cleanText(p.reference),
  }));
  const saleDiscount = requireNonNegativeInt(input.discount ?? 0, 'Discount');
  const dueDate = cleanText(input.dueDate);
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new ValidationError('Due date must be a valid date');

  return db.transaction(async () => {
    // 1. Price every line from the live catalogue.
    const lines: {
      variantId: number; productName: string; variantName: string; qty: number;
      unitPrice: number; unitCost: number; discount: number; lineTotal: number;
    }[] = [];
    for (const it of input.items) {
      const qty = requirePositiveInt(it.qty, 'Quantity');
      const item = await getSellable(db, it.variantId);
      if (!item) throw new NotFoundError('Item');
      const active = await db.first<{ a: number }>(
        'SELECT (v.active AND p.active) AS a FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?',
        [it.variantId],
      );
      if (!active?.a) throw new ValidationError(`${item.displayName} is no longer for sale`);
      const unitPrice = it.unitPrice === undefined ? item.sellingPrice : requireNonNegativeInt(it.unitPrice, 'Price');
      const gross = unitPrice * qty;
      const discount = requireNonNegativeInt(it.discount ?? 0, 'Discount');
      if (discount > gross) throw new ValidationError(`Discount on ${item.displayName} is more than its price`);
      lines.push({
        variantId: item.variantId,
        productName: item.productName,
        variantName: item.variantName,
        qty,
        unitPrice,
        unitCost: item.costPrice,
        discount,
        lineTotal: gross - discount,
      });
    }

    const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
    if (saleDiscount > subtotal) throw new ValidationError('Discount cannot be more than the sale total');

    // Discount codes and loyalty points come off what is left after the manual discount.
    let discount = saleDiscount;
    const code = cleanText(input.discountCode);
    if (code) discount += await discountForCode(db, code, subtotal - discount);
    const points = requireNonNegativeInt(input.redeemPoints ?? 0, 'Points');
    if (points > 0) {
      if (!input.customerId) throw new ValidationError('Choose the customer whose points are being used');
      const loyalty = await loyaltyFor(db, input.customerId);
      if (!loyalty.enabled) throw new ValidationError('Loyalty points are switched off');
      if (points > loyalty.points) throw new ValidationError(`The customer only has ${loyalty.points} points`);
      const worth = points * loyalty.pointValue;
      if (worth > subtotal - discount) throw new ValidationError('Those points are worth more than the sale');
      discount += worth;
    }
    const total = subtotal - discount;

    // 2. Payments and credit.
    let deposit = 0;
    if (input.orderId) {
      const d = await db.first<{ t: number }>(
        'SELECT COALESCE(SUM(amount), 0) AS t FROM payments WHERE order_id = ? AND sale_id IS NULL',
        [input.orderId],
      );
      deposit = d?.t ?? 0;
    }
    const paidNow = payments.reduce((s, p) => s + p.amount, 0);
    const paid = paidNow + deposit;
    if (paid > total) throw new ValidationError('Payments add up to more than the sale total');
    const balance = total - paid;
    if (input.customerId) {
      const c = await db.first<{ id: number; credit_limit: number; active: number }>(
        'SELECT id, credit_limit, active FROM customers WHERE id = ?',
        [input.customerId],
      );
      if (!c) throw new NotFoundError('Customer');
      if (balance > 0 && c.credit_limit > 0) {
        const existing = await customerBalance(db, c.id);
        if (existing + balance > c.credit_limit) {
          throw new ValidationError('This would take the customer over their credit limit');
        }
      }
    } else if (balance > 0) {
      throw new ValidationError('Choose a customer to sell on credit, or take the full payment');
    }

    // 3. Save the sale.
    const profile = await getBusinessProfile(db);
    const tax = profile.vatEnabled ? vatIncluded(total, profile.vatRate) : 0;
    const now = nowStamp();
    const receiptNo = await nextReceiptNo(db);
    const sale = await db.run(
      `INSERT INTO sales (receipt_no, customer_id, subtotal, discount, tax, total, amount_paid, returned_total, status,
                          notes, due_date, created_by, created_at, discount_code, points_redeemed)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'completed', ?, ?, ?, ?, ?, ?)`,
      [receiptNo, input.customerId ?? null, subtotal, discount, tax, total, paid, cleanText(input.notes), balance > 0 ? dueDate : null, input.createdBy ?? null, now, code ? code.toUpperCase() : null, points],
    );
    const saleId = sale.lastInsertRowId;

    for (const l of lines) {
      await db.run(
        `INSERT INTO sale_items (sale_id, variant_id, product_name, variant_name, qty, unit_price, unit_cost, discount, line_total, returned_qty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        [saleId, l.variantId, l.productName, l.variantName, l.qty, l.unitPrice, l.unitCost, l.discount, l.lineTotal],
      );
      await recordMovement(db, {
        variantId: l.variantId,
        qtyChange: -l.qty,
        type: 'sale',
        refType: 'sale',
        refId: saleId,
        unitCost: l.unitCost,
        reason: receiptNo,
      });
    }
    for (const p of payments) {
      if (p.method === 'mpesa') p.reference = await claimMpesaReceipt(db, p.reference, saleId);
      await db.run(
        `INSERT INTO payments (sale_id, customer_id, kind, method, amount, reference, created_by, created_at)
         VALUES (?, ?, 'sale_payment', ?, ?, ?, ?, ?)`,
        [saleId, input.customerId ?? null, p.method, p.amount, p.reference, input.createdBy ?? null, now],
      );
    }
    if (input.orderId) {
      await db.run('UPDATE payments SET sale_id = ? WHERE order_id = ? AND sale_id IS NULL', [saleId, input.orderId]);
    }
    return { saleId, receiptNo, total, balance };
  });
}

/* ------------------------------------------------------------------ */
/* Reading sales                                                      */
/* ------------------------------------------------------------------ */

const SALE_SELECT = `
  SELECT s.*, c.name AS customer_name, c.phone AS customer_phone
    FROM sales s LEFT JOIN customers c ON c.id = s.customer_id`;

function mapSale(r: any): Sale {
  return {
    id: r.id,
    receiptNo: r.receipt_no,
    customerId: r.customer_id,
    customerName: r.customer_name ?? null,
    customerPhone: r.customer_phone ?? null,
    subtotal: r.subtotal,
    discount: r.discount,
    tax: r.tax,
    total: r.total,
    amountPaid: r.amount_paid,
    returnedTotal: r.returned_total,
    balance: r.status === 'voided' ? 0 : r.total - r.returned_total - r.amount_paid,
    status: r.status,
    voidReason: r.void_reason,
    voidedAt: r.voided_at,
    notes: r.notes,
    dueDate: r.due_date,
    createdBy: r.created_by,
    createdAt: r.created_at,
    etimsNo: r.etims_no ?? null,
  };
}

function mapPayment(r: any): Payment {
  return {
    id: r.id,
    saleId: r.sale_id,
    customerId: r.customer_id,
    kind: r.kind,
    method: r.method,
    amount: r.amount,
    reference: r.reference,
    note: r.note,
    createdAt: r.created_at,
  };
}

export async function getSale(db: Db, id: number): Promise<SaleDetail | null> {
  const r = await db.first<any>(`${SALE_SELECT} WHERE s.id = ?`, [id]);
  if (!r) return null;
  const items = await db.all<any>('SELECT * FROM sale_items WHERE sale_id = ? ORDER BY id', [id]);
  const pays = await db.all<any>('SELECT * FROM payments WHERE sale_id = ? ORDER BY created_at, id', [id]);
  const rets = await db.all<any>('SELECT * FROM sale_returns WHERE sale_id = ? ORDER BY created_at, id', [id]);
  const mappedItems: SaleItem[] = items.map((i) => ({
    id: i.id,
    variantId: i.variant_id,
    productName: i.product_name,
    variantName: i.variant_name,
    displayName: i.variant_name ? `${i.product_name} - ${i.variant_name}` : i.product_name,
    qty: i.qty,
    unitPrice: i.unit_price,
    unitCost: i.unit_cost,
    discount: i.discount,
    lineTotal: i.line_total,
    returnedQty: i.returned_qty,
  }));
  const returns: SaleReturn[] = [];
  for (const ret of rets) {
    const ri = await db.all<any>('SELECT * FROM sale_return_items WHERE return_id = ? ORDER BY id', [ret.id]);
    returns.push({
      id: ret.id,
      saleId: ret.sale_id,
      total: ret.total,
      refunded: ret.refunded,
      reason: ret.reason,
      createdAt: ret.created_at,
      items: ri.map((x) => ({
        saleItemId: x.sale_item_id,
        variantId: x.variant_id,
        displayName: mappedItems.find((m) => m.id === x.sale_item_id)?.displayName ?? 'Item',
        qty: x.qty,
        amount: x.amount,
        restocked: !!x.restocked,
      })),
    });
  }
  return { ...mapSale(r), items: mappedItems, payments: pays.map(mapPayment), returns };
}

export async function getSaleByReceipt(db: Db, receiptNo: string): Promise<SaleDetail | null> {
  const r = await db.first<{ id: number }>('SELECT id FROM sales WHERE receipt_no = ? COLLATE NOCASE', [receiptNo.trim()]);
  return r ? getSale(db, r.id) : null;
}

export interface ListSalesOptions {
  /** 'YYYY-MM-DD', inclusive. */
  from?: string;
  to?: string;
  customerId?: number;
  status?: 'completed' | 'voided';
  onlyOwing?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

export interface SaleSummary extends Sale {
  itemCount: number;
}

export async function listSales(db: Db, opts: ListSalesOptions = {}): Promise<SaleSummary[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (opts.from) { where.push('substr(s.created_at, 1, 10) >= ?'); params.push(opts.from); }
  if (opts.to) { where.push('substr(s.created_at, 1, 10) <= ?'); params.push(opts.to); }
  if (opts.customerId) { where.push('s.customer_id = ?'); params.push(opts.customerId); }
  if (opts.status) { where.push('s.status = ?'); params.push(opts.status); }
  if (opts.onlyOwing) where.push("s.status = 'completed' AND s.total - s.returned_total - s.amount_paid > 0");
  if (opts.search && opts.search.trim()) {
    const t = `%${opts.search.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
    where.push(`(s.receipt_no LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\')`);
    params.push(t, t, t);
  }
  const rows = await db.all<any>(
    `SELECT s.*, c.name AS customer_name, c.phone AS customer_phone,
            (SELECT COALESCE(SUM(qty), 0) FROM sale_items i WHERE i.sale_id = s.id) AS item_count
       FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      ORDER BY s.created_at DESC, s.id DESC LIMIT ? OFFSET ?`,
    [...params, opts.limit ?? 200, opts.offset ?? 0],
  );
  return rows.map((r) => ({ ...mapSale(r), itemCount: r.item_count }));
}

/* ------------------------------------------------------------------ */
/* Customer payments on credit                                        */
/* ------------------------------------------------------------------ */

export interface DebtPaymentInput {
  customerId: number;
  amount: number;
  method: PaymentMethod;
  reference?: string | null;
  note?: string | null;
  /** Pay down one specific sale instead of the oldest first. */
  saleId?: number;
  createdBy?: number | null;
}

/**
 * Record money a customer pays toward what they owe. It is applied to their
 * oldest unpaid sales first (or to one chosen sale).
 */
export async function receiveCustomerPayment(
  db: Db,
  input: DebtPaymentInput,
): Promise<{ applied: { saleId: number; receiptNo: string; amount: number }[]; remainingBalance: number }> {
  const amount = requirePositiveInt(input.amount, 'Payment amount');
  const method = assertMethod(input.method);
  return db.transaction(async () => {
    const c = await db.first('SELECT id FROM customers WHERE id = ?', [input.customerId]);
    if (!c) throw new NotFoundError('Customer');
    const open = await db.all<{ id: number; receipt_no: string; owing: number }>(
      `SELECT id, receipt_no, total - returned_total - amount_paid AS owing
         FROM sales
        WHERE customer_id = ? AND status = 'completed' AND total - returned_total - amount_paid > 0
          ${input.saleId ? 'AND id = ?' : ''}
        ORDER BY created_at, id`,
      input.saleId ? [input.customerId, input.saleId] : [input.customerId],
    );
    const owed = open.reduce((s, o) => s + o.owing, 0);
    const reference =
      method === 'mpesa' ? await claimMpesaReceipt(db, cleanText(input.reference), open[0]?.id ?? null) : cleanText(input.reference);
    if (owed === 0) throw new ValidationError('This customer does not owe anything');
    if (amount > owed) throw new ValidationError(`The customer only owes ${formatAmount(owed)}. Enter that amount or less.`);

    const now = nowStamp();
    const applied: { saleId: number; receiptNo: string; amount: number }[] = [];
    let left = amount;
    for (const s of open) {
      if (left === 0) break;
      const part = Math.min(left, s.owing);
      await db.run(
        `INSERT INTO payments (sale_id, customer_id, kind, method, amount, reference, note, created_by, created_at)
         VALUES (?, ?, 'debt_payment', ?, ?, ?, ?, ?, ?)`,
        [s.id, input.customerId, method, part, reference, cleanText(input.note), input.createdBy ?? null, now],
      );
      await db.run('UPDATE sales SET amount_paid = amount_paid + ? WHERE id = ?', [part, s.id]);
      applied.push({ saleId: s.id, receiptNo: s.receipt_no, amount: part });
      left -= part;
    }
    return { applied, remainingBalance: owed - amount };
  });
}

/* ------------------------------------------------------------------ */
/* Returns and voids                                                  */
/* ------------------------------------------------------------------ */

export interface ReturnInput {
  saleId: number;
  items: { saleItemId: number; qty: number }[];
  /** How any money owed back to the customer is paid out. */
  refundMethod?: PaymentMethod;
  reason?: string | null;
  /** Put the goods back on the shelf (default). Turn off for damaged returns. */
  restock?: boolean;
  createdBy?: number | null;
}

export async function recordReturn(
  db: Db,
  input: ReturnInput,
): Promise<{ returnId: number; value: number; refunded: number; creditedToBalance: number }> {
  if (!input.items || input.items.length === 0) throw new ValidationError('Choose what is being returned');
  const refundMethod = assertMethod(input.refundMethod ?? 'cash');
  const restock = input.restock ?? true;

  return db.transaction(async () => {
    const sale = await db.first<any>('SELECT * FROM sales WHERE id = ?', [input.saleId]);
    if (!sale) throw new NotFoundError('Sale');
    if (sale.status !== 'completed') throw new ValidationError('This sale was cancelled, so nothing can be returned');

    const saleItems = await db.all<any>('SELECT * FROM sale_items WHERE sale_id = ?', [input.saleId]);
    const wanted = new Map<number, number>();
    for (const it of input.items) {
      const q = requirePositiveInt(it.qty, 'Return quantity');
      wanted.set(it.saleItemId, (wanted.get(it.saleItemId) ?? 0) + q);
    }

    // Value of each returned line, shared proportionally if the whole sale had a discount.
    const ratioNum = sale.total;
    const ratioDen = sale.subtotal;
    const picks: { row: any; qty: number; amount: number }[] = [];
    for (const [itemId, qty] of wanted) {
      const row = saleItems.find((s: any) => s.id === itemId);
      if (!row) throw new ValidationError('That item is not part of this sale');
      const left = row.qty - row.returned_qty;
      if (qty > left) {
        const label = row.variant_name ? `${row.product_name} - ${row.variant_name}` : row.product_name;
        throw new ValidationError(`Only ${left} of ${label} can still be returned`);
      }
      const lineShare = ratioDen > 0 ? (row.line_total * qty * ratioNum) / (row.qty * ratioDen) : 0;
      picks.push({ row, qty, amount: Math.round(lineShare) });
    }

    let value = picks.reduce((s, p) => s + p.amount, 0);
    // If this return completes the sale, make sure the pennies add up exactly.
    const everythingBack = saleItems.every((s: any) => {
      const w = wanted.get(s.id) ?? 0;
      return s.returned_qty + w === s.qty;
    });
    if (everythingBack) {
      const exact = sale.total - sale.returned_total;
      const diff = exact - value;
      if (diff !== 0) {
        picks[picks.length - 1].amount += diff;
        value = exact;
      }
    }

    const now = nowStamp();
    const newReturned = sale.returned_total + value;
    const newBalance = sale.total - newReturned - sale.amount_paid; // negative => we owe the customer
    const refund = newBalance < 0 ? -newBalance : 0;
    const creditedToBalance = value - refund; // how much of the value just reduced their debt

    const ret = await db.run(
      'INSERT INTO sale_returns (sale_id, total, refunded, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [input.saleId, value, refund, cleanText(input.reason), input.createdBy ?? null, now],
    );
    for (const p of picks) {
      await db.run(
        'INSERT INTO sale_return_items (return_id, sale_item_id, variant_id, qty, amount, restocked) VALUES (?, ?, ?, ?, ?, ?)',
        [ret.lastInsertRowId, p.row.id, p.row.variant_id, p.qty, p.amount, restock ? 1 : 0],
      );
      await db.run('UPDATE sale_items SET returned_qty = returned_qty + ? WHERE id = ?', [p.qty, p.row.id]);
      if (restock) {
        await recordMovement(db, {
          variantId: p.row.variant_id,
          qtyChange: p.qty,
          type: 'return',
          refType: 'sale_return',
          refId: ret.lastInsertRowId,
          unitCost: p.row.unit_cost,
          reason: sale.receipt_no,
        });
      }
    }
    let amountPaid = sale.amount_paid;
    if (refund > 0) {
      await db.run(
        `INSERT INTO payments (sale_id, customer_id, kind, method, amount, note, created_by, created_at)
         VALUES (?, ?, 'refund', ?, ?, ?, ?, ?)`,
        [input.saleId, sale.customer_id, refundMethod, -refund, cleanText(input.reason), input.createdBy ?? null, now],
      );
      amountPaid -= refund;
    }
    await db.run('UPDATE sales SET returned_total = ?, amount_paid = ? WHERE id = ?', [newReturned, amountPaid, input.saleId]);
    return { returnId: ret.lastInsertRowId, value, refunded: refund, creditedToBalance };
  });
}

/**
 * Cancel a sale entirely: goods go back on the shelf and any money taken is
 * paid back (recorded, so the cash drawer still balances).
 * A sale that already has returns cannot be cancelled.
 */
export async function voidSale(db: Db, input: { saleId: number; reason: string; createdBy?: number | null }): Promise<void> {
  const reason = cleanText(input.reason);
  if (!reason) throw new ValidationError('Please give a reason for cancelling the sale');
  await db.transaction(async () => {
    const sale = await db.first<any>('SELECT * FROM sales WHERE id = ?', [input.saleId]);
    if (!sale) throw new NotFoundError('Sale');
    if (sale.status === 'voided') throw new ValidationError('This sale is already cancelled');
    const hasReturns = await db.first<{ n: number }>('SELECT COUNT(*) AS n FROM sale_returns WHERE sale_id = ?', [input.saleId]);
    if ((hasReturns?.n ?? 0) > 0) throw new ValidationError('This sale has returns, so it cannot be cancelled');

    const items = await db.all<any>('SELECT * FROM sale_items WHERE sale_id = ?', [input.saleId]);
    for (const it of items) {
      await recordMovement(db, {
        variantId: it.variant_id,
        qtyChange: it.qty,
        type: 'sale_void',
        refType: 'sale',
        refId: input.saleId,
        unitCost: it.unit_cost,
        reason: `Cancelled ${sale.receipt_no}`,
      });
    }
    const now = nowStamp();
    const byMethod = await db.all<{ method: string; net: number }>(
      'SELECT method, SUM(amount) AS net FROM payments WHERE sale_id = ? GROUP BY method HAVING SUM(amount) > 0',
      [input.saleId],
    );
    for (const m of byMethod) {
      await db.run(
        `INSERT INTO payments (sale_id, customer_id, kind, method, amount, note, created_by, created_at)
         VALUES (?, ?, 'void_refund', ?, ?, ?, ?, ?)`,
        [input.saleId, sale.customer_id, m.method, -m.net, `Cancelled ${sale.receipt_no}`, input.createdBy ?? null, now],
      );
    }
    await db.run(
      "UPDATE sales SET status = 'voided', void_reason = ?, voided_at = ?, amount_paid = 0 WHERE id = ?",
      [reason, now, input.saleId],
    );
    await releaseMpesaReceipts(db, input.saleId);
  });
}

/* ------------------------------------------------------------------ */
/* Customer statement                                                 */
/* ------------------------------------------------------------------ */

export interface StatementLine {
  date: string;
  type: 'sale' | 'payment' | 'return' | 'refund';
  description: string;
  /** Increases what the customer owes. */
  debit: number;
  /** Reduces what the customer owes. */
  credit: number;
  balance: number;
}

export interface CustomerStatement {
  customerId: number;
  openingBalance: number;
  lines: StatementLine[];
  closingBalance: number;
}

/**
 * Running account for one customer: sales add to the balance, payments and
 * returns reduce it. Cancelled sales (and their payments) are left out.
 */
export async function customerStatement(
  db: Db,
  customerId: number,
  range: { from?: string; to?: string } = {},
): Promise<CustomerStatement> {
  const events: { date: string; order: number; type: StatementLine['type']; description: string; debit: number; credit: number }[] = [];

  const sales = await db.all<any>(
    "SELECT id, receipt_no, total, created_at FROM sales WHERE customer_id = ? AND status = 'completed'",
    [customerId],
  );
  for (const s of sales) {
    events.push({ date: s.created_at, order: 0, type: 'sale', description: `Sale ${s.receipt_no}`, debit: s.total, credit: 0 });
  }
  const pays = await db.all<any>(
    `SELECT p.*, s.receipt_no FROM payments p JOIN sales s ON s.id = p.sale_id
      WHERE s.customer_id = ? AND s.status = 'completed' ORDER BY p.created_at, p.id`,
    [customerId],
  );
  for (const p of pays) {
    const isRefund = p.amount < 0;
    const methodLabel = paymentLabel(p.method);
    events.push({
      date: p.created_at,
      order: 1,
      type: isRefund ? 'refund' : 'payment',
      description: isRefund
        ? `Refund (${methodLabel}) for ${p.receipt_no}`
        : p.kind === 'sale_payment'
          ? `Paid at sale ${p.receipt_no} (${methodLabel})${p.reference ? ' ' + p.reference : ''}`
          : `Payment received (${methodLabel})${p.reference ? ' ' + p.reference : ''}`,
      debit: isRefund ? -p.amount : 0,
      credit: isRefund ? 0 : p.amount,
    });
  }
  const rets = await db.all<any>(
    `SELECT r.*, s.receipt_no FROM sale_returns r JOIN sales s ON s.id = r.sale_id
      WHERE s.customer_id = ? AND s.status = 'completed'`,
    [customerId],
  );
  for (const r of rets) {
    events.push({ date: r.created_at, order: 0, type: 'return', description: `Return against ${r.receipt_no}`, debit: 0, credit: r.total });
  }
  events.sort((a, b) => (a.date === b.date ? a.order - b.order : a.date < b.date ? -1 : 1));

  let balance = 0;
  const all: StatementLine[] = events.map((e) => {
    balance += e.debit - e.credit;
    return { date: e.date, type: e.type, description: e.description, debit: e.debit, credit: e.credit, balance };
  });
  const inRange = (d: string) => (!range.from || d.slice(0, 10) >= range.from) && (!range.to || d.slice(0, 10) <= range.to);
  const lines = all.filter((l) => inRange(l.date));
  const before = range.from ? all.filter((l) => l.date.slice(0, 10) < range.from!) : [];
  const openingBalance = before.length ? before[before.length - 1].balance : 0;
  const closingBalance = lines.length ? lines[lines.length - 1].balance : openingBalance;
  return { customerId, openingBalance, lines, closingBalance };
}
