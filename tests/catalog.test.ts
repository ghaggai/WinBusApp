import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { Db } from '../src/db/types';
import {
  addCategory, ensureCategory, renameCategory, deleteCategory, listCategories,
  createProduct, updateProduct, getProduct, listProducts, searchSellable, findByCode,
  lowStockItems, deleteProduct, setProductActive, stockStatus, getSellable,
} from '../src/domain/catalog';
import {
  adjustStock, setStockCount, listMovements, stockValuation, recordMovement,
} from '../src/domain/stock';
import {
  getSetting, setSetting, getBoolSetting, setBoolSetting, getBusinessProfile, saveBusinessProfile, DEFAULT_PROFILE,
} from '../src/domain/settings';
import { InsufficientStockError, ValidationError, NotFoundError } from '../src/domain/errors';

let db: Db;
beforeEach(async () => {
  freezeTime('2026-12-21T09:00:00');
  db = await createTestDb();
});
afterEach(() => unfreezeTime());

/** Helper: a simple one-variant product. */
async function simple(name: string, opts: { cost?: number; price?: number; stock?: number; reorder?: number; sku?: string; barcode?: string; categoryId?: number } = {}) {
  return createProduct(db, {
    name,
    categoryId: opts.categoryId,
    variants: [{ costPrice: opts.cost ?? 100000, sellingPrice: opts.price ?? 200000, openingStock: opts.stock ?? 0, reorderLevel: opts.reorder ?? 0, sku: opts.sku, barcode: opts.barcode }],
  });
}

describe('settings and business profile', () => {
  test('get/set/delete and typed getters', async () => {
    expect(await getSetting(db, 'x')).toBeNull();
    await setSetting(db, 'x', 'hello');
    await setSetting(db, 'x', 'world');
    expect(await getSetting(db, 'x')).toBe('world');
    await setSetting(db, 'x', null);
    expect(await getSetting(db, 'x')).toBeNull();
    expect(await getBoolSetting(db, 'flag', true)).toBe(true);
    await setBoolSetting(db, 'flag', false);
    expect(await getBoolSetting(db, 'flag', true)).toBe(false);
  });

  test('profile starts with placeholders and saves changes', async () => {
    expect(await getBusinessProfile(db)).toEqual(DEFAULT_PROFILE);
    const saved = await saveBusinessProfile(db, { name: 'Bags by Win', phone: '0700 000 000', vatEnabled: true, vatRate: 16 });
    expect(saved.name).toBe('Bags by Win');
    expect(saved.phone).toBe('0700 000 000');
    expect(saved.vatEnabled).toBe(true);
    expect(saved.vatRate).toBe(16);
    expect(saved.currency).toBe('KSh');
    const cleared = await saveBusinessProfile(db, { logoUri: null, name: '   ' });
    expect(cleared.name).toBe(DEFAULT_PROFILE.name); // blank name falls back to placeholder
  });
});

describe('categories', () => {
  test('add, reject duplicates (any case), rename, list with counts, delete keeps products', async () => {
    const bags = await addCategory(db, '  Handbags ');
    await expect(addCategory(db, 'handbags')).rejects.toThrow(ValidationError);
    await expect(addCategory(db, '   ')).rejects.toThrow('required');
    const shoes = await addCategory(db, 'Shoes');
    await renameCategory(db, shoes, 'Footwear');
    await expect(renameCategory(db, shoes, 'HANDBAGS')).rejects.toThrow('already exists');
    await expect(renameCategory(db, 9999, 'X')).rejects.toThrow(NotFoundError);

    const p = await simple('Tote', { categoryId: bags });
    expect((await listCategories(db)).map((c) => [c.name, c.productCount])).toEqual([['Footwear', 0], ['Handbags', 1]]);

    await deleteCategory(db, bags);
    const product = await getProduct(db, p);
    expect(product?.categoryId).toBeNull();
    expect(await ensureCategory(db, 'footwear')).toBe(shoes);
    const created = await ensureCategory(db, 'Belts');
    expect(created).toBeGreaterThan(0);
  });
});

describe('products and variants', () => {
  test('simple product with opening stock writes a movement', async () => {
    const id = await simple('Leather Tote', { cost: 150000, price: 350000, stock: 10, reorder: 3 });
    const p = await getProduct(db, id);
    expect(p?.variants).toHaveLength(1);
    const v = p!.variants[0];
    expect(v.stockQty).toBe(10);
    expect(v.costPrice).toBe(150000);
    expect(v.sellingPrice).toBe(350000);
    const moves = await listMovements(db, v.id);
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({ type: 'opening', qtyChange: 10, unitCost: 150000 });
  });

  test('multi-variant product requires distinct variant names', async () => {
    await expect(
      createProduct(db, { name: 'Backpack', variants: [{ name: '', costPrice: 1, sellingPrice: 2 }, { name: 'Red', costPrice: 1, sellingPrice: 2 }] }),
    ).rejects.toThrow('needs a name');
    await expect(
      createProduct(db, { name: 'Backpack', variants: [{ name: 'Red', costPrice: 1, sellingPrice: 2 }, { name: 'red', costPrice: 1, sellingPrice: 2 }] }),
    ).rejects.toThrow('both called');
    const id = await createProduct(db, {
      name: 'Backpack',
      variants: [
        { name: 'Black', costPrice: 100000, sellingPrice: 250000, openingStock: 4 },
        { name: 'Red', costPrice: 100000, sellingPrice: 270000, openingStock: 2 },
      ],
    });
    const p = await getProduct(db, id);
    expect(p!.variants.map((v) => [v.name, v.stockQty])).toEqual([['Black', 4], ['Red', 2]]);
    const list = await listProducts(db);
    expect(list[0]).toMatchObject({ name: 'Backpack', variantCount: 2, totalStock: 6, minPrice: 250000, maxPrice: 270000 });
  });

  test('validation: name, prices, quantities, at least one variant', async () => {
    await expect(createProduct(db, { name: '  ', variants: [{ costPrice: 1, sellingPrice: 1 }] })).rejects.toThrow('name is required');
    await expect(createProduct(db, { name: 'X', variants: [] })).rejects.toThrow('at least one');
    await expect(createProduct(db, { name: 'X', variants: [{ costPrice: -1, sellingPrice: 1 }] })).rejects.toThrow('cost price');
    await expect(createProduct(db, { name: 'X', variants: [{ costPrice: 1, sellingPrice: 1.5 }] })).rejects.toThrow('selling price');
    await expect(createProduct(db, { name: 'X', categoryId: 999, variants: [{ costPrice: 1, sellingPrice: 1 }] })).rejects.toThrow(NotFoundError);
    expect(await listProducts(db)).toHaveLength(0); // nothing half-created
  });

  test('SKU and barcode must be unique across items', async () => {
    await simple('A', { sku: 'SKU-1', barcode: '111' });
    await expect(simple('B', { sku: 'SKU-1' })).rejects.toThrow('SKU "SKU-1" is already used');
    await expect(simple('C', { barcode: '111' })).rejects.toThrow('Barcode "111" is already used');
    await expect(
      createProduct(db, { name: 'D', variants: [{ name: 'a', sku: 'Z', costPrice: 1, sellingPrice: 1 }, { name: 'b', sku: 'Z', costPrice: 1, sellingPrice: 1 }] }),
    ).rejects.toThrow('used twice');
    expect(await listProducts(db)).toHaveLength(1);
  });

  test('update: edit fields, add a variant with stock, retire a variant', async () => {
    const id = await createProduct(db, {
      name: 'Clutch',
      variants: [
        { name: 'Gold', sku: 'G', costPrice: 50000, sellingPrice: 120000, openingStock: 5 },
        { name: 'Silver', sku: 'S', costPrice: 50000, sellingPrice: 120000, openingStock: 3 },
      ],
    });
    const before = await getProduct(db, id);
    const gold = before!.variants[0];
    await updateProduct(db, id, {
      name: 'Evening Clutch',
      description: 'Satin finish',
      variants: [
        { id: gold.id, name: 'Gold', sku: 'G', costPrice: 60000, sellingPrice: 130000, openingStock: 999 /* ignored */ },
        { name: 'Black', sku: 'S', costPrice: 55000, sellingPrice: 125000, openingStock: 7 }, // reuses the retired Silver SKU
      ],
    });
    const after = await getProduct(db, id);
    expect(after!.name).toBe('Evening Clutch');
    expect(after!.description).toBe('Satin finish');
    expect(after!.variants.map((v) => [v.name, v.sellingPrice, v.stockQty])).toEqual([['Gold', 130000, 5], ['Black', 125000, 7]]);
    // retired variant is gone from selling but its history is intact
    const rows = await db.all<{ active: number; stock_qty: number }>("SELECT active, stock_qty FROM variants WHERE name='Silver'");
    expect(rows).toEqual([{ active: 0, stock_qty: 3 }]);
    await expect(updateProduct(db, id, { name: 'X', variants: [{ id: 99999, costPrice: 1, sellingPrice: 1 }] })).rejects.toThrow(NotFoundError);
    await expect(updateProduct(db, 99999, { name: 'X', variants: [{ costPrice: 1, sellingPrice: 1 }] })).rejects.toThrow(NotFoundError);
  });

  test('a failed update changes nothing', async () => {
    const id = await simple('Wallet', { sku: 'W1' });
    await simple('Belt', { sku: 'B1' });
    const v = (await getProduct(db, id))!.variants[0];
    await expect(updateProduct(db, id, { name: 'Renamed', variants: [{ id: v.id, sku: 'B1', costPrice: 1, sellingPrice: 1 }] })).rejects.toThrow('already used');
    expect((await getProduct(db, id))!.name).toBe('Wallet');
  });

  test('delete removes unused products, archives used ones', async () => {
    const fresh = await simple('Unused', { stock: 5 });
    expect(await deleteProduct(db, fresh)).toBe('deleted');
    expect(await getProduct(db, fresh)).toBeNull();
    expect(await db.all('SELECT * FROM variants')).toHaveLength(0); // cascade
    expect(await db.all('SELECT * FROM stock_movements')).toHaveLength(0);

    const sold = await simple('Sold item', { stock: 5 });
    const v = (await getProduct(db, sold))!.variants[0];
    await recordMovement(db, { variantId: v.id, qtyChange: -1, type: 'sale' });
    expect(await deleteProduct(db, sold)).toBe('archived');
    expect((await getProduct(db, sold))!.active).toBe(false);
    expect(await listProducts(db)).toHaveLength(0);
    expect(await listProducts(db, { includeInactive: true })).toHaveLength(1);
    await setProductActive(db, sold, true);
    expect(await listProducts(db)).toHaveLength(1);
    await expect(deleteProduct(db, 4242)).rejects.toThrow(NotFoundError);
  });
});

describe('searching and lookup', () => {
  beforeEach(async () => {
    const bags = await addCategory(db, 'Handbags');
    const shoes = await addCategory(db, 'Shoes');
    await simple('Leather Tote', { categoryId: bags, barcode: '6001', sku: 'TOTE-1', stock: 5 });
    await createProduct(db, {
      name: 'Backpack', categoryId: bags,
      variants: [{ name: 'Black', barcode: '6002', costPrice: 1, sellingPrice: 2, openingStock: 2 }, { name: 'Pink', barcode: '6003', costPrice: 1, sellingPrice: 2, openingStock: 0 }],
    });
    await simple('Sandals', { categoryId: shoes, stock: 9 });
    await simple('100% Cotton_Bag', { stock: 1 });
  });

  test('searches name, variant, sku, barcode and category', async () => {
    const names = async (search: string) => (await searchSellable(db, { search })).map((i) => i.displayName);
    expect(await names('tote')).toEqual(['Leather Tote']);
    expect(await names('pink')).toEqual(['Backpack - Pink']);
    expect(await names('TOTE-1')).toEqual(['Leather Tote']);
    expect(await names('6002')).toEqual(['Backpack - Black']);
    expect(await names('shoes')).toEqual(['Sandals']);
    expect(await names('handbags')).toHaveLength(3);
    expect(await names('')).toHaveLength(5);
    expect((await listProducts(db, { search: 'pink' })).map((p) => p.name)).toEqual(['Backpack']);
  });

  test('wildcards typed by the user are treated literally', async () => {
    const names = async (s: string) => (await searchSellable(db, { search: s })).map((i) => i.displayName);
    expect(await names('%')).toEqual(['100% Cotton_Bag']);
    expect(await names('_')).toEqual(['100% Cotton_Bag']);
  });

  test('filters by category and stock', async () => {
    const cats = await listCategories(db);
    const shoes = cats.find((c) => c.name === 'Shoes')!;
    expect((await searchSellable(db, { categoryId: shoes.id })).map((i) => i.productName)).toEqual(['Sandals']);
    expect((await searchSellable(db, { categoryId: null })).map((i) => i.productName)).toEqual(['100% Cotton_Bag']);
    expect(await searchSellable(db, { inStockOnly: true })).toHaveLength(4);
    expect((await listProducts(db, { categoryId: null })).map((p) => p.name)).toEqual(['100% Cotton_Bag']);
  });

  test('findByCode matches barcode or sku exactly', async () => {
    expect((await findByCode(db, '6003'))?.displayName).toBe('Backpack - Pink');
    expect((await findByCode(db, ' TOTE-1 '))?.displayName).toBe('Leather Tote');
    expect(await findByCode(db, '600')).toBeNull();
    expect(await findByCode(db, '')).toBeNull();
    const item = await findByCode(db, '6001');
    expect((await getSellable(db, item!.variantId))?.productName).toBe('Leather Tote');
  });

  test('archived products do not show up in search or scans', async () => {
    const tote = (await searchSellable(db, { search: 'tote' }))[0];
    await setProductActive(db, tote.productId, false);
    expect(await searchSellable(db, { search: 'tote' })).toHaveLength(0);
    expect(await findByCode(db, '6001')).toBeNull();
  });
});

describe('stock movements', () => {
  test('manual adjustments move stock with the right sign and keep history', async () => {
    const id = await simple('Tote', { stock: 10 });
    const v = (await getProduct(db, id))!.variants[0];
    expect((await adjustStock(db, { variantId: v.id, type: 'restock', quantity: 5, reason: 'Delivery' })).newQty).toBe(15);
    expect((await adjustStock(db, { variantId: v.id, type: 'damaged', quantity: 2, reason: 'Water damage' })).newQty).toBe(13);
    expect((await adjustStock(db, { variantId: v.id, type: 'gift', quantity: 1 })).newQty).toBe(12);
    expect((await adjustStock(db, { variantId: v.id, type: 'correction', quantity: -2 })).newQty).toBe(10);
    expect((await adjustStock(db, { variantId: v.id, type: 'correction', quantity: 3 })).newQty).toBe(13);

    const moves = await listMovements(db, v.id);
    expect(moves.map((m) => m.type)).toEqual(['correction', 'correction', 'gift', 'damaged', 'restock', 'opening']);
    // invariant: stock_qty equals the sum of its movements
    const sum = moves.reduce((s, m) => s + m.qtyChange, 0);
    expect(sum).toBe(13);
    expect((await getProduct(db, id))!.variants[0].stockQty).toBe(13);
  });

  test('rejects bad quantities and over-removal', async () => {
    const id = await simple('Tote', { stock: 2 });
    const v = (await getProduct(db, id))!.variants[0];
    await expect(adjustStock(db, { variantId: v.id, type: 'lost', quantity: 0 })).rejects.toThrow(ValidationError);
    await expect(adjustStock(db, { variantId: v.id, type: 'lost', quantity: -1 })).rejects.toThrow(ValidationError);
    await expect(adjustStock(db, { variantId: v.id, type: 'lost', quantity: 1.5 })).rejects.toThrow(ValidationError);
    await expect(adjustStock(db, { variantId: v.id, type: 'correction', quantity: 0 })).rejects.toThrow(ValidationError);
    await expect(adjustStock(db, { variantId: v.id, type: 'lost', quantity: 3 })).rejects.toThrow(InsufficientStockError);
    await expect(adjustStock(db, { variantId: 12345, type: 'restock', quantity: 1 })).rejects.toThrow(NotFoundError);
    expect((await getProduct(db, id))!.variants[0].stockQty).toBe(2); // unchanged
  });

  test('negative stock only when the shop setting allows it', async () => {
    const id = await simple('Tote', { stock: 1 });
    const v = (await getProduct(db, id))!.variants[0];
    await setBoolSetting(db, 'allow_negative_stock', true);
    const r = await recordMovement(db, { variantId: v.id, qtyChange: -3, type: 'sale' });
    expect(r.newQty).toBe(-2);
  });

  test('stocktake sets the counted quantity and records only the difference', async () => {
    const id = await simple('Tote', { stock: 10 });
    const v = (await getProduct(db, id))!.variants[0];
    expect(await setStockCount(db, v.id, 7, 'Monthly count')).toEqual({ difference: -3, newQty: 7 });
    expect(await setStockCount(db, v.id, 7)).toEqual({ difference: 0, newQty: 7 });
    expect(await setStockCount(db, v.id, 12)).toEqual({ difference: 5, newQty: 12 });
    const moves = await listMovements(db, v.id);
    expect(moves.filter((m) => m.type === 'stocktake').map((m) => m.qtyChange)).toEqual([5, -3]);
    await expect(setStockCount(db, v.id, -1)).rejects.toThrow(ValidationError);
  });

  test('low stock list and status', async () => {
    await simple('Plenty', { stock: 50, reorder: 5 });
    await simple('Running low', { stock: 3, reorder: 5 });
    await simple('At level', { stock: 5, reorder: 5 });
    await simple('Gone', { stock: 0, reorder: 5 });
    await simple('No threshold', { stock: 1, reorder: 0 });
    const low = await lowStockItems(db);
    expect(low.map((i) => i.productName)).toEqual(['Gone', 'Running low', 'At level']);
    expect(stockStatus({ stockQty: 0, reorderLevel: 5 })).toBe('out');
    expect(stockStatus({ stockQty: 5, reorderLevel: 5 })).toBe('low');
    expect(stockStatus({ stockQty: 6, reorderLevel: 5 })).toBe('ok');
    expect(stockStatus({ stockQty: 1, reorderLevel: 0 })).toBe('ok');
    const flagged = await listProducts(db, { onlyLowStock: true });
    expect(flagged.map((p) => p.name).sort()).toEqual(['At level', 'Gone', 'Running low']);
    const gone = (await listProducts(db)).find((p) => p.name === 'Gone')!;
    expect(gone.outCount).toBe(1);
  });

  test('stock valuation counts only positive stock of active items', async () => {
    await simple('A', { cost: 100000, price: 150000, stock: 2 });
    await simple('B', { cost: 50000, price: 80000, stock: 10 });
    const c = await simple('Archived', { cost: 999999, price: 999999, stock: 5 });
    await setProductActive(db, c, false);
    const val = await stockValuation(db);
    expect(val).toEqual({ units: 12, costValue: 700000, retailValue: 1100000, potentialProfit: 400000 });
  });

  test('movement timestamps use the (frozen) local clock', async () => {
    const id = await simple('Tote', { stock: 1 });
    const v = (await getProduct(db, id))!.variants[0];
    freezeTime('2026-12-22T10:15:30');
    await adjustStock(db, { variantId: v.id, type: 'restock', quantity: 1 });
    const moves = await listMovements(db, v.id);
    expect(moves[0].createdAt).toBe('2026-12-22T10:15:30');
    expect(moves[1].createdAt).toBe('2026-12-21T09:00:00');
  });
});
