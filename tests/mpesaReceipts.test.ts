import { Db } from '../src/db/types';
import { createProduct, getProduct } from '../src/domain/catalog';
import { createCustomer } from '../src/domain/contacts';
import { createBackup, restoreBackup } from '../src/domain/backup';
import {
  addPastedMessage, getReceipt, ingestMessage, isFresh, listUnclaimed, receiptsForSale,
} from '../src/domain/mpesaReceipts';
import { addDeposit, createOrder } from '../src/domain/orders';
import { createSale, receiveCustomerPayment, voidSale } from '../src/domain/sales';
import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { assertInvariants } from './helpers/invariants';

let db: Db;
let variantId: number;

beforeEach(async () => {
  freezeTime('2026-12-22T12:00:00');
  db = await createTestDb();
  const id = await createProduct(db, { name: 'Bag', variants: [{ costPrice: 20000, sellingPrice: 50000, openingStock: 10 }] });
  variantId = (await getProduct(db, id))!.variants[0].id;
});
afterEach(unfreezeTime);

const sms = (code: string, amount = '500.00', who = 'JD89', at = new Date(2026, 11, 22, 11, 58)) => ({
  source: 'sms' as const,
  title: 'MPESA',
  text: `${code} Confirmed. Ksh${amount} received from ${who}.`,
  postedAt: at.getTime(),
});
const sell = (reference: string) =>
  createSale(db, { items: [{ variantId, qty: 1 }], payments: [{ method: 'mpesa', amount: 50000, reference }] });

test('the same code is stored once, and a fuller alert adds the name', async () => {
  expect(await ingestMessage(db, sms('UCL9M2N4P1'))).toBe(true);
  expect(await ingestMessage(db, sms('UCL9M2N4P1', '500.00', '254712345678 JANE DOE'))).toBe(false);
  const list = await listUnclaimed(db);
  expect(list).toHaveLength(1);
  expect(list[0]).toMatchObject({ amount: 50000, customer: 'JANE DOE 254712345678' });
});

test('newest first; only the last ten minutes auto-fill', async () => {
  await ingestMessage(db, sms('UCL9M2N4P1', '100', 'AB12', new Date(2026, 11, 22, 11, 40)));
  await ingestMessage(db, sms('UCL9M2N4P2'));
  await ingestMessage(db, sms('UCL9M2N4P3', '100', 'AB12', new Date(2026, 11, 19)));
  const list = await listUnclaimed(db);
  expect(list.map((r) => r.transactionCode)).toEqual(['UCL9M2N4P2', 'UCL9M2N4P1']);
  expect(list.map((r) => isFresh(r))).toEqual([true, false]);
});

test('saving a sale claims the receipt and a code cannot be used twice', async () => {
  await ingestMessage(db, sms('UCL9M2N4P1'));
  const sale = await sell('ucl9m2n4p1');
  expect(await listUnclaimed(db)).toEqual([]);
  expect((await receiptsForSale(db, sale.saleId))[0]).toMatchObject({ transactionCode: 'UCL9M2N4P1', status: 'claimed' });
  await expect(sell('UCL9M2N4P1')).rejects.toThrow(`already recorded on receipt ${sale.receiptNo}`);
  await assertInvariants(db);
});

test('cancelling the sale frees the payment for the corrected one', async () => {
  await ingestMessage(db, sms('UCL9M2N4P1'));
  const sale = await sell('UCL9M2N4P1');
  await voidSale(db, { saleId: sale.saleId, reason: 'wrong item' });
  expect(await listUnclaimed(db)).toHaveLength(1);
  await sell('UCL9M2N4P1');
  expect(await listUnclaimed(db)).toEqual([]);
});

test('a code typed by hand before the alert arrives is not offered again', async () => {
  await sell('UCL9M2N4P1');
  await ingestMessage(db, sms('UCL9M2N4P1'));
  expect(await listUnclaimed(db)).toEqual([]);
});

test('debt payments and order deposits claim receipts too', async () => {
  const customerId = await createCustomer(db, { name: 'Ann' });
  await createSale(db, { customerId, items: [{ variantId, qty: 1 }], payments: [] });
  await ingestMessage(db, sms('UCL9M2N4P1'));
  await receiveCustomerPayment(db, { customerId, amount: 50000, method: 'mpesa', reference: 'UCL9M2N4P1' });
  await ingestMessage(db, sms('UCL9M2N4P2'));
  const orderId = await createOrder(db, { customerId, description: 'Custom bag', total: 90000 });
  await addDeposit(db, orderId, { method: 'mpesa', amount: 50000, reference: 'UCL9M2N4P2' });
  expect(await listUnclaimed(db)).toEqual([]);
  await expect(addDeposit(db, orderId, { method: 'mpesa', amount: 100, reference: 'UCL9M2N4P2' })).rejects.toThrow('already recorded on an order');
});

test('unreadable business messages are kept; personal ones never are', async () => {
  await ingestMessage(db, { source: 'app', title: 'Payment', text: 'You received a payment', postedAt: Date.now() });
  await ingestMessage(db, { source: 'sms', title: 'MPESA', text: 'UCL9M2N4P1 Confirmed.You have received Ksh5.00 from A B. New M-PESA balance is Ksh9.', postedAt: Date.now() });
  expect(await db.all('SELECT raw_message FROM mpesa_unrecognized')).toEqual([{ raw_message: 'Payment. You received a payment' }]);
});

test('pasting uses the same parser and receipts survive backup and restore', async () => {
  await expect(addPastedMessage(db, 'hello')).rejects.toThrow('not a Till payment');
  const r = await addPastedMessage(db, sms('UCL9M2N4P1').text);
  expect(r.amount).toBe(50000);
  const copy = await createTestDb();
  await restoreBackup(copy, await createBackup(db));
  expect(await getReceipt(copy, 'UCL9M2N4P1')).toMatchObject({ status: 'unclaimed', source: 'paste' });
});

test('a payment spread over two sales is freed once both are cancelled', async () => {
  const customerId = await createCustomer(db, { name: 'Ann' });
  const owe = () => createSale(db, { customerId, items: [{ variantId, qty: 1 }], payments: [] });
  const a = await owe();
  const b = await owe();
  await ingestMessage(db, sms('UCLMNPQRST', '1,000.00'));
  await receiveCustomerPayment(db, { customerId, amount: 100000, method: 'mpesa', reference: 'UCLMNPQRST' });
  await voidSale(db, { saleId: a.saleId, reason: 'x' });
  expect(await listUnclaimed(db)).toEqual([]);
  await voidSale(db, { saleId: b.saleId, reason: 'x' });
  expect(await listUnclaimed(db)).toHaveLength(1);
});
