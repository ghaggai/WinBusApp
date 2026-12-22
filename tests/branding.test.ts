import { LOGO_LONG_URI, LOGO_RASTER_BASE64 } from '../src/brand/logo';
import { invoiceHtml, reportHtml } from '../src/domain/documents';
import { etimsSummaryHtml } from '../src/domain/etims';
import { getBusinessProfile } from '../src/domain/settings';
import { createProduct, getProduct } from '../src/domain/catalog';
import { createSale, getSale } from '../src/domain/sales';
import { escposBytes, fromBase64, toBase64 } from '../src/utils/escpos';
import { createTestDb } from './helpers/testDb';

test('documents carry the Zunkuft logo', async () => {
  const db = await createTestDb();
  const profile = await getBusinessProfile(db);
  const id = await createProduct(db, { name: 'Bag', variants: [{ costPrice: 1, sellingPrice: 100, openingStock: 1 }] });
  const variantId = (await getProduct(db, id))!.variants[0].id;
  const made = await createSale(db, { items: [{ variantId, qty: 1 }], payments: [{ method: 'cash', amount: 100 }] });
  const sale = (await getSale(db, made.saleId))!;
  for (const html of [invoiceHtml(sale, profile), etimsSummaryHtml(sale, profile), reportHtml(profile, 'X', [], [{ rows: [['<b>']] }])]) {
    expect(html).toContain(LOGO_LONG_URI);
  }
  expect(reportHtml(profile, 'X', [], [{ rows: [['<b>']] }])).toContain('&lt;b&gt;');
});

test('the thermal logo decodes to a well formed raster image', () => {
  const raster = fromBase64(LOGO_RASTER_BASE64);
  expect(toBase64(raster)).toBe(LOGO_RASTER_BASE64);
  const [gs, v, zero, mode, xl, xh, yl, yh] = raster;
  expect([gs, v, zero, mode]).toEqual([0x1d, 0x76, 0x30, 0]);
  expect(raster.length).toBe(8 + (xl + xh * 256) * (yl + yh * 256));
  expect(escposBytes('A', raster)).toEqual(expect.arrayContaining([0x1d, 0x76, 0x30]));
});
