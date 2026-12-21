import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { assertInvariants } from './helpers/invariants';
import { Db } from '../src/db/types';
import { createProduct, getProduct } from '../src/domain/catalog';
import { createCustomer, createSupplier } from '../src/domain/contacts';
import { createSale, getSale, recordReturn } from '../src/domain/sales';
import { createPurchase } from '../src/domain/purchases';
import { createExpense, listExpenseCategories } from '../src/domain/expenses';
import { closeCashSession } from '../src/domain/cash';
import { saveBusinessProfile, getBusinessProfile } from '../src/domain/settings';
import { createBackup, restoreBackup, validateBackup, summarizeBackup, BACKUP_TABLES } from '../src/domain/backup';
import { ValidationError } from '../src/domain/errors';

beforeEach(() => freezeTime('2026-12-21T09:00:00'));
afterEach(() => unfreezeTime());

async function populated(): Promise<Db> {
  const db = await createTestDb();
  await saveBusinessProfile(db, { name: 'Win Bags', phone: '0700000000' });
  const p = await createProduct(db, { name: 'Tote', variants: [{ name: 'Red', costPrice: 100000, sellingPrice: 250000, openingStock: 10, sku: 'T1' }] });
  const v = (await getProduct(db, p))!.variants[0].id;
  const jane = await createCustomer(db, { name: 'Jane', phone: '0712345678' });
  const sup = await createSupplier(db, { name: 'Leather Co' });
  await createPurchase(db, { supplierId: sup, items: [{ variantId: v, qty: 5, unitCost: 110000 }] });
  const s = await createSale(db, { customerId: jane, items: [{ variantId: v, qty: 3 }], payments: [{ method: 'cash', amount: 300000 }] });
  const sale = (await getSale(db, s.saleId))!;
  await recordReturn(db, { saleId: s.saleId, items: [{ saleItemId: sale.items[0].id, qty: 1 }] });
  const rent = (await listExpenseCategories(db)).find((c) => c.name === 'Rent')!;
  await createExpense(db, { categoryId: rent.id, amount: 50000, method: 'cash' });
  await closeCashSession(db, { date: '2026-12-21', openingFloat: 0, countedCash: 0 });
  return db;
}

async function snapshot(db: Db) {
  const out: Record<string, unknown[]> = {};
  for (const t of BACKUP_TABLES) out[t] = await db.all(`SELECT * FROM ${t} ORDER BY rowid`);
  return out;
}

test('backup then restore into a brand new database reproduces everything', async () => {
  const source = await populated();
  const backup = JSON.parse(JSON.stringify(await createBackup(source))); // survives a trip through a file
  const target = await createTestDb();
  const r = await restoreBackup(target, backup);
  expect(r.rows).toBeGreaterThan(20);
  expect(await snapshot(target)).toEqual(await snapshot(source));
  await assertInvariants(target);
  expect((await getBusinessProfile(target)).name).toBe('Win Bags');
  expect(summarizeBackup(backup)).toMatchObject({ products: 1, customers: 1, sales: 1 });
});

test('restoring replaces existing data and the app keeps working afterwards', async () => {
  const source = await populated();
  const backup = await createBackup(source);
  const target = await createTestDb();
  await createProduct(target, { name: 'Will vanish', variants: [{ costPrice: 1, sellingPrice: 2 }] });
  await restoreBackup(target, backup);
  expect((await target.all('SELECT name FROM products')).map((r: any) => r.name)).toEqual(['Tote']);
  // ids continue from where the backup left off (no clashes)
  const p = await createProduct(target, { name: 'New', variants: [{ costPrice: 1, sellingPrice: 2, openingStock: 1 }] });
  expect(p).toBe(2);
  const jane = (await target.first<any>('SELECT id FROM customers'))!.id;
  const v = (await getProduct(target, 1))!.variants[0].id;
  const s = await createSale(target, { customerId: jane, items: [{ variantId: v, qty: 1 }], payments: [{ method: 'cash', amount: 250000 }] });
  expect(s.receiptNo).toBe('R00002'); // receipt counter was part of the backup
  await assertInvariants(target);
});

test('a bad or inconsistent file changes nothing', async () => {
  const db = await populated();
  const before = await snapshot(db);
  await expect(restoreBackup(db, { hello: 'world' })).rejects.toThrow('not a backup');
  await expect(restoreBackup(db, null)).rejects.toThrow('not a backup');
  await expect(restoreBackup(db, { format: 'winbus-backup', schemaVersion: 999, tables: {} })).rejects.toThrow('newer version');
  await expect(restoreBackup(db, { format: 'winbus-backup', schemaVersion: 1, tables: { products: 'nope' } })).rejects.toThrow('damaged');
  const good = await createBackup(db);
  const orphan = JSON.parse(JSON.stringify(good));
  orphan.tables.variants[0].product_id = 424242; // points at a product that does not exist
  await expect(restoreBackup(db, orphan)).rejects.toThrow('inconsistent');
  const evil = JSON.parse(JSON.stringify(good));
  evil.tables.products[0]['name) VALUES (1); DROP TABLE sales; --'] = 'x';
  // Unknown column names are ignored and never reach SQL, so this restores cleanly and harmlessly.
  await restoreBackup(db, evil);
  expect(await snapshot(db)).toEqual(before);
  expect(await db.all('SELECT * FROM sales')).toHaveLength(1);
});

test('unknown extra columns or tables in a backup are tolerated', async () => {
  const db = await populated();
  const b = JSON.parse(JSON.stringify(await createBackup(db)));
  b.tables.products[0].future_column = 'hi';
  b.tables.something_new = [{ a: 1 }];
  const target = await createTestDb();
  await restoreBackup(target, b);
  expect(await target.all('SELECT * FROM products')).toHaveLength(1);
  expect(validateBackup(b)).toBe(b);
  expect(ValidationError).toBeDefined();
});
