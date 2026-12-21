import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { assertInvariants } from './helpers/invariants';
import { Db } from '../src/db/types';
import { createProduct, getProduct } from '../src/domain/catalog';
import { createCustomer, getCustomer } from '../src/domain/contacts';
import { saveBusinessProfile, setSetting } from '../src/domain/settings';
import { listMovements } from '../src/domain/stock';
import {
  createSale, getSale, getSaleByReceipt, listSales, receiveCustomerPayment, recordReturn, voidSale,
  customerStatement, customerBalance, vatIncluded,
} from '../src/domain/sales';
import { InsufficientStockError, ValidationError, NotFoundError } from '../src/domain/errors';

let db: Db;
let tote: number; // variant ids
let wallet: number;
let backpackBlack: number;

beforeEach(async () => {
  freezeTime('2026-12-21T09:00:00');
  db = await createTestDb();
  const mk = async (name: string, cost: number, price: number, stock: number, variantName = '') => {
    const id = await createProduct(db, { name, variants: [{ name: variantName, costPrice: cost, sellingPrice: price, openingStock: stock }] });
    return (await getProduct(db, id))!.variants[0].id;
  };
  tote = await mk('Leather Tote', 150000, 350000, 10); // KSh 3,500
  wallet = await mk('Wallet', 40000, 90000, 5); // KSh 900
  const bp = await createProduct(db, {
    name: 'Backpack',
    variants: [{ name: 'Black', costPrice: 100000, sellingPrice: 250000, openingStock: 3 }, { name: 'Red', costPrice: 100000, sellingPrice: 250000, openingStock: 3 }],
  });
  backpackBlack = (await getProduct(db, bp))!.variants[0].id;
});
afterEach(async () => {
  await assertInvariants(db);
  unfreezeTime();
});

const stockOf = async (variantId: number) =>
  (await db.first<{ stock_qty: number }>('SELECT stock_qty FROM variants WHERE id = ?', [variantId]))!.stock_qty;

describe('creating a sale', () => {
  test('simple cash sale: totals, stock, payment, receipt number', async () => {
    const r = await createSale(db, {
      items: [{ variantId: tote, qty: 2 }, { variantId: wallet, qty: 1 }],
      payments: [{ method: 'cash', amount: 790000 }],
    });
    expect(r).toMatchObject({ receiptNo: 'R00001', total: 790000, balance: 0 });
    const s = (await getSale(db, r.saleId))!;
    expect(s).toMatchObject({ subtotal: 790000, discount: 0, total: 790000, amountPaid: 790000, balance: 0, status: 'completed', customerId: null });
    expect(s.items.map((i) => [i.displayName, i.qty, i.unitPrice, i.unitCost, i.lineTotal])).toEqual([
      ['Leather Tote', 2, 350000, 150000, 700000],
      ['Wallet', 1, 90000, 40000, 90000],
    ]);
    expect(s.payments).toHaveLength(1);
    expect(await stockOf(tote)).toBe(8);
    expect(await stockOf(wallet)).toBe(4);
    const moves = await listMovements(db, tote);
    expect(moves[0]).toMatchObject({ type: 'sale', qtyChange: -2, refType: 'sale', refId: r.saleId });
  });

  test('receipt numbers increment and honour the prefix setting', async () => {
    const a = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    await setSetting(db, 'receipt_prefix', 'WB-');
    const b = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    expect([a.receiptNo, b.receiptNo]).toEqual(['R00001', 'WB-00002']);
    expect((await getSaleByReceipt(db, 'wb-00002'))?.id).toBe(b.saleId);
    expect(await getSaleByReceipt(db, 'nope')).toBeNull();
  });

  test('line and sale discounts, and price overrides', async () => {
    const r = await createSale(db, {
      items: [{ variantId: tote, qty: 2, discount: 50000 }, { variantId: wallet, qty: 1, unitPrice: 80000 }],
      discount: 30000,
      payments: [{ method: 'mpesa', amount: 700000, reference: 'QWE123' }],
    });
    // (700000 - 50000) + 80000 = 730000, minus 30000 = 700000
    const s = (await getSale(db, r.saleId))!;
    expect(s).toMatchObject({ subtotal: 730000, discount: 30000, total: 700000, balance: 0 });
    expect(s.payments[0]).toMatchObject({ method: 'mpesa', reference: 'QWE123', kind: 'sale_payment' });
    expect(s.items[1]).toMatchObject({ unitPrice: 80000, lineTotal: 80000 });
  });

  test('split payments across methods', async () => {
    const r = await createSale(db, {
      items: [{ variantId: tote, qty: 1 }],
      payments: [{ method: 'cash', amount: 100000 }, { method: 'mpesa', amount: 250000, reference: 'ABC' }],
    });
    const s = (await getSale(db, r.saleId))!;
    expect(s.payments.map((p) => [p.method, p.amount])).toEqual([['cash', 100000], ['mpesa', 250000]]);
    expect(s.balance).toBe(0);
  });

  test('credit sale needs a customer and leaves a balance', async () => {
    await expect(createSale(db, { items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 100000 }] })).rejects.toThrow('Choose a customer');
    await expect(createSale(db, { items: [{ variantId: tote, qty: 1 }], payments: [] })).rejects.toThrow('Choose a customer');
    expect(await stockOf(tote)).toBe(10); // failed sales change nothing

    const cust = await createCustomer(db, { name: 'Jane' });
    const r = await createSale(db, { customerId: cust, items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 100000 }], dueDate: '2027-01-15' });
    expect(r.balance).toBe(250000);
    const s = (await getSale(db, r.saleId))!;
    expect(s).toMatchObject({ balance: 250000, dueDate: '2027-01-15', customerName: 'Jane' });
    expect(await customerBalance(db, cust)).toBe(250000);
    expect((await getCustomer(db, cust))?.balance).toBe(250000);
    // due date only kept when there is a balance
    const paidUp = await createSale(db, { customerId: cust, items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }], dueDate: '2027-01-15' });
    expect((await getSale(db, paidUp.saleId))?.dueDate).toBeNull();
  });

  test('credit limit is enforced across all open balances', async () => {
    const cust = await createCustomer(db, { name: 'Limited', creditLimit: 400000 });
    await createSale(db, { customerId: cust, items: [{ variantId: wallet, qty: 3 }], payments: [] }); // owes 270000
    await expect(createSale(db, { customerId: cust, items: [{ variantId: tote, qty: 1 }], payments: [] })).rejects.toThrow('credit limit');
    await createSale(db, { customerId: cust, items: [{ variantId: wallet, qty: 1 }], payments: [] }); // 360000 total, ok
    expect(await customerBalance(db, cust)).toBe(360000);
  });

  test('validation errors leave no trace', async () => {
    const bad = async (input: any, msg: string | RegExp) => {
      await expect(createSale(db, input)).rejects.toThrow(msg);
    };
    await bad({ items: [], payments: [] }, 'at least one item');
    await bad({ items: [{ variantId: tote, qty: 0 }], payments: [] }, 'Quantity');
    await bad({ items: [{ variantId: tote, qty: 1.5 }], payments: [] }, 'Quantity');
    await bad({ items: [{ variantId: 9999, qty: 1 }], payments: [{ method: 'cash', amount: 1 }] }, NotFoundError as any);
    await bad({ items: [{ variantId: tote, qty: 1, discount: 999999 }], payments: [{ method: 'cash', amount: 1 }] }, 'more than its price');
    await bad({ items: [{ variantId: tote, qty: 1 }], discount: 999999, payments: [{ method: 'cash', amount: 1 }] }, 'more than the sale total');
    await bad({ items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 350001 }] }, 'more than the sale total');
    await bad({ items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 0 }] }, 'Payment amount');
    await bad({ items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'bitcoin', amount: 350000 }] }, 'Unknown payment method');
    await bad({ customerId: 777, items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 350000 }] }, NotFoundError as any);
    await bad({ items: [{ variantId: tote, qty: 1 }], dueDate: 'tomorrow', payments: [{ method: 'cash', amount: 350000 }] }, 'Due date');
    expect(await db.all('SELECT * FROM sales')).toHaveLength(0);
    expect(await db.all('SELECT * FROM payments')).toHaveLength(0);
    expect(await stockOf(tote)).toBe(10);
  });

  test('cannot sell more than is in stock, and the whole sale rolls back', async () => {
    await expect(
      createSale(db, { items: [{ variantId: wallet, qty: 2 }, { variantId: tote, qty: 11 }], payments: [{ method: 'cash', amount: 4030000 }] }),
    ).rejects.toThrow(InsufficientStockError);
    expect(await stockOf(wallet)).toBe(5); // the first line was rolled back too
    expect(await db.all('SELECT * FROM sale_items')).toHaveLength(0);
    // receipt number is not burned by a failed sale
    const ok = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    expect(ok.receiptNo).toBe('R00001');
    // the same item twice in one sale is checked against combined quantity
    await expect(
      createSale(db, { items: [{ variantId: wallet, qty: 3 }, { variantId: wallet, qty: 3 }], payments: [{ method: 'cash', amount: 540000 }] }),
    ).rejects.toThrow(InsufficientStockError);
  });

  test('archived items cannot be sold', async () => {
    await db.run('UPDATE products SET active = 0 WHERE id = (SELECT product_id FROM variants WHERE id = ?)', [wallet]);
    await expect(createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] })).rejects.toThrow('no longer for sale');
  });

  test('price and cost are snapshotted: later changes do not rewrite history', async () => {
    const r = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    await db.run('UPDATE variants SET selling_price = 150000, cost_price = 70000 WHERE id = ?', [wallet]);
    await db.run("UPDATE products SET name = 'Renamed' WHERE id = (SELECT product_id FROM variants WHERE id = ?)", [wallet]);
    const s = (await getSale(db, r.saleId))!;
    expect(s.items[0]).toMatchObject({ productName: 'Wallet', unitPrice: 90000, unitCost: 40000 });
  });

  test('VAT is computed from the VAT-inclusive total when enabled', async () => {
    expect(vatIncluded(116000, 16)).toBe(16000);
    expect(vatIncluded(1000, 0)).toBe(0);
    const before = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    expect((await getSale(db, before.saleId))?.tax).toBe(0);
    await saveBusinessProfile(db, { vatEnabled: true, vatRate: 16 });
    const after = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    expect((await getSale(db, after.saleId))?.tax).toBe(12414); // 90000 * 16 / 116
  });
});

describe('listing sales', () => {
  test('filters by date, customer, status, owing and search', async () => {
    const jane = await createCustomer(db, { name: 'Jane Wanjiru', phone: '0712345678' });
    freezeTime('2026-12-01T10:00:00');
    const s1 = await createSale(db, { customerId: jane, items: [{ variantId: wallet, qty: 1 }], payments: [] });
    freezeTime('2026-12-10T10:00:00');
    const s2 = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    freezeTime('2026-12-20T23:59:59');
    const s3 = await createSale(db, { items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 350000 }] });
    await voidSale(db, { saleId: s3.saleId, reason: 'Wrong item' });

    expect((await listSales(db)).map((s) => s.receiptNo)).toEqual(['R00003', 'R00002', 'R00001']);
    expect((await listSales(db, { from: '2026-12-05', to: '2026-12-10' })).map((s) => s.receiptNo)).toEqual(['R00002']);
    expect((await listSales(db, { to: '2026-12-01' })).map((s) => s.receiptNo)).toEqual(['R00001']);
    expect((await listSales(db, { customerId: jane })).map((s) => s.id)).toEqual([s1.saleId]);
    expect((await listSales(db, { status: 'voided' })).map((s) => s.id)).toEqual([s3.saleId]);
    expect((await listSales(db, { onlyOwing: true })).map((s) => s.id)).toEqual([s1.saleId]);
    expect((await listSales(db, { search: 'jane' })).map((s) => s.id)).toEqual([s1.saleId]);
    expect((await listSales(db, { search: '0712' })).map((s) => s.id)).toEqual([s1.saleId]);
    expect((await listSales(db, { search: 'r00002' })).map((s) => s.id)).toEqual([s2.saleId]);
    expect((await listSales(db, { limit: 1 })).length).toBe(1);
    expect((await listSales(db))[2].itemCount).toBe(1);
  });
});

describe('credit payments', () => {
  let jane: number;
  beforeEach(async () => {
    jane = await createCustomer(db, { name: 'Jane' });
  });

  test('payments clear the oldest sales first', async () => {
    freezeTime('2026-12-01T10:00:00');
    const a = await createSale(db, { customerId: jane, items: [{ variantId: wallet, qty: 1 }], payments: [] }); // 90000
    freezeTime('2026-12-05T10:00:00');
    const b = await createSale(db, { customerId: jane, items: [{ variantId: wallet, qty: 2 }], payments: [] }); // 180000
    freezeTime('2026-12-10T10:00:00');
    const r = await receiveCustomerPayment(db, { customerId: jane, amount: 120000, method: 'mpesa', reference: 'XYZ9' });
    expect(r.applied).toEqual([
      { saleId: a.saleId, receiptNo: 'R00001', amount: 90000 },
      { saleId: b.saleId, receiptNo: 'R00002', amount: 30000 },
    ]);
    expect(r.remainingBalance).toBe(150000);
    expect((await getSale(db, a.saleId))?.balance).toBe(0);
    expect((await getSale(db, b.saleId))?.balance).toBe(150000);
    expect((await getSale(db, b.saleId))?.payments[0]).toMatchObject({ kind: 'debt_payment', method: 'mpesa', reference: 'XYZ9', amount: 30000 });
    expect((await getCustomer(db, jane))?.balance).toBe(150000);
  });

  test('can target one sale; cannot overpay or pay when nothing is owed', async () => {
    const a = await createSale(db, { customerId: jane, items: [{ variantId: wallet, qty: 1 }], payments: [] });
    const b = await createSale(db, { customerId: jane, items: [{ variantId: wallet, qty: 1 }], payments: [] });
    await receiveCustomerPayment(db, { customerId: jane, amount: 50000, method: 'cash', saleId: b.saleId });
    expect((await getSale(db, a.saleId))?.balance).toBe(90000);
    expect((await getSale(db, b.saleId))?.balance).toBe(40000);
    await expect(receiveCustomerPayment(db, { customerId: jane, amount: 50000, method: 'cash', saleId: b.saleId })).rejects.toThrow('only owes 400');
    await expect(receiveCustomerPayment(db, { customerId: jane, amount: 1000000, method: 'cash' })).rejects.toThrow('only owes 1,300');
    await receiveCustomerPayment(db, { customerId: jane, amount: 130000, method: 'cash' });
    await expect(receiveCustomerPayment(db, { customerId: jane, amount: 100, method: 'cash' })).rejects.toThrow('does not owe');
    await expect(receiveCustomerPayment(db, { customerId: 4040, amount: 100, method: 'cash' })).rejects.toThrow(NotFoundError);
    await expect(receiveCustomerPayment(db, { customerId: jane, amount: 0, method: 'cash' })).rejects.toThrow('Payment amount');
  });

  test('statement shows sales, payments and returns with a running balance', async () => {
    freezeTime('2026-12-01T10:00:00');
    const a = await createSale(db, { customerId: jane, items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 100000 }] }); // owes 250000
    freezeTime('2026-12-08T10:00:00');
    await receiveCustomerPayment(db, { customerId: jane, amount: 50000, method: 'cash' });
    freezeTime('2026-12-15T10:00:00');
    const saleA = (await getSale(db, a.saleId))!;
    await recordReturn(db, { saleId: a.saleId, items: [{ saleItemId: saleA.items[0].id, qty: 1 }], refundMethod: 'cash' });
    // returned the 3500 tote: owes 200000, has paid 150000 -> value 350000 -> balance -150000 => refund 150000
    freezeTime('2026-12-20T10:00:00');
    const st = await customerStatement(db, jane);
    expect(st.lines.map((l) => [l.type, l.debit, l.credit, l.balance])).toEqual([
      ['sale', 350000, 0, 350000],
      ['payment', 0, 100000, 250000],
      ['payment', 0, 50000, 200000],
      ['return', 0, 350000, -150000],
      ['refund', 150000, 0, 0],
    ]);
    expect(st.closingBalance).toBe(0);
    expect(st.closingBalance).toBe(await customerBalance(db, jane));

    const december = await customerStatement(db, jane, { from: '2026-12-08', to: '2026-12-10' });
    expect(december.openingBalance).toBe(250000);
    expect(december.lines).toHaveLength(1);
    expect(december.closingBalance).toBe(200000);
  });
});

describe('returns', () => {
  test('return from a fully paid sale refunds cash and restocks', async () => {
    const r = await createSale(db, { items: [{ variantId: tote, qty: 2 }, { variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 790000 }] });
    const s = (await getSale(db, r.saleId))!;
    const out = await recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: s.items[0].id, qty: 1 }], refundMethod: 'mpesa', reason: 'Wrong colour' });
    expect(out).toMatchObject({ value: 350000, refunded: 350000, creditedToBalance: 0 });
    const after = (await getSale(db, r.saleId))!;
    expect(after).toMatchObject({ returnedTotal: 350000, amountPaid: 440000, balance: 0 });
    expect(after.items[0].returnedQty).toBe(1);
    expect(after.payments.map((p) => [p.kind, p.method, p.amount])).toEqual([['sale_payment', 'cash', 790000], ['refund', 'mpesa', -350000]]);
    expect(after.returns[0]).toMatchObject({ total: 350000, refunded: 350000, reason: 'Wrong colour' });
    expect(after.returns[0].items[0]).toMatchObject({ displayName: 'Leather Tote', qty: 1, restocked: true });
    expect(await stockOf(tote)).toBe(9);
    expect((await listMovements(db, tote))[0]).toMatchObject({ type: 'return', qtyChange: 1 });
  });

  test('return against an unpaid balance reduces the debt instead of refunding', async () => {
    const cust = await createCustomer(db, { name: 'Jane' });
    const r = await createSale(db, { customerId: cust, items: [{ variantId: tote, qty: 1 }, { variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 100000 }] });
    // total 440000, paid 100000, owes 340000. Return the wallet (90000): owes 250000, nothing to refund.
    const s = (await getSale(db, r.saleId))!;
    const out = await recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: s.items[1].id, qty: 1 }] });
    expect(out).toMatchObject({ value: 90000, refunded: 0, creditedToBalance: 90000 });
    expect((await getSale(db, r.saleId))?.balance).toBe(250000);
    expect((await getCustomer(db, cust))?.balance).toBe(250000);
  });

  test('part reduces debt, part refunded when return exceeds the balance', async () => {
    const cust = await createCustomer(db, { name: 'Jane' });
    const r = await createSale(db, { customerId: cust, items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 300000 }] }); // owes 50000
    const s = (await getSale(db, r.saleId))!;
    const out = await recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: s.items[0].id, qty: 1 }], refundMethod: 'cash' });
    expect(out).toMatchObject({ value: 350000, refunded: 300000, creditedToBalance: 50000 });
    expect((await getSale(db, r.saleId))?.balance).toBe(0);
  });

  test('sale-level discounts are shared across returned goods, and a full return adds up exactly', async () => {
    const r = await createSale(db, { items: [{ variantId: wallet, qty: 3 }], discount: 10000, payments: [{ method: 'cash', amount: 260000 }] });
    const s = (await getSale(db, r.saleId))!; // 270000 - 10000 = 260000
    const first = await recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: s.items[0].id, qty: 1 }] });
    expect(first.value).toBe(86667); // 260000 / 3, rounded
    const second = await recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: s.items[0].id, qty: 2 }] });
    expect(second.value).toBe(260000 - 86667); // last return absorbs rounding so totals match exactly
    const after = (await getSale(db, r.saleId))!;
    expect(after.returnedTotal).toBe(260000);
    expect(after.amountPaid).toBe(0);
    expect(await stockOf(wallet)).toBe(5);
  });

  test('line discounts reduce the refund value', async () => {
    const r = await createSale(db, { items: [{ variantId: tote, qty: 2, discount: 100000 }], payments: [{ method: 'cash', amount: 600000 }] });
    const s = (await getSale(db, r.saleId))!;
    const out = await recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: s.items[0].id, qty: 1 }] });
    expect(out.value).toBe(300000); // (700000 - 100000) / 2
  });

  test('damaged returns can skip restocking', async () => {
    const r = await createSale(db, { items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 350000 }] });
    const s = (await getSale(db, r.saleId))!;
    await recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: s.items[0].id, qty: 1 }], restock: false, reason: 'Torn strap' });
    expect(await stockOf(tote)).toBe(9);
    expect((await getSale(db, r.saleId))!.returns[0].items[0].restocked).toBe(false);
  });

  test('cannot return more than was sold, other sales items, or from cancelled sales', async () => {
    const a = await createSale(db, { items: [{ variantId: tote, qty: 2 }], payments: [{ method: 'cash', amount: 700000 }] });
    const b = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    const sa = (await getSale(db, a.saleId))!;
    const sb = (await getSale(db, b.saleId))!;
    await recordReturn(db, { saleId: a.saleId, items: [{ saleItemId: sa.items[0].id, qty: 1 }] });
    await expect(recordReturn(db, { saleId: a.saleId, items: [{ saleItemId: sa.items[0].id, qty: 2 }] })).rejects.toThrow('Only 1 of Leather Tote');
    await expect(recordReturn(db, { saleId: a.saleId, items: [{ saleItemId: sb.items[0].id, qty: 1 }] })).rejects.toThrow('not part of this sale');
    await expect(recordReturn(db, { saleId: a.saleId, items: [] })).rejects.toThrow('Choose what');
    await expect(recordReturn(db, { saleId: a.saleId, items: [{ saleItemId: sa.items[0].id, qty: 0 }] })).rejects.toThrow('Return quantity');
    await expect(recordReturn(db, { saleId: 999, items: [{ saleItemId: 1, qty: 1 }] })).rejects.toThrow(NotFoundError);
    await voidSale(db, { saleId: b.saleId, reason: 'Mistake' });
    await expect(recordReturn(db, { saleId: b.saleId, items: [{ saleItemId: sb.items[0].id, qty: 1 }] })).rejects.toThrow('cancelled');
  });

  test('a failed return changes nothing', async () => {
    const r = await createSale(db, { items: [{ variantId: tote, qty: 1 }, { variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 440000 }] });
    const s = (await getSale(db, r.saleId))!;
    await expect(
      recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: s.items[0].id, qty: 1 }, { saleItemId: s.items[1].id, qty: 5 }] }),
    ).rejects.toThrow('Only 1 of Wallet');
    expect(await stockOf(tote)).toBe(9);
    expect((await getSale(db, r.saleId))?.returnedTotal).toBe(0);
  });
});

describe('cancelling (void) a sale', () => {
  test('restores stock, refunds the money taken, and removes it from the customer balance', async () => {
    const cust = await createCustomer(db, { name: 'Jane' });
    const r = await createSale(db, {
      customerId: cust,
      items: [{ variantId: tote, qty: 2 }],
      payments: [{ method: 'cash', amount: 100000 }, { method: 'mpesa', amount: 200000 }],
    });
    await receiveCustomerPayment(db, { customerId: cust, amount: 50000, method: 'cash' });
    expect(await stockOf(tote)).toBe(8);
    await voidSale(db, { saleId: r.saleId, reason: 'Customer changed mind' });
    const s = (await getSale(db, r.saleId))!;
    expect(s).toMatchObject({ status: 'voided', voidReason: 'Customer changed mind', balance: 0, amountPaid: 0 });
    expect(s.voidedAt).toBe('2026-12-21T09:00:00');
    // refunds mirror what was received per method: cash 150000, mpesa 200000
    const refunds = s.payments.filter((p) => p.kind === 'void_refund').map((p) => [p.method, p.amount]).sort();
    expect(refunds).toEqual([['cash', -150000], ['mpesa', -200000]]);
    expect(await stockOf(tote)).toBe(10);
    expect(await customerBalance(db, cust)).toBe(0);
    expect((await customerStatement(db, cust)).lines).toHaveLength(0);
  });

  test('guards: reason required, only once, not after returns, not unknown', async () => {
    const r = await createSale(db, { items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 350000 }] });
    await expect(voidSale(db, { saleId: r.saleId, reason: '  ' })).rejects.toThrow('reason');
    await voidSale(db, { saleId: r.saleId, reason: 'x' });
    await expect(voidSale(db, { saleId: r.saleId, reason: 'again' })).rejects.toThrow('already cancelled');
    await expect(voidSale(db, { saleId: 999, reason: 'x' })).rejects.toThrow(NotFoundError);

    const r2 = await createSale(db, { items: [{ variantId: tote, qty: 2 }], payments: [{ method: 'cash', amount: 700000 }] });
    const s2 = (await getSale(db, r2.saleId))!;
    await recordReturn(db, { saleId: r2.saleId, items: [{ saleItemId: s2.items[0].id, qty: 1 }] });
    await expect(voidSale(db, { saleId: r2.saleId, reason: 'x' })).rejects.toThrow('has returns');
  });

  test('works even for sales with discounts and multiple items', async () => {
    const r = await createSale(db, {
      items: [{ variantId: tote, qty: 1 }, { variantId: backpackBlack, qty: 2 }],
      discount: 5000,
      payments: [{ method: 'cash', amount: 845000 }],
    });
    await voidSale(db, { saleId: r.saleId, reason: 'Test' });
    expect(await stockOf(tote)).toBe(10);
    expect(await stockOf(backpackBlack)).toBe(3);
  });
});
