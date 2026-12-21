import { createTestDb, freezeTime, unfreezeTime } from './helpers/testDb';
import { Db } from '../src/db/types';
import {
  createCustomer, updateCustomer, getCustomer, listCustomers, deleteCustomer, restoreCustomer,
  upcomingBirthdays, normalizeBirthday,
  createSupplier, updateSupplier, getSupplier, listSuppliers, archiveSupplier, restoreSupplier,
} from '../src/domain/contacts';
import { toInternational, whatsappLink, smsLink, telLink, phoneKey } from '../src/utils/phone';
import { ValidationError, NotFoundError } from '../src/domain/errors';

let db: Db;
beforeEach(async () => {
  freezeTime('2026-12-21T09:00:00');
  db = await createTestDb();
});
afterEach(() => unfreezeTime());

describe('phone helpers', () => {
  test('international conversion for Kenyan formats', () => {
    expect(toInternational('0712 345 678')).toBe('254712345678');
    expect(toInternational('+254 712-345-678')).toBe('254712345678');
    expect(toInternational('254712345678')).toBe('254712345678');
    expect(toInternational('712345678')).toBe('254712345678');
    expect(toInternational('00447911123456')).toBe('447911123456');
    expect(toInternational('+447911123456')).toBe('447911123456');
    expect(toInternational('123')).toBeNull();
    expect(toInternational('')).toBeNull();
    expect(toInternational(null)).toBeNull();
    expect(phoneKey('0712345678')).toBe(phoneKey('+254712345678'));
  });
  test('links', () => {
    expect(whatsappLink('0712345678', 'Hi there')).toBe('https://wa.me/254712345678?text=Hi%20there');
    expect(whatsappLink('0712345678')).toBe('https://wa.me/254712345678');
    expect(smsLink('0712345678', 'a b')).toBe('sms:+254712345678?body=a%20b');
    expect(telLink('0712345678')).toBe('tel:+254712345678');
    expect(whatsappLink('abc')).toBeNull();
  });
});

describe('customers', () => {
  test('create, read back, update', async () => {
    const id = await createCustomer(db, { name: ' Jane Wanjiru ', phone: '0712 345 678', email: 'jane@example.com', birthday: '1990-03-27', creditLimit: 500000 });
    const c = await getCustomer(db, id);
    expect(c).toMatchObject({ name: 'Jane Wanjiru', phone: '0712 345 678', birthday: '03-27', creditLimit: 500000, balance: 0, totalSpent: 0, salesCount: 0, lastPurchaseAt: null, active: true });
    await updateCustomer(db, id, { name: 'Jane W.', phone: '0712 345 678', notes: 'Prefers red' });
    expect((await getCustomer(db, id))?.notes).toBe('Prefers red');
    expect((await getCustomer(db, id))?.birthday).toBeNull();
    await expect(updateCustomer(db, 999, { name: 'X' })).rejects.toThrow(NotFoundError);
  });

  test('validation', async () => {
    await expect(createCustomer(db, { name: ' ' })).rejects.toThrow('name is required');
    await expect(createCustomer(db, { name: 'A', email: 'nope' })).rejects.toThrow('email');
    await expect(createCustomer(db, { name: 'A', phone: '12' })).rejects.toThrow('phone');
    await expect(createCustomer(db, { name: 'A', birthday: '13-40' })).rejects.toThrow('birthday');
    await expect(createCustomer(db, { name: 'A', birthday: 'soon' })).rejects.toThrow(ValidationError);
    await expect(createCustomer(db, { name: 'A', creditLimit: -5 })).rejects.toThrow('Credit limit');
    expect(normalizeBirthday('2-9')).toBe('02-09');
    expect(normalizeBirthday('')).toBeNull();
  });

  test('duplicate phone numbers are caught however they are written', async () => {
    await createCustomer(db, { name: 'Jane', phone: '0712345678' });
    await expect(createCustomer(db, { name: 'Other', phone: '+254 712 345 678' })).rejects.toThrow('Jane already has this phone number');
    const other = await createCustomer(db, { name: 'Other', phone: '0722000111' });
    await expect(updateCustomer(db, other, { name: 'Other', phone: '254712345678' })).rejects.toThrow('already has');
    await updateCustomer(db, other, { name: 'Other', phone: '0722000111' }); // own number is fine
  });

  test('search and ordering', async () => {
    await createCustomer(db, { name: 'brenda', phone: '0700111222' });
    await createCustomer(db, { name: 'Alice', phone: '0700333444', email: 'alice@shop.co.ke' });
    await createCustomer(db, { name: 'Carol' });
    expect((await listCustomers(db)).map((c) => c.name)).toEqual(['Alice', 'brenda', 'Carol']);
    expect((await listCustomers(db, { search: '0700' })).map((c) => c.name)).toEqual(['Alice', 'brenda']);
    expect((await listCustomers(db, { search: 'shop.co' })).map((c) => c.name)).toEqual(['Alice']);
    expect((await listCustomers(db, { search: 'BREN' })).map((c) => c.name)).toEqual(['brenda']);
    expect(await listCustomers(db, { search: '%' })).toHaveLength(0);
  });

  test('delete removes unused customers and archives ones with history', async () => {
    const lonely = await createCustomer(db, { name: 'Lonely' });
    expect(await deleteCustomer(db, lonely)).toBe('deleted');
    expect(await getCustomer(db, lonely)).toBeNull();

    const buyer = await createCustomer(db, { name: 'Buyer' });
    await db.run(
      `INSERT INTO sales (receipt_no, customer_id, subtotal, total, amount_paid, status, created_at) VALUES ('R1', ?, 100, 100, 100, 'completed', ?)`,
      [buyer, '2026-12-01T10:00:00'],
    );
    expect(await deleteCustomer(db, buyer)).toBe('archived');
    expect((await listCustomers(db)).map((c) => c.name)).toEqual([]);
    expect((await listCustomers(db, { includeInactive: true })).map((c) => c.name)).toEqual(['Buyer']);
    await restoreCustomer(db, buyer);
    expect((await listCustomers(db)).map((c) => c.name)).toEqual(['Buyer']);

    await db.run(
      `INSERT INTO sales (receipt_no, customer_id, subtotal, total, amount_paid, status, created_at) VALUES ('R2', ?, 500, 500, 0, 'completed', ?)`,
      [buyer, '2026-12-02T10:00:00'],
    );
    await expect(deleteCustomer(db, buyer)).rejects.toThrow('still owes');
    await expect(deleteCustomer(db, 5555)).rejects.toThrow(NotFoundError);
  });

  test('balance, total spent and last purchase come from sales', async () => {
    const a = await createCustomer(db, { name: 'A' });
    const b = await createCustomer(db, { name: 'B' });
    const ins = (no: string, cust: number, total: number, paid: number, ret: number, status: string, at: string) =>
      db.run(
        `INSERT INTO sales (receipt_no, customer_id, subtotal, total, amount_paid, returned_total, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [no, cust, total, total, paid, ret, status, at],
      );
    await ins('R1', a, 1000, 400, 0, 'completed', '2026-12-01T10:00:00');
    await ins('R2', a, 2000, 2000, 0, 'completed', '2026-12-05T10:00:00');
    await ins('R3', a, 500, 0, 0, 'voided', '2026-12-06T10:00:00');
    await ins('R4', a, 300, 0, 100, 'completed', '2026-12-07T10:00:00');
    await ins('R5', b, 100, 100, 0, 'completed', '2026-12-07T10:00:00');
    const ca = await getCustomer(db, a);
    expect(ca).toMatchObject({ balance: 600 + 200, totalSpent: 1000 + 2000 + 200, salesCount: 3, lastPurchaseAt: '2026-12-07T10:00:00' });
    expect((await listCustomers(db, { onlyOwing: true })).map((c) => c.name)).toEqual(['A']);
  });

  test('upcoming birthdays', async () => {
    await createCustomer(db, { name: 'Today', birthday: '12-21' });
    await createCustomer(db, { name: 'Soon', birthday: '12-25' });
    await createCustomer(db, { name: 'Later', birthday: '01-15' });
    await createCustomer(db, { name: 'NewYear', birthday: '01-02' });
    const week = await upcomingBirthdays(db, 7, '2026-12-21');
    expect(week.map((w) => [w.name, w.inDays, w.date])).toEqual([['Today', 0, '2026-12-21'], ['Soon', 4, '2026-12-25']]);
    const crossYear = await upcomingBirthdays(db, 14, '2026-12-21');
    expect(crossYear.map((w) => w.name)).toEqual(['Today', 'Soon', 'NewYear']);
    await createCustomer(db, { name: 'Leapling', birthday: '02-29' });
    const feb = await upcomingBirthdays(db, 3, '2027-02-27');
    expect(feb.map((w) => [w.name, w.date])).toEqual([['Leapling', '2027-02-28']]);
  });
});

describe('suppliers', () => {
  test('create, update, search, archive, restore', async () => {
    const id = await createSupplier(db, { name: 'Nairobi Leather Co', contactPerson: 'Peter', phone: '0733 000 111', email: 'sales@nlc.co.ke' });
    await expect(createSupplier(db, { name: 'nairobi leather co' })).rejects.toThrow('already exists');
    await expect(createSupplier(db, { name: '' })).rejects.toThrow('name is required');
    await expect(createSupplier(db, { name: 'X', email: 'bad' })).rejects.toThrow('email');
    const other = await createSupplier(db, { name: 'Zawadi Imports' });
    await updateSupplier(db, id, { name: 'NLC', contactPerson: 'Peter K', phone: '0733 000 111', notes: 'Pays on delivery' });
    await expect(updateSupplier(db, id, { name: 'Zawadi Imports' })).rejects.toThrow('already exists');
    await expect(updateSupplier(db, 999, { name: 'Q' })).rejects.toThrow(NotFoundError);
    expect((await getSupplier(db, id))).toMatchObject({ name: 'NLC', contactPerson: 'Peter K', notes: 'Pays on delivery', email: null });
    expect((await listSuppliers(db, { search: 'peter' })).map((s) => s.name)).toEqual(['NLC']);
    await archiveSupplier(db, other);
    expect((await listSuppliers(db)).map((s) => s.name)).toEqual(['NLC']);
    expect((await listSuppliers(db, { includeInactive: true })).map((s) => s.name)).toEqual(['NLC', 'Zawadi Imports']);
    await restoreSupplier(db, other);
    expect(await listSuppliers(db)).toHaveLength(2);
    await expect(archiveSupplier(db, 999)).rejects.toThrow(NotFoundError);
  });
});
