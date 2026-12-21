import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { assertInvariants } from './helpers/invariants';
import { Db } from '../src/db/types';
import { createProduct, getProduct } from '../src/domain/catalog';
import { createSupplier } from '../src/domain/contacts';
import { setSetting } from '../src/domain/settings';
import { listMovements } from '../src/domain/stock';
import { createSale } from '../src/domain/sales';
import {
  createPurchase, getPurchase, listPurchases, supplierBalance, listSupplierBalances, paySupplier, voidPurchase, blendedCost,
} from '../src/domain/purchases';
import { InsufficientStockError, NotFoundError, ValidationError } from '../src/domain/errors';

let db: Db;
let tote: number;
let wallet: number;
let supplier: number;

beforeEach(async () => {
  freezeTime('2026-12-21T09:00:00');
  db = await createTestDb();
  const mk = async (name: string, cost: number, price: number, stock: number) => {
    const id = await createProduct(db, { name, variants: [{ costPrice: cost, sellingPrice: price, openingStock: stock }] });
    return (await getProduct(db, id))!.variants[0].id;
  };
  tote = await mk('Tote', 100000, 250000, 10);
  wallet = await mk('Wallet', 40000, 90000, 0);
  supplier = await createSupplier(db, { name: 'Nairobi Leather' });
});
afterEach(async () => {
  await assertInvariants(db);
  unfreezeTime();
});

const variant = async (id: number) => (await db.first<{ stock_qty: number; cost_price: number; selling_price: number }>('SELECT * FROM variants WHERE id = ?', [id]))!;

test('blended cost maths', () => {
  expect(blendedCost(10, 100000, 10, 120000, 'average')).toBe(110000);
  expect(blendedCost(3, 100000, 1, 120000, 'average')).toBe(105000);
  expect(blendedCost(0, 100000, 5, 120000, 'average')).toBe(120000);
  expect(blendedCost(-2, 100000, 5, 120000, 'average')).toBe(120000);
  expect(blendedCost(10, 100000, 10, 120000, 'latest')).toBe(120000);
  expect(blendedCost(1, 100, 2, 101, 'average')).toBe(101); // rounds to nearest
});

describe('receiving stock', () => {
  test('adds stock, records movements, blends cost and totals correctly', async () => {
    const r = await createPurchase(db, {
      supplierId: supplier,
      refNo: 'INV-77',
      items: [{ variantId: tote, qty: 10, unitCost: 120000 }, { variantId: wallet, qty: 20, unitCost: 45000 }],
      payments: [{ method: 'cash', amount: 500000 }],
      dueDate: '2027-01-10',
    });
    expect(r).toMatchObject({ total: 2100000, balance: 1600000 });
    expect(await variant(tote)).toMatchObject({ stock_qty: 20, cost_price: 110000 }); // (10*100000 + 10*120000) / 20
    expect(await variant(wallet)).toMatchObject({ stock_qty: 20, cost_price: 45000 }); // had none: takes new cost
    const mv = (await listMovements(db, tote))[0];
    expect(mv).toMatchObject({ type: 'purchase', qtyChange: 10, unitCost: 120000, reason: 'Purchase INV-77', refType: 'purchase' });
    const p = (await getPurchase(db, r.purchaseId))!;
    expect(p).toMatchObject({ supplierName: 'Nairobi Leather', purchaseDate: '2026-12-21', total: 2100000, amountPaid: 500000, balance: 1600000, dueDate: '2027-01-10', status: 'received' });
    expect(p.items.map((i) => [i.itemName, i.qty, i.lineTotal])).toEqual([['Tote', 10, 1200000], ['Wallet', 20, 900000]]);
  });

  test('"latest cost" shop setting and optional new shelf price', async () => {
    await setSetting(db, 'cost_method', 'latest');
    await createPurchase(db, { items: [{ variantId: tote, qty: 10, unitCost: 120000, newSellingPrice: 280000 }], payments: [{ method: 'cash', amount: 1200000 }] });
    expect(await variant(tote)).toMatchObject({ stock_qty: 20, cost_price: 120000, selling_price: 280000 });
  });

  test('purchase with no supplier and fully paid', async () => {
    const r = await createPurchase(db, { items: [{ variantId: wallet, qty: 2, unitCost: 40000 }], payments: [{ method: 'mpesa', amount: 80000, reference: 'K1' }] });
    expect(r.balance).toBe(0);
    expect((await getPurchase(db, r.purchaseId))?.dueDate).toBeNull();
  });

  test('validation leaves nothing behind', async () => {
    const bad = (input: any, msg: any) => expect(createPurchase(db, input)).rejects.toThrow(msg);
    await bad({ items: [] }, 'at least one');
    await bad({ items: [{ variantId: tote, qty: 0, unitCost: 1 }] }, 'Quantity');
    await bad({ items: [{ variantId: tote, qty: 1, unitCost: -1 }] }, 'Cost');
    await bad({ items: [{ variantId: 999, qty: 1, unitCost: 1 }] }, NotFoundError);
    await bad({ supplierId: 999, items: [{ variantId: tote, qty: 1, unitCost: 1 }] }, NotFoundError);
    await bad({ items: [{ variantId: tote, qty: 1, unitCost: 100 }], payments: [{ method: 'cash', amount: 101 }] }, 'more than');
    await bad({ items: [{ variantId: tote, qty: 1, unitCost: 100 }], payments: [{ method: 'barter', amount: 100 }] }, 'Unknown payment');
    await bad({ items: [{ variantId: tote, qty: 1, unitCost: 100 }], purchaseDate: 'yesterday' }, 'Purchase date');
    expect(await db.all('SELECT * FROM purchases')).toHaveLength(0);
    expect((await variant(tote)).stock_qty).toBe(10);
  });
});

describe('paying suppliers', () => {
  test('pays oldest purchases first, balances per supplier', async () => {
    const a = await createPurchase(db, { supplierId: supplier, purchaseDate: '2026-11-01', items: [{ variantId: tote, qty: 5, unitCost: 100000 }] }); // 500000
    const b = await createPurchase(db, { supplierId: supplier, purchaseDate: '2026-12-01', items: [{ variantId: wallet, qty: 10, unitCost: 40000 }], payments: [{ method: 'cash', amount: 100000 }] }); // 400000, owes 300000
    expect(await supplierBalance(db, supplier)).toBe(800000);
    const r = await paySupplier(db, { supplierId: supplier, amount: 600000, method: 'bank', reference: 'EFT1' });
    expect(r.applied).toEqual([{ purchaseId: a.purchaseId, amount: 500000 }, { purchaseId: b.purchaseId, amount: 100000 }]);
    expect(r.remainingBalance).toBe(200000);
    expect((await getPurchase(db, a.purchaseId))?.balance).toBe(0);
    expect((await getPurchase(db, b.purchaseId))?.balance).toBe(200000);
    const bal = await listSupplierBalances(db);
    expect(bal[0]).toMatchObject({ name: 'Nairobi Leather', balance: 200000, purchaseCount: 2, totalBought: 900000 });
    expect((await listPurchases(db, { onlyOwing: true })).map((p) => p.id)).toEqual([b.purchaseId]);
  });

  test('guards', async () => {
    const a = await createPurchase(db, { supplierId: supplier, items: [{ variantId: tote, qty: 1, unitCost: 100000 }] });
    await expect(paySupplier(db, { supplierId: supplier, amount: 100001, method: 'cash' })).rejects.toThrow('only owe 1,000');
    await expect(paySupplier(db, { supplierId: supplier, amount: 0, method: 'cash' })).rejects.toThrow('Payment amount');
    await expect(paySupplier(db, { supplierId: 999, amount: 10, method: 'cash' })).rejects.toThrow(NotFoundError);
    await paySupplier(db, { supplierId: supplier, amount: 100000, method: 'cash', purchaseId: a.purchaseId });
    await expect(paySupplier(db, { supplierId: supplier, amount: 1, method: 'cash' })).rejects.toThrow('do not owe');
  });
});

describe('cancelling a purchase', () => {
  test('takes stock back out, refunds money paid and clears what was owed', async () => {
    const r = await createPurchase(db, { supplierId: supplier, items: [{ variantId: tote, qty: 5, unitCost: 100000 }], payments: [{ method: 'cash', amount: 200000 }] });
    await voidPurchase(db, { purchaseId: r.purchaseId, reason: 'Entered twice' });
    const p = (await getPurchase(db, r.purchaseId))!;
    expect(p).toMatchObject({ status: 'voided', voidReason: 'Entered twice', balance: 0, amountPaid: 0 });
    expect(p.payments.find((x) => x.kind === 'void_refund')?.amount).toBe(-200000);
    expect((await variant(tote)).stock_qty).toBe(10);
    expect(await supplierBalance(db, supplier)).toBe(0);
  });

  test('refuses when the stock has already been sold, and for repeats / unknowns', async () => {
    const r = await createPurchase(db, { items: [{ variantId: wallet, qty: 3, unitCost: 40000 }], payments: [{ method: 'cash', amount: 120000 }] });
    await createSale(db, { items: [{ variantId: wallet, qty: 2 }], payments: [{ method: 'cash', amount: 180000 }] });
    await expect(voidPurchase(db, { purchaseId: r.purchaseId, reason: 'x' })).rejects.toThrow(InsufficientStockError);
    expect((await getPurchase(db, r.purchaseId))?.status).toBe('received'); // nothing half-done
    expect((await variant(wallet)).stock_qty).toBe(1);
    await expect(voidPurchase(db, { purchaseId: r.purchaseId, reason: ' ' })).rejects.toThrow('reason');
    await expect(voidPurchase(db, { purchaseId: 999, reason: 'x' })).rejects.toThrow(NotFoundError);
    const ok = await createPurchase(db, { items: [{ variantId: tote, qty: 1, unitCost: 1 }] });
    await voidPurchase(db, { purchaseId: ok.purchaseId, reason: 'x' });
    await expect(voidPurchase(db, { purchaseId: ok.purchaseId, reason: 'x' })).rejects.toThrow('already cancelled');
  });
});

test('listing filters', async () => {
  await createPurchase(db, { supplierId: supplier, purchaseDate: '2026-10-05', items: [{ variantId: tote, qty: 1, unitCost: 1 }] });
  await createPurchase(db, { purchaseDate: '2026-12-05', items: [{ variantId: tote, qty: 1, unitCost: 1 }] });
  expect(await listPurchases(db)).toHaveLength(2);
  expect((await listPurchases(db, { from: '2026-12-01' })).map((p) => p.purchaseDate)).toEqual(['2026-12-05']);
  expect((await listPurchases(db, { supplierId: supplier })).map((p) => p.purchaseDate)).toEqual(['2026-10-05']);
  expect(await listPurchases(db, { status: 'voided' })).toHaveLength(0);
  await expect(createPurchase(db, { purchaseDate: '2026-1-5', items: [{ variantId: tote, qty: 1, unitCost: 1 }] })).rejects.toThrow(ValidationError);
});
