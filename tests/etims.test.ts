import { createProduct, getProduct } from '../src/domain/catalog';
import { receiptText, invoiceHtml } from '../src/domain/documents';
import { awaitingEtims, etimsDetails, setEtimsNumber } from '../src/domain/etims';
import { createSale, getSale } from '../src/domain/sales';
import { getBusinessProfile } from '../src/domain/settings';
import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';

beforeEach(() => freezeTime('2026-12-22T12:00:00'));
afterEach(unfreezeTime);

test('a sale waits for its eTIMS number, which then shows on documents', async () => {
  const db = await createTestDb();
  const pid = await createProduct(db, { name: 'Bag', variants: [{ costPrice: 100, sellingPrice: 50000, openingStock: 5 }] });
  const variantId = (await getProduct(db, pid))!.variants[0].id;
  const make = () => createSale(db, { items: [{ variantId, qty: 2 }], payments: [{ method: 'cash', amount: 100000 }] });
  const a = await make();
  const b = await make();
  const day = { from: '2026-12-22', to: '2026-12-22' };
  expect(await awaitingEtims(db, day)).toHaveLength(2);
  expect(etimsDetails((await getSale(db, a.saleId))!)).toContain('2 x Bag @ 500\nTotal: 1,000');

  await setEtimsNumber(db, a.saleId, ' CU123/45 ');
  await expect(setEtimsNumber(db, b.saleId, 'CU123/45')).rejects.toThrow(a.receiptNo);
  expect((await awaitingEtims(db, day)).map((x) => x.id)).toEqual([b.saleId]);
  const sale = (await getSale(db, a.saleId))!;
  const profile = await getBusinessProfile(db);
  expect(receiptText(sale, profile)).toContain('eTIMS: CU123/45');
  expect(invoiceHtml(sale, profile)).toContain('CU123/45');
});
