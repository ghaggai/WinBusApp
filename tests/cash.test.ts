import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { assertInvariants } from './helpers/invariants';
import { Db } from '../src/db/types';
import { createProduct, getProduct } from '../src/domain/catalog';
import { createCustomer } from '../src/domain/contacts';
import { createSale, getSale, recordReturn, receiveCustomerPayment, voidSale } from '../src/domain/sales';
import { createPurchase, paySupplier } from '../src/domain/purchases';
import { createSupplier } from '../src/domain/contacts';
import {
  listExpenseCategories, addExpenseCategory, renameExpenseCategory, deleteExpenseCategory,
  createExpense, updateExpense, voidExpense, listExpenses, expenseBreakdown,
} from '../src/domain/expenses';
import { cashSummary, expectedCash, closeCashSession, getCashSession, listCashSessions, suggestedOpeningFloat } from '../src/domain/cash';
import { NotFoundError, ValidationError } from '../src/domain/errors';

let db: Db;
let tote: number;
let wallet: number;

beforeEach(async () => {
  freezeTime('2026-12-21T09:00:00');
  db = await createTestDb();
  const mk = async (name: string, cost: number, price: number, stock: number) => {
    const id = await createProduct(db, { name, variants: [{ costPrice: cost, sellingPrice: price, openingStock: stock }] });
    return (await getProduct(db, id))!.variants[0].id;
  };
  tote = await mk('Tote', 100000, 250000, 20);
  wallet = await mk('Wallet', 40000, 90000, 20);
});
afterEach(async () => {
  await assertInvariants(db);
  unfreezeTime();
});

const category = async (name: string) => (await listExpenseCategories(db)).find((c) => c.name === name)!;

describe('expense categories', () => {
  test('defaults are seeded; drawings do not affect profit', async () => {
    const cats = await listExpenseCategories(db);
    expect(cats.map((c) => c.name)).toContain('Rent');
    expect((await category('Owner drawings')).affectsProfit).toBe(false);
    expect((await category('Rent')).affectsProfit).toBe(true);
  });
  test('add, rename, delete (only when unused)', async () => {
    const id = await addExpenseCategory(db, ' Security ');
    await expect(addExpenseCategory(db, 'security')).rejects.toThrow('already exists');
    await expect(addExpenseCategory(db, ' ')).rejects.toThrow('required');
    await renameExpenseCategory(db, id, 'Guard');
    await expect(renameExpenseCategory(db, id, 'rent')).rejects.toThrow('already exists');
    await createExpense(db, { categoryId: id, amount: 100, method: 'cash' });
    await expect(deleteExpenseCategory(db, id)).rejects.toThrow('cannot be deleted');
    const unused = await addExpenseCategory(db, 'Unused');
    await deleteExpenseCategory(db, unused);
    await expect(deleteExpenseCategory(db, unused)).rejects.toThrow(NotFoundError);
  });
});

describe('expenses', () => {
  test('create, edit, void, list and break down', async () => {
    const rent = await category('Rent');
    const transport = await category('Transport');
    const drawings = await category('Owner drawings');
    const e1 = await createExpense(db, { categoryId: rent.id, amount: 2000000, method: 'bank', date: '2026-12-01', description: 'December rent' });
    const e2 = await createExpense(db, { categoryId: transport.id, amount: 50000, method: 'cash', date: '2026-12-10' });
    await createExpense(db, { categoryId: transport.id, amount: 30000, method: 'mpesa', date: '2026-12-11', reference: 'T1' });
    await createExpense(db, { categoryId: drawings.id, amount: 500000, method: 'cash', date: '2026-12-12' });
    const wrong = await createExpense(db, { categoryId: transport.id, amount: 999999, method: 'cash', date: '2026-12-13' });
    await voidExpense(db, wrong, 'Typed wrong amount');
    await updateExpense(db, e2, { categoryId: transport.id, amount: 60000, method: 'cash', date: '2026-12-10', description: 'Boda to supplier' });

    const list = await listExpenses(db, { from: '2026-12-01', to: '2026-12-31' });
    expect(list.map((e) => e.id)).toEqual([4, 3, e2, e1]);
    expect(list.find((e) => e.id === e2)).toMatchObject({ amount: 60000, description: 'Boda to supplier', categoryName: 'Transport' });
    expect(await listExpenses(db, { includeVoided: true })).toHaveLength(5);
    expect((await listExpenses(db, { categoryId: transport.id })).map((e) => e.amount)).toEqual([30000, 60000]);

    const b = await expenseBreakdown(db, '2026-12-01', '2026-12-31');
    expect(b.total).toBe(2000000 + 60000 + 30000 + 500000);
    expect(b.businessTotal).toBe(2000000 + 60000 + 30000);
    expect(b.byCategory[0]).toMatchObject({ name: 'Rent', total: 2000000, count: 1 });
    expect(b.byCategory.find((c) => c.name === 'Owner drawings')?.affectsProfit).toBe(false);
    expect((await expenseBreakdown(db, '2026-11-01', '2026-11-30')).total).toBe(0);
  });

  test('validation and edge cases', async () => {
    const rent = await category('Rent');
    await expect(createExpense(db, { categoryId: rent.id, amount: 0, method: 'cash' })).rejects.toThrow('Amount');
    await expect(createExpense(db, { categoryId: rent.id, amount: 10, method: 'gold' as any })).rejects.toThrow('how this was paid');
    await expect(createExpense(db, { categoryId: 9999, amount: 10, method: 'cash' })).rejects.toThrow('category');
    await expect(createExpense(db, { categoryId: rent.id, amount: 10, method: 'cash', date: '12/12/2026' })).rejects.toThrow('Date');
    const id = await createExpense(db, { categoryId: rent.id, amount: 10, method: 'cash' });
    expect((await listExpenses(db))[0].date).toBe('2026-12-21'); // defaults to today
    await expect(voidExpense(db, id, ' ')).rejects.toThrow('reason');
    await voidExpense(db, id, 'dup');
    await expect(voidExpense(db, id, 'dup')).rejects.toThrow(NotFoundError);
    await expect(updateExpense(db, id, { categoryId: rent.id, amount: 5, method: 'cash' })).rejects.toThrow(NotFoundError);
  });
});

describe('cash summary and daily cash-up', () => {
  /** A busy day touching every kind of money movement. */
  async function busyDay() {
    const jane = await createCustomer(db, { name: 'Jane' });
    const supplier = await createSupplier(db, { name: 'Leather Co' });
    // Earlier credit sale, collected today
    freezeTime('2026-12-10T10:00:00');
    await createSale(db, { customerId: jane, items: [{ variantId: tote, qty: 1 }], payments: [] }); // R00001: owes 250000
    freezeTime('2026-12-21T08:00:00');
    // Today's sales
    const s1 = await createSale(db, { items: [{ variantId: tote, qty: 2 }], payments: [{ method: 'cash', amount: 500000 }] }); // R00002
    await createSale(db, { items: [{ variantId: wallet, qty: 3 }], payments: [{ method: 'mpesa', amount: 270000, reference: 'M1' }] }); // R00003
    await createSale(db, { items: [{ variantId: tote, qty: 1 }, { variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 100000 }, { method: 'mpesa', amount: 240000 }] }); // R00004 total 340000
    // Debt collected in cash
    await receiveCustomerPayment(db, { customerId: jane, amount: 150000, method: 'cash' });
    // A return paid back in cash
    const sale1 = (await getSale(db, s1.saleId))!;
    await recordReturn(db, { saleId: s1.saleId, items: [{ saleItemId: sale1.items[0].id, qty: 1 }], refundMethod: 'cash' }); // refund 250000
    // Cancelled sale (cash)
    const s5 = await createSale(db, { items: [{ variantId: wallet, qty: 1 }], payments: [{ method: 'cash', amount: 90000 }] });
    await voidSale(db, { saleId: s5.saleId, reason: 'Oops' });
    // Expenses and supplier
    const transport = await category('Transport');
    await createExpense(db, { categoryId: transport.id, amount: 20000, method: 'cash' });
    await createExpense(db, { categoryId: transport.id, amount: 10000, method: 'mpesa' });
    const drawings = await category('Owner drawings');
    await createExpense(db, { categoryId: drawings.id, amount: 100000, method: 'cash' });
    await createPurchase(db, { supplierId: supplier, items: [{ variantId: tote, qty: 1, unitCost: 100000 }], payments: [{ method: 'cash', amount: 30000 }] });
    await paySupplier(db, { supplierId: supplier, amount: 20000, method: 'bank' });
    return { jane };
  }

  test('summary groups every movement by type and method', async () => {
    await busyDay();
    const s = await cashSummary(db, '2026-12-21');
    expect(s.salesReceived).toMatchObject({ cash: 500000 + 100000 + 90000, mpesa: 270000 + 240000, card: 0 });
    expect(s.debtCollected.cash).toBe(150000);
    expect(s.refundsPaid.cash).toBe(250000 + 90000); // the return and the cancelled sale
    expect(s.expensesPaid).toMatchObject({ cash: 20000 + 100000, mpesa: 10000 });
    expect(s.suppliersPaid).toMatchObject({ cash: 30000, bank: 20000 });
    expect(s.net.cash).toBe(690000 + 150000 - 340000 - 120000 - 30000); // 350000
    expect(s.net.mpesa).toBe(510000 - 10000);
    expect(s.net.bank).toBe(-20000);
    // Earlier days only show their own movements
    const early = await cashSummary(db, '2026-12-10');
    expect(early.salesReceived.cash).toBe(0);
    expect((await cashSummary(db, '2026-12-22')).net.cash).toBe(0);
  });

  test('expected cash includes the opening float; closing records any difference', async () => {
    await busyDay();
    expect(await expectedCash(db, '2026-12-21', 100000)).toBe(450000);
    const short = await closeCashSession(db, { date: '2026-12-21', openingFloat: 100000, countedCash: 440000, notes: 'Short 100' });
    expect(short).toMatchObject({ expectedCash: 450000, countedCash: 440000, difference: -10000, openingFloat: 100000, notes: 'Short 100' });
    // Re-closing the same day replaces the earlier count
    const fixed = await closeCashSession(db, { date: '2026-12-21', openingFloat: 100000, countedCash: 450000 });
    expect(fixed.difference).toBe(0);
    expect(await listCashSessions(db)).toHaveLength(1);
    expect((await getCashSession(db, '2026-12-21'))?.countedCash).toBe(450000);
    expect(await getCashSession(db, '2026-12-20')).toBeNull();
  });

  test('suggested opening float is the previous count', async () => {
    expect(await suggestedOpeningFloat(db, '2026-12-21')).toBe(0);
    await closeCashSession(db, { date: '2026-12-19', openingFloat: 0, countedCash: 120000 });
    await closeCashSession(db, { date: '2026-12-20', openingFloat: 120000, countedCash: 150000 });
    expect(await suggestedOpeningFloat(db, '2026-12-21')).toBe(150000);
    expect(await suggestedOpeningFloat(db, '2026-12-20')).toBe(120000);
  });

  test('validation', async () => {
    await expect(closeCashSession(db, { date: 'today', openingFloat: 0, countedCash: 0 })).rejects.toThrow('Date');
    await expect(closeCashSession(db, { date: '2026-12-21', openingFloat: -1, countedCash: 0 })).rejects.toThrow(ValidationError);
    await expect(closeCashSession(db, { date: '2026-12-21', openingFloat: 0, countedCash: 1.5 })).rejects.toThrow('Counted cash');
  });
});
