import { Db } from '../db/types';
import { nowStamp } from '../utils/time';
import { NotFoundError, ValidationError, cleanText, requireNonNegativeInt } from './errors';
import { recordMovement } from './stock';

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface Category {
  id: number;
  name: string;
  productCount: number;
}

export interface Variant {
  id: number;
  productId: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  costPrice: number;
  sellingPrice: number;
  stockQty: number;
  reorderLevel: number;
  active: boolean;
}

export interface Product {
  id: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  description: string | null;
  photoUri: string | null;
  active: boolean;
  variants: Variant[];
}

export interface ProductSummary {
  id: number;
  name: string;
  categoryId: number | null;
  categoryName: string | null;
  photoUri: string | null;
  active: boolean;
  variantCount: number;
  totalStock: number;
  minPrice: number;
  maxPrice: number;
  lowCount: number;
  outCount: number;
}

/** A sellable item: one variant plus its product's name/photo. Used by POS and pickers. */
export interface SellableItem {
  variantId: number;
  productId: number;
  productName: string;
  variantName: string;
  displayName: string;
  sku: string | null;
  barcode: string | null;
  photoUri: string | null;
  categoryName: string | null;
  costPrice: number;
  sellingPrice: number;
  stockQty: number;
  reorderLevel: number;
}

export interface VariantInput {
  /** Present when editing an existing variant. */
  id?: number;
  name?: string;
  sku?: string | null;
  barcode?: string | null;
  costPrice: number;
  sellingPrice: number;
  /** Stock on hand when first created (ignored for existing variants; use stock adjustments). */
  openingStock?: number;
  reorderLevel?: number;
}

export interface ProductInput {
  name: string;
  categoryId?: number | null;
  description?: string | null;
  photoUri?: string | null;
  variants: VariantInput[];
}

/* ------------------------------------------------------------------ */
/* Categories                                                         */
/* ------------------------------------------------------------------ */

export async function listCategories(db: Db): Promise<Category[]> {
  const rows = await db.all<any>(
    `SELECT c.id, c.name,
            (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.active = 1) AS product_count
       FROM categories c ORDER BY c.name COLLATE NOCASE`,
  );
  return rows.map((r) => ({ id: r.id, name: r.name, productCount: r.product_count }));
}

export async function addCategory(db: Db, name: string): Promise<number> {
  const n = cleanText(name);
  if (!n) throw new ValidationError('Category name is required');
  const existing = await db.first<{ id: number }>('SELECT id FROM categories WHERE name = ? COLLATE NOCASE', [n]);
  if (existing) throw new ValidationError(`Category "${n}" already exists`);
  const r = await db.run('INSERT INTO categories (name, created_at) VALUES (?, ?)', [n, nowStamp()]);
  return r.lastInsertRowId;
}

/** Find a category by name or create it (handy for quick entry). */
export async function ensureCategory(db: Db, name: string): Promise<number> {
  const n = cleanText(name);
  if (!n) throw new ValidationError('Category name is required');
  const existing = await db.first<{ id: number }>('SELECT id FROM categories WHERE name = ? COLLATE NOCASE', [n]);
  return existing ? existing.id : addCategory(db, n);
}

export async function renameCategory(db: Db, id: number, name: string): Promise<void> {
  const n = cleanText(name);
  if (!n) throw new ValidationError('Category name is required');
  const clash = await db.first('SELECT id FROM categories WHERE name = ? COLLATE NOCASE AND id <> ?', [n, id]);
  if (clash) throw new ValidationError(`Category "${n}" already exists`);
  const r = await db.run('UPDATE categories SET name = ? WHERE id = ?', [n, id]);
  if (r.changes === 0) throw new NotFoundError('Category');
}

/** Deleting a category keeps its products; they just become uncategorised. */
export async function deleteCategory(db: Db, id: number): Promise<void> {
  const r = await db.run('DELETE FROM categories WHERE id = ?', [id]);
  if (r.changes === 0) throw new NotFoundError('Category');
}

/* ------------------------------------------------------------------ */
/* Products                                                           */
/* ------------------------------------------------------------------ */

function mapVariant(r: any): Variant {
  return {
    id: r.id,
    productId: r.product_id,
    name: r.name,
    sku: r.sku,
    barcode: r.barcode,
    costPrice: r.cost_price,
    sellingPrice: r.selling_price,
    stockQty: r.stock_qty,
    reorderLevel: r.reorder_level,
    active: !!r.active,
  };
}

interface CleanVariant {
  id?: number;
  name: string;
  sku: string | null;
  barcode: string | null;
  costPrice: number;
  sellingPrice: number;
  openingStock: number;
  reorderLevel: number;
}

function cleanVariant(v: VariantInput, index: number, multiple: boolean): CleanVariant {
  const label = multiple ? `Variant ${index + 1}` : 'Item';
  const name = (v.name ?? '').trim();
  if (multiple && name === '') throw new ValidationError(`${label} needs a name (for example a colour or size)`);
  return {
    id: v.id,
    name,
    sku: cleanText(v.sku),
    barcode: cleanText(v.barcode),
    costPrice: requireNonNegativeInt(v.costPrice, `${label} cost price`),
    sellingPrice: requireNonNegativeInt(v.sellingPrice, `${label} selling price`),
    openingStock: requireNonNegativeInt(v.openingStock ?? 0, `${label} opening stock`),
    reorderLevel: requireNonNegativeInt(v.reorderLevel ?? 0, `${label} reorder level`),
  };
}

function validateProductInput(input: ProductInput): { name: string; variants: CleanVariant[] } {
  const name = cleanText(input.name);
  if (!name) throw new ValidationError('Product name is required');
  if (!input.variants || input.variants.length === 0) throw new ValidationError('A product needs at least one item');
  const multiple = input.variants.length > 1;
  const variants = input.variants.map((v, i) => cleanVariant(v, i, multiple));

  const names = new Set<string>();
  const skus = new Set<string>();
  const codes = new Set<string>();
  for (const v of variants) {
    const key = v.name.toLowerCase();
    if (names.has(key)) throw new ValidationError(`Two variants are both called "${v.name || 'default'}"`);
    names.add(key);
    if (v.sku) {
      if (skus.has(v.sku)) throw new ValidationError(`SKU "${v.sku}" is used twice`);
      skus.add(v.sku);
    }
    if (v.barcode) {
      if (codes.has(v.barcode)) throw new ValidationError(`Barcode "${v.barcode}" is used twice`);
      codes.add(v.barcode);
    }
  }
  return { name, variants };
}

/** `ignoreIds` are variants about to be retired in the same edit, whose codes become free. */
async function assertCodesFree(db: Db, variants: CleanVariant[], ignoreIds: number[] = []): Promise<void> {
  const skip = new Set(ignoreIds);
  for (const v of variants) {
    if (v.sku) {
      const hits = await db.all<{ id: number }>('SELECT id FROM variants WHERE sku = ? AND id <> ?', [v.sku, v.id ?? -1]);
      if (hits.some((h) => !skip.has(h.id))) throw new ValidationError(`SKU "${v.sku}" is already used by another item`);
    }
    if (v.barcode) {
      const hits = await db.all<{ id: number }>('SELECT id FROM variants WHERE barcode = ? AND id <> ?', [v.barcode, v.id ?? -1]);
      if (hits.some((h) => !skip.has(h.id))) throw new ValidationError(`Barcode "${v.barcode}" is already used by another item`);
    }
  }
}

export async function createProduct(db: Db, input: ProductInput): Promise<number> {
  const { name, variants } = validateProductInput(input);
  return db.transaction(async () => {
    await assertCodesFree(db, variants);
    if (input.categoryId) await assertCategoryExists(db, input.categoryId);
    const now = nowStamp();
    const p = await db.run(
      `INSERT INTO products (name, category_id, description, photo_uri, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [name, input.categoryId ?? null, cleanText(input.description), cleanText(input.photoUri), now, now],
    );
    for (const v of variants) await insertVariant(db, p.lastInsertRowId, v);
    return p.lastInsertRowId;
  });
}

async function assertCategoryExists(db: Db, id: number) {
  const c = await db.first('SELECT id FROM categories WHERE id = ?', [id]);
  if (!c) throw new NotFoundError('Category');
}

async function insertVariant(db: Db, productId: number, v: CleanVariant): Promise<number> {
  const now = nowStamp();
  const r = await db.run(
    `INSERT INTO variants (product_id, name, sku, barcode, cost_price, selling_price, stock_qty, reorder_level, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)`,
    [productId, v.name, v.sku, v.barcode, v.costPrice, v.sellingPrice, v.reorderLevel, now, now],
  );
  if (v.openingStock > 0) {
    await recordMovement(db, {
      variantId: r.lastInsertRowId,
      qtyChange: v.openingStock,
      type: 'opening',
      reason: 'Opening stock',
      unitCost: v.costPrice,
    });
  }
  return r.lastInsertRowId;
}

/**
 * Update a product and its variants.
 * - Variants with an `id` are updated (stock is not touched; use stock adjustments).
 * - Variants without an `id` are added (with their opening stock).
 * - Existing variants left out of the list are retired: hidden from selling, history kept.
 */
export async function updateProduct(db: Db, productId: number, input: ProductInput): Promise<void> {
  const { name, variants } = validateProductInput(input);
  await db.transaction(async () => {
    const exists = await db.first('SELECT id FROM products WHERE id = ?', [productId]);
    if (!exists) throw new NotFoundError('Product');
    if (input.categoryId) await assertCategoryExists(db, input.categoryId);

    const current = await db.all<{ id: number }>('SELECT id FROM variants WHERE product_id = ? AND active = 1', [productId]);
    const currentIds = new Set(current.map((c) => c.id));
    for (const v of variants) {
      if (v.id !== undefined && !currentIds.has(v.id)) throw new NotFoundError('Variant');
    }
    const keepIds = new Set(variants.filter((v) => v.id !== undefined).map((v) => v.id as number));
    const retire = [...currentIds].filter((id) => !keepIds.has(id));
    await assertCodesFree(db, variants, retire);

    const now = nowStamp();
    await db.run(
      'UPDATE products SET name = ?, category_id = ?, description = ?, photo_uri = ?, updated_at = ? WHERE id = ?',
      [name, input.categoryId ?? null, cleanText(input.description), cleanText(input.photoUri), now, productId],
    );

    // Retire first so their SKU/barcode are freed for reuse by the updated list.
    for (const id of retire) {
      await db.run('UPDATE variants SET active = 0, sku = NULL, barcode = NULL, updated_at = ? WHERE id = ?', [now, id]);
    }
    for (const v of variants) {
      if (v.id !== undefined) {
        await db.run(
          `UPDATE variants SET name = ?, sku = ?, barcode = ?, cost_price = ?, selling_price = ?, reorder_level = ?, updated_at = ?
            WHERE id = ?`,
          [v.name, v.sku, v.barcode, v.costPrice, v.sellingPrice, v.reorderLevel, now, v.id],
        );
      } else {
        await insertVariant(db, productId, v);
      }
    }
  });
}

export async function getProduct(db: Db, id: number): Promise<Product | null> {
  const p = await db.first<any>(
    `SELECT p.*, c.name AS category_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?`,
    [id],
  );
  if (!p) return null;
  const vs = await db.all<any>('SELECT * FROM variants WHERE product_id = ? AND active = 1 ORDER BY id', [id]);
  return {
    id: p.id,
    name: p.name,
    categoryId: p.category_id,
    categoryName: p.category_name,
    description: p.description,
    photoUri: p.photo_uri,
    active: !!p.active,
    variants: vs.map(mapVariant),
  };
}

export async function setProductActive(db: Db, id: number, active: boolean): Promise<void> {
  const r = await db.run('UPDATE products SET active = ?, updated_at = ? WHERE id = ?', [active ? 1 : 0, nowStamp(), id]);
  if (r.changes === 0) throw new NotFoundError('Product');
}

/**
 * Delete a product permanently, but only if it has never been sold or bought.
 * Otherwise it should be archived (setProductActive false) so history stays intact.
 */
export async function deleteProduct(db: Db, id: number): Promise<'deleted' | 'archived'> {
  return db.transaction(async () => {
    const p = await db.first('SELECT id FROM products WHERE id = ?', [id]);
    if (!p) throw new NotFoundError('Product');
    const used = await db.first<{ n: number }>(
      `SELECT COUNT(*) AS n FROM stock_movements m JOIN variants v ON v.id = m.variant_id
        WHERE v.product_id = ? AND m.type NOT IN ('opening', 'restock', 'found', 'correction', 'stocktake')`,
      [id],
    );
    let referenced = (used?.n ?? 0) > 0;
    if (!referenced) {
      const tables = await db.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sale_items', 'purchase_items')",
      );
      for (const t of tables) {
        const hit = await db.first<{ n: number }>(
          `SELECT COUNT(*) AS n FROM ${t.name} x JOIN variants v ON v.id = x.variant_id WHERE v.product_id = ?`,
          [id],
        );
        if ((hit?.n ?? 0) > 0) referenced = true;
      }
    }
    if (referenced) {
      await setProductActive(db, id, false);
      return 'archived' as const;
    }
    await db.run('DELETE FROM products WHERE id = ?', [id]);
    return 'deleted' as const;
  });
}

/* ------------------------------------------------------------------ */
/* Listing and searching                                              */
/* ------------------------------------------------------------------ */

export interface ListProductsOptions {
  search?: string;
  categoryId?: number | null; // null = uncategorised only, undefined = all
  includeInactive?: boolean;
  onlyLowStock?: boolean;
  limit?: number;
  offset?: number;
}

function likeTerm(s: string): string {
  return `%${s.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
}

export async function listProducts(db: Db, opts: ListProductsOptions = {}): Promise<ProductSummary[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (!opts.includeInactive) where.push('p.active = 1');
  if (opts.categoryId === null) where.push('p.category_id IS NULL');
  else if (opts.categoryId !== undefined) {
    where.push('p.category_id = ?');
    params.push(opts.categoryId);
  }
  if (opts.search && opts.search.trim() !== '') {
    const t = likeTerm(opts.search);
    where.push(
      `(p.name LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR EXISTS (
          SELECT 1 FROM variants sv WHERE sv.product_id = p.id AND sv.active = 1 AND
            (sv.name LIKE ? ESCAPE '\\' OR sv.sku LIKE ? ESCAPE '\\' OR sv.barcode LIKE ? ESCAPE '\\')))`,
    );
    params.push(t, t, t, t, t);
  }
  const having = opts.onlyLowStock
    ? 'HAVING SUM(CASE WHEN v.stock_qty <= 0 OR (v.reorder_level > 0 AND v.stock_qty <= v.reorder_level) THEN 1 ELSE 0 END) > 0'
    : '';
  const rows = await db.all<any>(
    `SELECT p.id, p.name, p.category_id, c.name AS category_name, p.photo_uri, p.active,
            COUNT(v.id) AS variant_count,
            COALESCE(SUM(v.stock_qty), 0) AS total_stock,
            COALESCE(MIN(v.selling_price), 0) AS min_price,
            COALESCE(MAX(v.selling_price), 0) AS max_price,
            COALESCE(SUM(CASE WHEN v.reorder_level > 0 AND v.stock_qty <= v.reorder_level AND v.stock_qty > 0 THEN 1 ELSE 0 END), 0) AS low_count,
            COALESCE(SUM(CASE WHEN v.stock_qty <= 0 THEN 1 ELSE 0 END), 0) AS out_count
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       JOIN variants v ON v.product_id = p.id AND v.active = 1
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
      GROUP BY p.id
      ${having}
      ORDER BY p.name COLLATE NOCASE
      LIMIT ? OFFSET ?`,
    [...params, opts.limit ?? 1000, opts.offset ?? 0],
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    categoryId: r.category_id,
    categoryName: r.category_name,
    photoUri: r.photo_uri,
    active: !!r.active,
    variantCount: r.variant_count,
    totalStock: r.total_stock,
    minPrice: r.min_price,
    maxPrice: r.max_price,
    lowCount: r.low_count,
    outCount: r.out_count,
  }));
}

function mapSellable(r: any): SellableItem {
  return {
    variantId: r.variant_id,
    productId: r.product_id,
    productName: r.product_name,
    variantName: r.variant_name,
    displayName: r.variant_name ? `${r.product_name} - ${r.variant_name}` : r.product_name,
    sku: r.sku,
    barcode: r.barcode,
    photoUri: r.photo_uri,
    categoryName: r.category_name,
    costPrice: r.cost_price,
    sellingPrice: r.selling_price,
    stockQty: r.stock_qty,
    reorderLevel: r.reorder_level,
  };
}

const SELLABLE_SELECT = `
  SELECT v.id AS variant_id, p.id AS product_id, p.name AS product_name, v.name AS variant_name,
         v.sku, v.barcode, p.photo_uri, c.name AS category_name,
         v.cost_price, v.selling_price, v.stock_qty, v.reorder_level
    FROM variants v
    JOIN products p ON p.id = v.product_id
    LEFT JOIN categories c ON c.id = p.category_id`;

/** Search sellable items for the POS and purchase screens. */
export async function searchSellable(
  db: Db,
  opts: { search?: string; categoryId?: number | null; limit?: number; inStockOnly?: boolean } = {},
): Promise<SellableItem[]> {
  const where = ['v.active = 1', 'p.active = 1'];
  const params: (string | number)[] = [];
  if (opts.categoryId === null) where.push('p.category_id IS NULL');
  else if (opts.categoryId !== undefined) {
    where.push('p.category_id = ?');
    params.push(opts.categoryId);
  }
  if (opts.inStockOnly) where.push('v.stock_qty > 0');
  if (opts.search && opts.search.trim() !== '') {
    const t = likeTerm(opts.search);
    where.push(
      `(p.name LIKE ? ESCAPE '\\' OR v.name LIKE ? ESCAPE '\\' OR v.sku LIKE ? ESCAPE '\\' OR v.barcode LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')`,
    );
    params.push(t, t, t, t, t);
  }
  const rows = await db.all<any>(
    `${SELLABLE_SELECT} WHERE ${where.join(' AND ')} ORDER BY p.name COLLATE NOCASE, v.name COLLATE NOCASE LIMIT ?`,
    [...params, opts.limit ?? 200],
  );
  return rows.map(mapSellable);
}

export async function getSellable(db: Db, variantId: number): Promise<SellableItem | null> {
  const r = await db.first<any>(`${SELLABLE_SELECT} WHERE v.id = ?`, [variantId]);
  return r ? mapSellable(r) : null;
}

/** Exact lookup by scanned barcode or SKU. */
export async function findByCode(db: Db, code: string): Promise<SellableItem | null> {
  const c = code.trim();
  if (!c) return null;
  const r = await db.first<any>(
    `${SELLABLE_SELECT} WHERE v.active = 1 AND p.active = 1 AND (v.barcode = ? OR v.sku = ?) LIMIT 1`,
    [c, c],
  );
  return r ? mapSellable(r) : null;
}

/** Items that are out of stock or at/below their reorder level, most urgent first. */
export async function lowStockItems(db: Db): Promise<SellableItem[]> {
  const rows = await db.all<any>(
    `${SELLABLE_SELECT}
      WHERE v.active = 1 AND p.active = 1 AND (v.stock_qty <= 0 OR (v.reorder_level > 0 AND v.stock_qty <= v.reorder_level))
      ORDER BY v.stock_qty ASC, p.name COLLATE NOCASE`,
  );
  return rows.map(mapSellable);
}

export type StockStatus = 'out' | 'low' | 'ok';

export function stockStatus(item: { stockQty: number; reorderLevel: number }): StockStatus {
  if (item.stockQty <= 0) return 'out';
  if (item.reorderLevel > 0 && item.stockQty <= item.reorderLevel) return 'low';
  return 'ok';
}
