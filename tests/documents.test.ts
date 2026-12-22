import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { Db } from '../src/db/types';
import { createProduct, getProduct } from '../src/domain/catalog';
import { createCustomer } from '../src/domain/contacts';
import { createSale, getSale, customerStatement, voidSale } from '../src/domain/sales';
import { getBusinessProfile, saveBusinessProfile } from '../src/domain/settings';
import { esc, receiptText, receiptMessage, invoiceHtml, statementHtml, reminderMessage, birthdayMessage } from '../src/domain/documents';

let db: Db;
let tote: number;
beforeEach(async () => {
  freezeTime('2026-12-21T09:30:00');
  db = await createTestDb();
  const p = await createProduct(db, { name: 'Leather <Tote> & Co', variants: [{ costPrice: 100000, sellingPrice: 250000, openingStock: 10 }] });
  tote = (await getProduct(db, p))!.variants[0].id;
});
afterEach(() => unfreezeTime());

test('esc neutralises HTML', () => {
  expect(esc(`<img src=x onerror="a('b')">&`)).toBe('&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  expect(esc(null)).toBe('');
});

test('plain receipt: placeholders by default, real branding once saved', async () => {
  const jane = await createCustomer(db, { name: 'Jane Wanjiru' });
  const r = await createSale(db, { customerId: jane, items: [{ variantId: tote, qty: 2, discount: 10000 }], discount: 5000, payments: [{ method: 'mpesa', amount: 300000, reference: 'QX1' }], dueDate: '2027-01-05' });
  const sale = (await getSale(db, r.saleId))!;
  let txt = receiptText(sale, await getBusinessProfile(db));
  expect(txt.split('\n')[0]).toBe('Zunkuft Enterprises');
  expect(txt).toContain('Receipt: R00001');
  expect(txt).toContain('21 Dec 2026, 09:30');
  expect(txt).toContain('Customer: Jane Wanjiru');
  expect(txt).toContain('TOTAL');
  expect(txt).toContain('KSh 4,850');
  expect(txt).toContain('Paid M-Pesa');
  expect(txt).toContain('BALANCE DUE');
  expect(txt).toContain('KSh 1,850');
  expect(txt).toContain('Due: 5 Jan 2027');
  expect(txt).toContain('Thank you for shopping with us!');
  expect(Math.max(...txt.split('\n').map((l) => l.length))).toBeLessThanOrEqual(34);

  await saveBusinessProfile(db, { name: 'Win Bags', tagline: 'Style that lasts', phone: '0700 123 456', address: 'Moi Ave, Nairobi', paymentInstructions: 'Till 123456', receiptFooter: 'Karibu tena!' });
  txt = receiptText(sale, await getBusinessProfile(db));
  expect(txt.split('\n').slice(0, 4)).toEqual(['Win Bags', 'Style that lasts', 'Moi Ave, Nairobi', 'Tel: 0700 123 456']);
  expect(txt).toContain('Till 123456');
  expect(txt).toContain('Karibu tena!');
  expect(receiptMessage(sale, await getBusinessProfile(db)).startsWith('Hello Jane,\n')).toBe(true);
});

test('invoice vs receipt, escaping, cancelled stamp', async () => {
  await saveBusinessProfile(db, { name: 'Win <Bags>', vatEnabled: true, vatRate: 16, paymentInstructions: 'Till 1', logoUri: 'file:///logo.png' });
  const jane = await createCustomer(db, { name: 'Jane "J" <b>', phone: '0712345678' });
  const unpaid = await createSale(db, { customerId: jane, items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 100000 }], notes: '<script>x</script>' });
  const profile = await getBusinessProfile(db);
  const html = invoiceHtml((await getSale(db, unpaid.saleId))!, profile);
  expect(html).toContain('INVOICE');
  expect(html).toContain('Win &lt;Bags&gt;');
  expect(html).toContain('Jane &quot;J&quot; &lt;b&gt;');
  expect(html).toContain('Leather &lt;Tote&gt; &amp; Co');
  expect(html).not.toContain('<script>');
  expect(html).toContain('src="file:///logo.png"');
  expect(html).toContain('Balance due');
  expect(html).toContain('How to pay');
  expect(html).toContain('VAT included (16%)');

  const paid = await createSale(db, { items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 250000 }] });
  const rec = invoiceHtml((await getSale(db, paid.saleId))!, profile);
  expect(rec).toContain('RECEIPT');
  expect(rec).not.toContain('Balance due');
  await voidSale(db, { saleId: paid.saleId, reason: 'x' });
  expect(invoiceHtml((await getSale(db, paid.saleId))!, profile)).toContain('CANCELLED');
});

test('statement and messages', async () => {
  const jane = await createCustomer(db, { name: 'Jane Wanjiru' });
  await createSale(db, { customerId: jane, items: [{ variantId: tote, qty: 1 }], payments: [{ method: 'cash', amount: 50000 }] });
  await saveBusinessProfile(db, { name: 'Win Bags', paymentInstructions: 'Pay to Till 123456.' });
  const profile = await getBusinessProfile(db);
  const st = await customerStatement(db, jane);
  const html = statementHtml('Jane Wanjiru', st, profile, '2026-12-21');
  expect(html).toContain('STATEMENT');
  expect(html).toContain('Sale R00001');
  expect(html).toContain('KSh 2,000');
  expect(html).toContain('Amount due');
  expect(reminderMessage('Jane Wanjiru', 200000, profile, '2027-01-05')).toBe(
    'Hello Jane, this is a friendly reminder from Win Bags that you have an outstanding balance of KSh 2,000 (due 5 Jan 2027). Pay to Till 123456. Thank you!',
  );
  expect(reminderMessage('Jane', 100, profile)).not.toContain('due');
  expect(birthdayMessage('Jane Wanjiru', profile)).toContain('Happy birthday Jane!');
});
