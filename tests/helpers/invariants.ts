import { Db } from '../../src/db/types';

/**
 * Consistency rules that must hold after ANY sequence of operations.
 * Tests call this after each scenario so bookkeeping bugs cannot hide.
 */
export async function assertInvariants(db: Db): Promise<void> {
  // 1. Each variant's stock equals the sum of its movement history.
  const stock = await db.all<{ id: number; stock_qty: number; moved: number }>(
    `SELECT v.id, v.stock_qty, COALESCE((SELECT SUM(qty_change) FROM stock_movements m WHERE m.variant_id = v.id), 0) AS moved
       FROM variants v`,
  );
  for (const s of stock) {
    if (s.stock_qty !== s.moved) throw new Error(`Variant ${s.id}: stock_qty ${s.stock_qty} != movements ${s.moved}`);
  }

  // 2. Each sale's amount_paid equals its payments (voided sales net to zero).
  const sales = await db.all<{ id: number; amount_paid: number; paid: number; status: string; total: number; returned_total: number }>(
    `SELECT s.id, s.amount_paid, s.status, s.total, s.returned_total,
            COALESCE((SELECT SUM(amount) FROM payments p WHERE p.sale_id = s.id), 0) AS paid
       FROM sales s`,
  );
  for (const s of sales) {
    if (s.status === 'completed' && s.amount_paid !== s.paid) {
      throw new Error(`Sale ${s.id}: amount_paid ${s.amount_paid} != payments ${s.paid}`);
    }
    if (s.status === 'voided' && s.paid !== 0) throw new Error(`Voided sale ${s.id} still has net payments ${s.paid}`);
    if (s.status === 'completed' && s.total - s.returned_total - s.amount_paid < 0) {
      throw new Error(`Sale ${s.id} is overpaid`);
    }
    if (s.returned_total > s.total) throw new Error(`Sale ${s.id} has more returned than sold`);
  }

  // 3. Returned quantities never exceed sold quantities, and match return rows.
  const items = await db.all<{ id: number; qty: number; returned_qty: number; ret: number }>(
    `SELECT i.id, i.qty, i.returned_qty,
            COALESCE((SELECT SUM(qty) FROM sale_return_items r WHERE r.sale_item_id = i.id), 0) AS ret
       FROM sale_items i`,
  );
  for (const i of items) {
    if (i.returned_qty > i.qty) throw new Error(`Sale item ${i.id} returned more than sold`);
    if (i.returned_qty !== i.ret) throw new Error(`Sale item ${i.id} returned_qty mismatch`);
  }

  // 4. Sale returned_total equals the sum of its return records.
  const rets = await db.all<{ id: number; returned_total: number; r: number }>(
    `SELECT s.id, s.returned_total, COALESCE((SELECT SUM(total) FROM sale_returns x WHERE x.sale_id = s.id), 0) AS r FROM sales s`,
  );
  for (const r of rets) {
    if (r.returned_total !== r.r) throw new Error(`Sale ${r.id}: returned_total ${r.returned_total} != returns ${r.r}`);
  }

  // 5. Purchases: amount_paid equals supplier payments; voided purchases net to zero.
  const purchases = await db.all<{ id: number; amount_paid: number; paid: number; status: string; total: number }>(
    `SELECT p.id, p.amount_paid, p.status, p.total,
            COALESCE((SELECT SUM(amount) FROM supplier_payments x WHERE x.purchase_id = p.id), 0) AS paid
       FROM purchases p`,
  );
  for (const p of purchases) {
    if (p.status === 'received' && p.amount_paid !== p.paid) throw new Error(`Purchase ${p.id}: amount_paid ${p.amount_paid} != payments ${p.paid}`);
    if (p.status === 'voided' && p.paid !== 0) throw new Error(`Voided purchase ${p.id} still has net payments ${p.paid}`);
    if (p.status === 'received' && p.amount_paid > p.total) throw new Error(`Purchase ${p.id} is overpaid`);
  }
}
