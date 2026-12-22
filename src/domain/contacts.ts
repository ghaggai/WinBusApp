import { Db } from '../db/types';
import { nowStamp, todayDate, addDays } from '../utils/time';
import { phoneKey } from '../utils/phone';
import { NotFoundError, ValidationError, cleanText, requireNonNegativeInt } from './errors';

/* ------------------------------------------------------------------ */
/* Customers                                                          */
/* ------------------------------------------------------------------ */

export interface CustomerInput {
  name: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;
  /** 'MM-DD' or 'YYYY-MM-DD' (year is dropped). */
  birthday?: string | null;
  /** Max amount they may owe on credit, in minor units. 0 or omitted = no limit. */
  creditLimit?: number;
}

export interface Customer {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  birthday: string | null;
  creditLimit: number;
  active: boolean;
  createdAt: string;
}

export interface CustomerSummary extends Customer {
  balance: number; // what they currently owe
  totalSpent: number; // net of returns, completed sales only
  salesCount: number;
  lastPurchaseAt: string | null;
}

export function normalizeBirthday(input: string | null | undefined): string | null {
  const t = cleanText(input);
  if (!t) return null;
  const m = /^(?:\d{4}-)?(\d{1,2})-(\d{1,2})$/.exec(t);
  if (!m) throw new ValidationError('Birthday must look like 03-27 (month-day)');
  const mm = Number(m[1]);
  const dd = Number(m[2]);
  const maxDays = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (mm < 1 || mm > 12 || dd < 1 || dd > maxDays[mm - 1]) throw new ValidationError('That birthday is not a real date');
  return `${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
}

async function assertPhoneFree(db: Db, phone: string | null, exceptId: number): Promise<void> {
  const key = phoneKey(phone);
  if (!key) return;
  const rows = await db.all<{ id: number; name: string; phone: string | null }>(
    'SELECT id, name, phone FROM customers WHERE phone IS NOT NULL AND id <> ?',
    [exceptId],
  );
  const dup = rows.find((r) => phoneKey(r.phone) === key);
  if (dup) throw new ValidationError(`${dup.name} already has this phone number`);
}

function validateCustomer(input: CustomerInput) {
  const name = cleanText(input.name);
  if (!name) throw new ValidationError('Customer name is required');
  const email = cleanText(input.email);
  if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new ValidationError('That email address does not look right');
  const phone = cleanText(input.phone);
  if (phone && !phoneKey(phone)) throw new ValidationError('That phone number does not look right');
  return {
    name,
    phone,
    email,
    address: cleanText(input.address),
    notes: cleanText(input.notes),
    birthday: normalizeBirthday(input.birthday),
    creditLimit: requireNonNegativeInt(input.creditLimit ?? 0, 'Credit limit'),
  };
}

export async function createCustomer(db: Db, input: CustomerInput): Promise<number> {
  const c = validateCustomer(input);
  return db.transaction(async () => {
    await assertPhoneFree(db, c.phone, -1);
    const now = nowStamp();
    const r = await db.run(
      `INSERT INTO customers (name, phone, email, address, notes, birthday, credit_limit, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [c.name, c.phone, c.email, c.address, c.notes, c.birthday, c.creditLimit, now, now],
    );
    return r.lastInsertRowId;
  });
}

export async function updateCustomer(db: Db, id: number, input: CustomerInput): Promise<void> {
  const c = validateCustomer(input);
  await db.transaction(async () => {
    await assertPhoneFree(db, c.phone, id);
    const r = await db.run(
      `UPDATE customers SET name = ?, phone = ?, email = ?, address = ?, notes = ?, birthday = ?, credit_limit = ?, updated_at = ?
        WHERE id = ?`,
      [c.name, c.phone, c.email, c.address, c.notes, c.birthday, c.creditLimit, nowStamp(), id],
    );
    if (r.changes === 0) throw new NotFoundError('Customer');
  });
}

const CUSTOMER_SELECT = `
  SELECT c.*,
    COALESCE((SELECT SUM(s.total - s.returned_total - s.amount_paid) FROM sales s
               WHERE s.customer_id = c.id AND s.status = 'completed'), 0) AS balance,
    COALESCE((SELECT SUM(s.total - s.returned_total) FROM sales s
               WHERE s.customer_id = c.id AND s.status = 'completed'), 0) AS total_spent,
    (SELECT COUNT(*) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed') AS sales_count,
    (SELECT MAX(s.created_at) FROM sales s WHERE s.customer_id = c.id AND s.status = 'completed') AS last_purchase_at
  FROM customers c`;

function mapCustomer(r: any): CustomerSummary {
  return {
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    address: r.address,
    notes: r.notes,
    birthday: r.birthday,
    creditLimit: r.credit_limit,
    active: !!r.active,
    createdAt: r.created_at,
    balance: r.balance,
    totalSpent: r.total_spent,
    salesCount: r.sales_count,
    lastPurchaseAt: r.last_purchase_at,
  };
}

export async function getCustomer(db: Db, id: number): Promise<CustomerSummary | null> {
  const r = await db.first<any>(`${CUSTOMER_SELECT} WHERE c.id = ?`, [id]);
  return r ? mapCustomer(r) : null;
}

export async function listCustomers(
  db: Db,
  opts: { search?: string; onlyOwing?: boolean; includeInactive?: boolean; limit?: number } = {},
): Promise<CustomerSummary[]> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (!opts.includeInactive) where.push('c.active = 1');
  if (opts.search && opts.search.trim()) {
    const t = `%${opts.search.trim().replace(/[\\%_]/g, (ch) => '\\' + ch)}%`;
    where.push(`(c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\' OR c.email LIKE ? ESCAPE '\\')`);
    params.push(t, t, t);
  }
  const rows = await db.all<any>(
    `${CUSTOMER_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.name COLLATE NOCASE LIMIT ?`,
    [...params, opts.limit ?? 1000],
  );
  const list = rows.map(mapCustomer);
  return opts.onlyOwing ? list.filter((c) => c.balance > 0).sort((a, b) => b.balance - a.balance) : list;
}

/** Customers with a birthday in the next `days` days (including today). */
export async function upcomingBirthdays(db: Db, days = 7, from: string = todayDate()): Promise<(Customer & { date: string; inDays: number })[]> {
  const rows = await db.all<any>('SELECT * FROM customers WHERE active = 1 AND birthday IS NOT NULL');
  const out: (Customer & { date: string; inDays: number })[] = [];
  for (let i = 0; i <= days; i++) {
    const day = addDays(from, i);
    const md = day.slice(5);
    for (const r of rows) {
      // 29 Feb birthdays are celebrated on 28 Feb in non-leap years.
      const leapFix = r.birthday === '02-29' && md === '02-28' && !isLeap(Number(day.slice(0, 4)));
      if (r.birthday === md || leapFix) {
        out.push({ ...mapCustomer({ ...r, balance: 0, total_spent: 0, sales_count: 0, last_purchase_at: null }), date: day, inDays: i });
      }
    }
  }
  return out;
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

/** Customers with sales are archived; customers with no history are deleted outright. */
export async function deleteCustomer(db: Db, id: number): Promise<'deleted' | 'archived'> {
  return db.transaction(async () => {
    const c = await db.first('SELECT id FROM customers WHERE id = ?', [id]);
    if (!c) throw new NotFoundError('Customer');
    const open = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND status IN ('open', 'ready')", [id]);
    if ((open?.n ?? 0) > 0) throw new ValidationError('This customer has an open order. Finish or cancel it first.');
    const used = await db.first<{ n: number }>('SELECT COUNT(*) AS n FROM sales WHERE customer_id = ?', [id]);
    if ((used?.n ?? 0) > 0) {
      const bal = await getCustomer(db, id);
      if ((bal?.balance ?? 0) > 0) throw new ValidationError('This customer still owes money. Collect or settle the balance first.');
      await db.run('UPDATE customers SET active = 0, updated_at = ? WHERE id = ?', [nowStamp(), id]);
      return 'archived' as const;
    }
    await db.run('DELETE FROM customers WHERE id = ?', [id]);
    return 'deleted' as const;
  });
}

export async function restoreCustomer(db: Db, id: number): Promise<void> {
  const r = await db.run('UPDATE customers SET active = 1, updated_at = ? WHERE id = ?', [nowStamp(), id]);
  if (r.changes === 0) throw new NotFoundError('Customer');
}

/* ------------------------------------------------------------------ */
/* Suppliers                                                          */
/* ------------------------------------------------------------------ */

export interface SupplierInput {
  name: string;
  contactPerson?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  notes?: string | null;
}

export interface Supplier {
  id: number;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  active: boolean;
}

function validateSupplier(input: SupplierInput) {
  const name = cleanText(input.name);
  if (!name) throw new ValidationError('Supplier name is required');
  const email = cleanText(input.email);
  if (email && !/^\S+@\S+\.\S+$/.test(email)) throw new ValidationError('That email address does not look right');
  const phone = cleanText(input.phone);
  if (phone && !phoneKey(phone)) throw new ValidationError('That phone number does not look right');
  return {
    name,
    contactPerson: cleanText(input.contactPerson),
    phone,
    email,
    address: cleanText(input.address),
    notes: cleanText(input.notes),
  };
}

function mapSupplier(r: any): Supplier {
  return {
    id: r.id,
    name: r.name,
    contactPerson: r.contact_person,
    phone: r.phone,
    email: r.email,
    address: r.address,
    notes: r.notes,
    active: !!r.active,
  };
}

export async function createSupplier(db: Db, input: SupplierInput): Promise<number> {
  const s = validateSupplier(input);
  const dup = await db.first('SELECT id FROM suppliers WHERE name = ? COLLATE NOCASE AND active = 1', [s.name]);
  if (dup) throw new ValidationError(`A supplier called "${s.name}" already exists`);
  const now = nowStamp();
  const r = await db.run(
    `INSERT INTO suppliers (name, contact_person, phone, email, address, notes, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [s.name, s.contactPerson, s.phone, s.email, s.address, s.notes, now, now],
  );
  return r.lastInsertRowId;
}

export async function updateSupplier(db: Db, id: number, input: SupplierInput): Promise<void> {
  const s = validateSupplier(input);
  const dup = await db.first('SELECT id FROM suppliers WHERE name = ? COLLATE NOCASE AND active = 1 AND id <> ?', [s.name, id]);
  if (dup) throw new ValidationError(`A supplier called "${s.name}" already exists`);
  const r = await db.run(
    `UPDATE suppliers SET name = ?, contact_person = ?, phone = ?, email = ?, address = ?, notes = ?, updated_at = ? WHERE id = ?`,
    [s.name, s.contactPerson, s.phone, s.email, s.address, s.notes, nowStamp(), id],
  );
  if (r.changes === 0) throw new NotFoundError('Supplier');
}

export async function getSupplier(db: Db, id: number): Promise<Supplier | null> {
  const r = await db.first<any>('SELECT * FROM suppliers WHERE id = ?', [id]);
  return r ? mapSupplier(r) : null;
}

export async function listSuppliers(db: Db, opts: { search?: string; includeInactive?: boolean } = {}): Promise<Supplier[]> {
  const where: string[] = [];
  const params: string[] = [];
  if (!opts.includeInactive) where.push('active = 1');
  if (opts.search && opts.search.trim()) {
    const t = `%${opts.search.trim().replace(/[\\%_]/g, (ch) => '\\' + ch)}%`;
    where.push(`(name LIKE ? ESCAPE '\\' OR contact_person LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')`);
    params.push(t, t, t);
  }
  const rows = await db.all<any>(
    `SELECT * FROM suppliers ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY name COLLATE NOCASE`,
    params,
  );
  return rows.map(mapSupplier);
}

/** Archive a supplier (history is kept; they just stop appearing in pickers). */
export async function archiveSupplier(db: Db, id: number): Promise<void> {
  const r = await db.run('UPDATE suppliers SET active = 0, updated_at = ? WHERE id = ?', [nowStamp(), id]);
  if (r.changes === 0) throw new NotFoundError('Supplier');
}

export async function restoreSupplier(db: Db, id: number): Promise<void> {
  const r = await db.run('UPDATE suppliers SET active = 1, updated_at = ? WHERE id = ?', [nowStamp(), id]);
  if (r.changes === 0) throw new NotFoundError('Supplier');
}
