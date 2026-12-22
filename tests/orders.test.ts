import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { createProduct, getProduct, listProducts } from '../src/domain/catalog';
import { createCustomer } from '../src/domain/contacts';
import { createOrder, addDeposit, completeOrder, cancelOrder, getOrder } from '../src/domain/orders';
import { createSale, getSale, voidSale } from '../src/domain/sales';
import { cashSummary } from '../src/domain/cash';
import { profitAndLoss } from '../src/domain/reports';
import { createDiscountCode, loyaltyFor, saveLoyaltySettings } from '../src/domain/promos';
import { createBackup, restoreBackup } from '../src/domain/backup';
import { csvCell } from '../src/domain/exports';
import { parseMpesa } from '../src/utils/mpesa';
import { Db } from '../src/db/types';

let db: Db;
let customer: number;
beforeEach(async () => {
  freezeTime('2026-12-22T10:00:00');
  db = await createTestDb();
  customer = await createCustomer(db, { name: 'Jane', phone: '0712345678' });
});
afterEach(unfreezeTime);

const day = { from: '2026-12-22', to: '2026-12-22' };

test('custom order: deposit counts once in cash and pays toward the final sale', async () => {
  const id = await createOrder(db, { customerId: customer, description: 'Leather tote', total: 500000, cost: 200000, deposit: { method: 'cash', amount: 200000 } });
  expect((await getOrder(db, id))!.balance).toBe(300000);
  expect((await cashSummary(db, day.from)).net.cash).toBe(200000);
  const { saleId } = await completeOrder(db, id, { payments: [{ method: 'mpesa', amount: 300000 }] });
  const sale = (await getSale(db, saleId))!;
  expect(sale.total).toBe(500000);
  expect(sale.balance).toBe(0);
  const cash = await cashSummary(db, day.from);
  expect(cash.net.cash).toBe(200000);
  expect(cash.net.mpesa).toBe(300000);
  expect((await profitAndLoss(db, day)).netProfit).toBe(300000);
  expect(await listProducts(db)).toHaveLength(0); // custom item stays out of the catalogue
  await voidSale(db, { saleId, reason: 'mistake' });
  expect((await cashSummary(db, day.from)).net.cash).toBe(0);
});

test('cancelling an order can refund or keep the deposit', async () => {
  const a = await createOrder(db, { customerId: customer, description: 'A', total: 1000, deposit: { method: 'cash', amount: 400 } });
  const b = await createOrder(db, { customerId: customer, description: 'B', total: 1000, deposit: { method: 'cash', amount: 300 } });
  await expect(addDeposit(db, a, { method: 'cash', amount: 700 })).rejects.toThrow('left to pay');
  await cancelOrder(db, a, { refund: true });
  await cancelOrder(db, b, { refund: false });
  expect((await cashSummary(db, day.from)).net.cash).toBe(300);
  expect((await profitAndLoss(db, day)).otherIncome).toBe(300);
});

test('discount codes and loyalty points come off the total', async () => {
  const p = await createProduct(db, { name: 'Bag', variants: [{ costPrice: 50000, sellingPrice: 100000, openingStock: 10 }] });
  const variantId = (await getProduct(db, p))!.variants[0].id;
  await saveLoyaltySettings(db, { enabled: true, spendPerPoint: 10000, pointValue: 100 });
  await createDiscountCode(db, { code: 'save10', kind: 'percent', value: 10 });
  const first = await createSale(db, { customerId: customer, items: [{ variantId, qty: 1 }], discountCode: 'SAVE10', payments: [{ method: 'cash', amount: 90000 }] });
  expect(first.total).toBe(90000);
  expect((await loyaltyFor(db, customer)).points).toBe(9);
  const second = await createSale(db, { customerId: customer, items: [{ variantId, qty: 1 }], redeemPoints: 9, payments: [{ method: 'cash', amount: 99100 }] });
  expect(second.total).toBe(99100);
  expect((await loyaltyFor(db, customer)).points).toBe(9); // 1,891 spent = 18 earned, 9 used
  await expect(createSale(db, { customerId: customer, items: [{ variantId, qty: 1 }], redeemPoints: 50, payments: [] })).rejects.toThrow('only has');
});

test('orders survive backup and restore', async () => {
  await createOrder(db, { customerId: customer, description: 'A', total: 1000, deposit: { method: 'cash', amount: 400 } });
  const other = await createTestDb();
  await restoreBackup(other, JSON.parse(JSON.stringify(await createBackup(db))));
  expect((await getOrder(other, 1))!.deposited).toBe(400);
});

test('csv cells and M-Pesa messages', () => {
  expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  expect(parseMpesa('TLM4K8ABC9 Confirmed. You have received Ksh1,500.00 from JANE 0712345678')).toEqual({ code: 'TLM4K8ABC9', amount: 150000 });
  expect(parseMpesa('hello there').code).toBeNull();
});
