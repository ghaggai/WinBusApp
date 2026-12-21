import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { assertInvariants } from './helpers/invariants';
import { Db } from '../src/db/types';
import { createProduct, getProduct, addCategory } from '../src/domain/catalog';
import { createCustomer, createSupplier } from '../src/domain/contacts';
import { createSale, getSale, recordReturn, voidSale, receiveCustomerPayment } from '../src/domain/sales';
import { createPurchase } from '../src/domain/purchases';
import { createExpense, listExpenseCategories } from '../src/domain/expenses';
import {
  rangeFor, previousRange, salesSummary, dailySales, productPerformance, slowMovers, salesByPaymentMethod,
  salesByCategory, topCustomers, profitAndLoss, receivables, overdueSales, dashboard,
} from '../src/domain/reports';

let db: Db;
let tote: number;
let wallet: number;
let belt: number;

beforeEach(async () => {
  freezeTime('2026-12-01T08:00:00');
  db = await createTestDb();
  const bags = await addCategory(db, 'Bags');
  const mk = async (name: string, cost: number, price: number, stock: number, categoryId?: number, reorder = 0) => {
    const id = await createProduct(db, { name, categoryId, variants: [{ costPrice: cost, sellingPrice: price, openingStock: stock, reorderLevel: reorder }] });
    return (await getProduct(db, id))!.variants[0].id;
  };
  tote = await mk('Tote', 100000, 250000, 20, bags, 3);
  wallet = await mk('Wallet', 40000, 90000, 20, bags);
  belt = await mk('Belt', 30000, 60000, 5); // never sells
});
afterEach(async () => {
  await assertInvariants(db);
  unfreezeTime();
});

const cat = async (n: string) => (await listExpenseCategories(db)).find((c) => c.name === n)!.id;

test('range helpers', () => {
  expect(rangeFor('today', '2026-12-21')).toEqual({ from: '2026-12-21', to: '2026-12-21' });
  expect(rangeFor('yesterday', '2026-12-21')).toEqual({ from: '2026-12-20', to: '2026-12-20' });
  expect(rangeFor('week', '2026-12-23')).toEqual({ from: '2026-12-21', to: '2026-12-23' });
  expect(rangeFor('month', '2026-12-21')).toEqual({ from: '2026-12-01', to: '2026-12-21' });
  expect(rangeFor('last_month', '2026-01-10')).toEqual({ from: '2025-12-01', to: '2025-12-31' });
  expect(rangeFor('last_month', '2026-03-05')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  expect(rangeFor('year', '2026-12-21')).toEqual({ from: '2026-01-01', to: '2026-12-21' });
  expect(previousRange({ from: '2026-12-08', to: '2026-12-14' })).toEqual({ from: '2026-12-01', to: '2026-12-07' });
});

describe('sales reports', () => {
  beforeEach(async () => {
    const jane = await createCustomer(db, { name: 'Jane' });
    const mary = await createCustomer(db, { name: 'Mary' });
    freezeTime('2026-12-02T10:00:00');
    await createSale(db, { customerId: jane, items: [{ variantId: tote, qty: 2 }], payments: [{ method: 'cash', amount: 500000 }] }); // 500000, cost 200000
    freezeTime('2026-12-03T10:00:00');
    const s2 = await createSale(db, { customerId: mary, items: [{ variantId: wallet, qty: 4 }, { variantId: tote, qty: 1 }], discount: 10000, payments: [{ method: 'mpesa', amount: 100000 }] }); // total 600000-10000=... see below
    freezeTime('2026-12-04T10:00:00');
    const sale = (await getSale(db, s2.saleId))!;
    await recordReturn(db, { saleId: s2.saleId, items: [{ saleItemId: sale.items[0].id, qty: 1 }] }); // wallet back
    const cancelled = await createSale(db, { items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 250000 }] });
    await voidSale(db, { saleId: cancelled.saleId, reason: 'test' });
  });

  test('summary nets returns, ignores cancelled sales, computes cost and margin', async () => {
    // Sale 1: 500000. Sale 2: wallets 360000 + tote 250000 = 610000 - 10000 = 600000; wallet return value = 90000*(600000/610000) ~ 88525
    const s = await salesSummary(db, { from: '2026-12-01', to: '2026-12-31' });
    expect(s.salesCount).toBe(2);
    expect(s.grossSales).toBe(1100000);
    expect(s.returns).toBe(88525);
    expect(s.netSales).toBe(1100000 - 88525);
    expect(s.discounts).toBe(10000);
    // cost: tote 3 units sold (300000) + wallets 3 kept (120000)
    expect(s.costOfGoods).toBe(420000);
    expect(s.grossProfit).toBe(1100000 - 88525 - 420000);
    expect(s.unitsSold).toBe(6);
    expect(s.averageSale).toBe(Math.round((1100000 - 88525) / 2));
    expect(s.marginPercent).toBeCloseTo((s.grossProfit / s.netSales) * 100, 0);
    const empty = await salesSummary(db, { from: '2027-01-01', to: '2027-01-31' });
    expect(empty).toMatchObject({ salesCount: 0, netSales: 0, grossProfit: 0, marginPercent: 0, averageSale: 0 });
  });

  test('daily series fills empty days with zero', async () => {
    const d = await dailySales(db, { from: '2026-12-01', to: '2026-12-05' });
    expect(d.map((x) => [x.date, x.count])).toEqual([['2026-12-01', 0], ['2026-12-02', 1], ['2026-12-03', 1], ['2026-12-04', 0], ['2026-12-05', 0]]);
    expect(d[1]).toMatchObject({ sales: 500000, profit: 300000 });
    expect(d[0]).toMatchObject({ sales: 0, profit: 0 });
    // the sale's whole amount (net of its return) is attributed to the day it was made
    expect(d[2].sales).toBe(600000 - 88525);
  });

  test('best and worst sellers, categories, payment methods, top customers', async () => {
    const range = { from: '2026-12-01', to: '2026-12-31' };
    const best = await productPerformance(db, range);
    expect(best.map((p) => [p.name, p.unitsSold])).toEqual([['Tote', 3], ['Wallet', 3]]);
    expect(best.find((p) => p.name === 'Tote')!.revenue).toBe(500000 + Math.round((250000 * 600000) / 610000));
    const worst = await productPerformance(db, range, { order: 'worst', limit: 1 });
    expect(worst).toHaveLength(1);
    expect((await salesByCategory(db, range))[0]).toMatchObject({ category: 'Bags', units: 6 });
    const pm = await salesByPaymentMethod(db, range);
    expect(pm.map((p) => [p.method, p.total])).toEqual([['cash', 500000], ['mpesa', 100000]]);
    const top = await topCustomers(db, range);
    expect(top.map((t) => t.name)).toEqual(['Mary', 'Jane']);
    expect(top[0]).toMatchObject({ spent: 600000 - 88525, visits: 1 });
    expect(top[1]).toMatchObject({ spent: 500000, visits: 1 });
  });

  test('items with no sales show up as slow movers', async () => {
    const slow = await slowMovers(db, { from: '2026-12-01', to: '2026-12-31' });
    expect(slow.map((s) => [s.name, s.stockQty, s.costValue])).toEqual([['Belt', 5, 150000]]);
  });
});

describe('profit and loss', () => {
  test('sales minus cost minus business expenses; drawings shown separately', async () => {
    freezeTime('2026-12-05T10:00:00');
    await createSale(db, { items: [{ variantId: tote, qty: 2 }], payments: [{ method: 'cash', amount: 500000 }] }); // profit 300000
    await createExpense(db, { categoryId: await cat('Rent'), amount: 100000, method: 'bank', date: '2026-12-01' });
    await createExpense(db, { categoryId: await cat('Transport'), amount: 20000, method: 'cash', date: '2026-12-06' });
    await createExpense(db, { categoryId: await cat('Owner drawings'), amount: 70000, method: 'cash', date: '2026-12-07' });
    await createExpense(db, { categoryId: await cat('Rent'), amount: 999, method: 'cash', date: '2027-01-01' }); // other period
    const pl = await profitAndLoss(db, { from: '2026-12-01', to: '2026-12-31' });
    expect(pl).toMatchObject({ netSales: 500000, costOfGoods: 200000, grossProfit: 300000, totalExpenses: 120000, netProfit: 180000, drawings: 70000 });
    expect(pl.expenses.map((e) => [e.name, e.total])).toEqual([['Rent', 100000], ['Transport', 20000]]);
  });
});

describe('who owes what', () => {
  test('receivables with ageing buckets, and payments reduce them', async () => {
    const a = await createCustomer(db, { name: 'Alice' });
    const b = await createCustomer(db, { name: 'Bob' });
    freezeTime('2026-08-01T10:00:00'); // ~142 days before 2026-12-21: over 90
    await createSale(db, { customerId: a, items: [{ variantId: wallet, qty: 1 }], payments: [] }); // 90000
    freezeTime('2026-10-20T10:00:00'); // 62 days: 61-90
    await createSale(db, { customerId: b, items: [{ variantId: wallet, qty: 2 }], payments: [] }); // 180000
    freezeTime('2026-12-10T10:00:00'); // 11 days: current
    await createSale(db, { customerId: a, items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 50000 }], dueDate: '2026-12-15' }); // owes 200000
    const r = await receivables(db, '2026-12-21');
    expect(r.total).toBe(90000 + 180000 + 200000);
    expect(r.rows.map((x) => [x.name, x.balance, x.daysOverdue])).toEqual([['Alice', 290000, 142], ['Bob', 180000, 62]]);
    expect(r.ageing).toEqual({ current: 200000, d31_60: 0, d61_90: 180000, over90: 90000 });
    const late = await overdueSales(db, '2026-12-21');
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ customerName: 'Alice', owing: 200000, daysLate: 6 });
    expect(await overdueSales(db, '2026-12-15')).toHaveLength(0); // due today is not yet late
    await receiveCustomerPayment(db, { customerId: a, amount: 290000, method: 'cash' });
    expect((await receivables(db, '2026-12-21')).rows.map((x) => x.name)).toEqual(['Bob']);
    expect(await overdueSales(db, '2026-12-21')).toHaveLength(0);
  });
});

test('dashboard pulls it all together', async () => {
  const supplier = await createSupplier(db, { name: 'S' });
  const jane = await createCustomer(db, { name: 'Jane' });
  freezeTime('2026-12-20T10:00:00');
  await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
  freezeTime('2026-12-21T10:00:00');
  await createSale(db, { customerId: jane, items: [{ variantId: tote, qty: 18 }], payments: [{ method: 'cash', amount: 1000000 }] }); // leaves tote at 2 (low, reorder 3); owes 3500000
  await createPurchase(db, { supplierId: supplier, items: [{ variantId: belt, qty: 1, unitCost: 30000 }] });
  await createExpense(db, { categoryId: await cat('Rent'), amount: 100000, method: 'cash' });
  const d = await dashboard(db, '2026-12-21');
  expect(d.today).toMatchObject({ salesCount: 1, netSales: 4500000 });
  expect(d.yesterdayNetSales).toBe(90000);
  expect(d.month.salesCount).toBe(2);
  expect(d.monthExpenses).toBe(100000);
  expect(d.monthNetProfit).toBe(d.month.grossProfit - 100000);
  expect(d.owedByCustomers).toBe(3500000);
  expect(d.owedToSuppliers).toBe(30000);
  expect(d.lowStockCount).toBe(1);
  expect(d.outOfStockCount).toBe(0);
  expect(d.stock.units).toBe(2 + 19 + 6);
});

test('product and category revenue add up to net sales (sale discounts shared out)', async () => {
  freezeTime('2026-12-09T10:00:00');
  const r = await createSale(db, { items: [{ variantId: wallet, qty: 3 }, { variantId: tote, qty: 1 }], discount: 20000, payments: [{ method: 'cash', amount: 500000 }] });
  const sale = (await getSale(db, r.saleId))!;
  await recordReturn(db, { saleId: r.saleId, items: [{ saleItemId: sale.items[0].id, qty: 1 }] });
  const range = { from: '2026-12-01', to: '2026-12-31' };
  const s = await salesSummary(db, range);
  const perProduct = (await productPerformance(db, range)).reduce((t, p) => t + p.revenue, 0);
  const perCategory = (await salesByCategory(db, range)).reduce((t, c) => t + c.revenue, 0);
  expect(Math.abs(perProduct - s.netSales)).toBeLessThanOrEqual(2);
  expect(Math.abs(perCategory - s.netSales)).toBeLessThanOrEqual(2);
});
