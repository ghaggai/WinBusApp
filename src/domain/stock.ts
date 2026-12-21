import { Db } from '../db/types';
import { nowStamp } from '../utils/time';
import { getBoolSetting } from './settings';
import {
  InsufficientStockError,
  NotFoundError,
  ValidationError,
  cleanText,
  requirePositiveInt,
} from './errors';

export type MovementType =
  | 'opening' // stock entered when the item was first added
  | 'purchase' // received from a supplier
  | 'purchase_void' // a purchase was cancelled
  | 'sale'
  | 'sale_void' // a sale was cancelled, items back on the shelf
  | 'return' // customer returned an item
  | 'supplier_return' // sent back to supplier
  | 'restock' // manual: extra stock added
  | 'found'
  | 'correction'
  | 'damaged'
  | 'lost'
  | 'gift'
  | 'own_use'
  | 'stocktake'; // set to a counted quantity

export interface MovementInput {
  variantId: number;
  qtyChange: number;
  type: MovementType;
  reason?: string | null;
  refType?: string | null;
  refId?: number | null;
  unitCost?: number | null;
  /** Override the shop-wide "allow negative stock" setting. */
  allowNegative?: boolean;
}

export interface StockMovement {
  id: number;
  variantId: number;
  qtyChange: number;
  type: MovementType;
  reason: string | null;
  refType: string | null;
  refId: number | null;
  unitCost: number | null;
  createdAt: string;
}

/** The single place where stock changes. Updates the variant and writes the history row. */
export async function recordMovement(db: Db, m: MovementInput): Promise<{ movementId: number; newQty: number }> {
  if (!Number.isInteger(m.qtyChange) || m.qtyChange === 0) {
    throw new ValidationError('Quantity must be a whole number and not zero');
  }
  return db.transaction(async () => {
    const v = await db.first<{ stock_qty: number; name: string; product_name: string }>(
      `SELECT v.stock_qty, v.name, p.name AS product_name
         FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?`,
      [m.variantId],
    );
    if (!v) throw new NotFoundError('Item');
    const newQty = v.stock_qty + m.qtyChange;
    if (m.qtyChange < 0 && newQty < 0) {
      const allow = m.allowNegative ?? (await getBoolSetting(db, 'allow_negative_stock', false));
      if (!allow) {
        const label = v.name ? `${v.product_name} (${v.name})` : v.product_name;
        throw new InsufficientStockError(label, v.stock_qty, -m.qtyChange);
      }
    }
    const now = nowStamp();
    await db.run('UPDATE variants SET stock_qty = ?, updated_at = ? WHERE id = ?', [newQty, now, m.variantId]);
    const r = await db.run(
      `INSERT INTO stock_movements (variant_id, qty_change, type, reason, ref_type, ref_id, unit_cost, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [m.variantId, m.qtyChange, m.type, cleanText(m.reason), m.refType ?? null, m.refId ?? null, m.unitCost ?? null, now],
    );
    return { movementId: r.lastInsertRowId, newQty };
  });
}

export type ManualAdjustType = 'restock' | 'found' | 'damaged' | 'lost' | 'gift' | 'own_use' | 'correction';

const REMOVING: ManualAdjustType[] = ['damaged', 'lost', 'gift', 'own_use'];

export const ADJUST_TYPE_LABELS: Record<ManualAdjustType, string> = {
  restock: 'Added stock',
  found: 'Found / recounted up',
  damaged: 'Damaged',
  lost: 'Lost / stolen',
  gift: 'Given away / sample',
  own_use: 'Taken for own use',
  correction: 'Correction',
};

/**
 * Manual stock adjustment from the inventory screen.
 * `quantity` is always positive except for 'correction', which is signed.
 */
export async function adjustStock(
  db: Db,
  input: { variantId: number; type: ManualAdjustType; quantity: number; reason?: string | null; unitCost?: number | null },
): Promise<{ newQty: number }> {
  let change: number;
  if (input.type === 'correction') {
    if (!Number.isInteger(input.quantity) || input.quantity === 0) {
      throw new ValidationError('Correction must be a whole number and not zero');
    }
    change = input.quantity;
  } else {
    const q = requirePositiveInt(input.quantity, 'Quantity');
    change = REMOVING.includes(input.type) ? -q : q;
  }
  const { newQty } = await recordMovement(db, {
    variantId: input.variantId,
    qtyChange: change,
    type: input.type,
    reason: input.reason,
    unitCost: input.unitCost,
  });
  return { newQty };
}

/** Stocktake: set stock to the counted quantity, recording the difference. */
export async function setStockCount(
  db: Db,
  variantId: number,
  counted: number,
  reason?: string | null,
): Promise<{ difference: number; newQty: number }> {
  if (!Number.isInteger(counted) || counted < 0) {
    throw new ValidationError('Counted quantity must be a whole number, 0 or more');
  }
  return db.transaction(async () => {
    const v = await db.first<{ stock_qty: number }>('SELECT stock_qty FROM variants WHERE id = ?', [variantId]);
    if (!v) throw new NotFoundError('Item');
    const diff = counted - v.stock_qty;
    if (diff === 0) return { difference: 0, newQty: counted };
    await recordMovement(db, { variantId, qtyChange: diff, type: 'stocktake', reason: reason ?? 'Stock count' });
    return { difference: diff, newQty: counted };
  });
}

export async function listMovements(db: Db, variantId: number, limit = 100): Promise<StockMovement[]> {
  const rows = await db.all<any>(
    'SELECT * FROM stock_movements WHERE variant_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    [variantId, limit],
  );
  return rows.map(mapMovement);
}

export function mapMovement(r: any): StockMovement {
  return {
    id: r.id,
    variantId: r.variant_id,
    qtyChange: r.qty_change,
    type: r.type,
    reason: r.reason,
    refType: r.ref_type,
    refId: r.ref_id,
    unitCost: r.unit_cost,
    createdAt: r.created_at,
  };
}

export interface StockValuation {
  units: number;
  costValue: number;
  retailValue: number;
  potentialProfit: number;
}

/** Value of everything currently on the shelf (only positive stock counts). */
export async function stockValuation(db: Db): Promise<StockValuation> {
  const r = await db.first<{ units: number; cost: number; retail: number }>(
    `SELECT COALESCE(SUM(v.stock_qty), 0) AS units,
            COALESCE(SUM(v.stock_qty * v.cost_price), 0) AS cost,
            COALESCE(SUM(v.stock_qty * v.selling_price), 0) AS retail
       FROM variants v JOIN products p ON p.id = v.product_id
      WHERE v.active = 1 AND p.active = 1 AND v.stock_qty > 0`,
  );
  const cost = r?.cost ?? 0;
  const retail = r?.retail ?? 0;
  return { units: r?.units ?? 0, costValue: cost, retailValue: retail, potentialProfit: retail - cost };
}
