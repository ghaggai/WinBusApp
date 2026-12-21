import { Db } from '../db/types';
import { nowStamp } from '../utils/time';
import { NotFoundError, PermissionError, ValidationError, cleanText } from './errors';

export type Role = 'owner' | 'manager' | 'cashier';

export const ROLE_LABELS: Record<Role, string> = { owner: 'Owner', manager: 'Manager', cashier: 'Cashier' };

export type Permission =
  | 'sell'
  | 'view_profit' // cost prices, profit, reports
  | 'manage_products'
  | 'adjust_stock'
  | 'manage_customers'
  | 'record_expenses'
  | 'manage_purchases'
  | 'void_sales'
  | 'give_discounts'
  | 'close_cash'
  | 'manage_users'
  | 'backup'
  | 'edit_settings';

const PERMISSIONS: Record<Role, Permission[]> = {
  owner: [
    'sell', 'view_profit', 'manage_products', 'adjust_stock', 'manage_customers', 'record_expenses',
    'manage_purchases', 'void_sales', 'give_discounts', 'close_cash', 'manage_users', 'backup', 'edit_settings',
  ],
  manager: [
    'sell', 'view_profit', 'manage_products', 'adjust_stock', 'manage_customers', 'record_expenses',
    'manage_purchases', 'void_sales', 'give_discounts', 'close_cash',
  ],
  cashier: ['sell', 'manage_customers'],
};

export function can(role: Role, permission: Permission): boolean {
  return PERMISSIONS[role].includes(permission);
}

export function requirePermission(role: Role, permission: Permission): void {
  if (!can(role, permission)) throw new PermissionError();
}

export interface User {
  id: number;
  name: string;
  role: Role;
  active: boolean;
}

/** Injectable so tests do not need the native crypto module. */
export interface Hasher {
  salt(): string;
  hash(salt: string, pin: string): Promise<string>;
}

// expo-crypto is native, so it is loaded only when the real app first needs it.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const crypto = () => require('expo-crypto') as typeof import('expo-crypto');

export const defaultHasher: Hasher = {
  salt: () => Array.from(crypto().getRandomValues(new Uint8Array(16))).map((b) => b.toString(16).padStart(2, '0')).join(''),
  hash: async (salt, pin) => {
    // Stretch the PIN so a stolen backup is not trivially brute-forced.
    const C = crypto();
    let h = `${salt}:${pin}`;
    for (let i = 0; i < 2000; i++) h = await C.digestStringAsync(C.CryptoDigestAlgorithm.SHA256, `${salt}:${h}`);
    return h;
  },
};

export function validatePin(pin: string): void {
  if (!/^\d{4,8}$/.test(pin)) throw new ValidationError('PIN must be 4 to 8 digits');
}

function mapUser(r: any): User {
  return { id: r.id, name: r.name, role: r.role, active: !!r.active };
}

export async function hasUsers(db: Db): Promise<boolean> {
  const r = await db.first<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE active = 1');
  return (r?.n ?? 0) > 0;
}

export async function createUser(db: Db, input: { name: string; role: Role; pin: string }, hasher: Hasher = defaultHasher): Promise<number> {
  const name = cleanText(input.name);
  if (!name) throw new ValidationError('Name is required');
  if (!(input.role in PERMISSIONS)) throw new ValidationError('Choose a role');
  validatePin(input.pin);
  return db.transaction(async () => {
    const dup = await db.first('SELECT id FROM users WHERE name = ? COLLATE NOCASE AND active = 1', [name]);
    if (dup) throw new ValidationError(`There is already a user called "${name}"`);
    if (input.role !== 'owner' && !(await hasActiveOwner(db))) {
      throw new ValidationError('Create the owner account first');
    }
    const salt = hasher.salt();
    const hash = await hasher.hash(salt, input.pin);
    const now = nowStamp();
    const r = await db.run(
      'INSERT INTO users (name, role, pin_salt, pin_hash, active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
      [name, input.role, salt, hash, now, now],
    );
    return r.lastInsertRowId;
  });
}

async function hasActiveOwner(db: Db, exceptId = -1): Promise<boolean> {
  const r = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND id <> ?", [exceptId]);
  return (r?.n ?? 0) > 0;
}

export async function listUsers(db: Db, includeInactive = false): Promise<User[]> {
  const rows = await db.all<any>(`SELECT * FROM users ${includeInactive ? '' : 'WHERE active = 1'} ORDER BY role = 'owner' DESC, name COLLATE NOCASE`);
  return rows.map(mapUser);
}

/** Check a PIN for a user. Returns the user on success, null on a wrong PIN. */
export async function verifyPin(db: Db, userId: number, pin: string, hasher: Hasher = defaultHasher): Promise<User | null> {
  const r = await db.first<any>('SELECT * FROM users WHERE id = ? AND active = 1', [userId]);
  if (!r) return null;
  const hash = await hasher.hash(r.pin_salt, pin);
  return hash === r.pin_hash ? mapUser(r) : null;
}

export async function changePin(db: Db, userId: number, oldPin: string, newPin: string, hasher: Hasher = defaultHasher): Promise<void> {
  validatePin(newPin);
  const ok = await verifyPin(db, userId, oldPin, hasher);
  if (!ok) throw new ValidationError('The current PIN is not correct');
  await setPin(db, userId, newPin, hasher);
}

/** Reset someone's PIN (the caller must have checked manage_users). */
export async function setPin(db: Db, userId: number, newPin: string, hasher: Hasher = defaultHasher): Promise<void> {
  validatePin(newPin);
  const salt = hasher.salt();
  const hash = await hasher.hash(salt, newPin);
  const r = await db.run('UPDATE users SET pin_salt = ?, pin_hash = ?, updated_at = ? WHERE id = ?', [salt, hash, nowStamp(), userId]);
  if (r.changes === 0) throw new NotFoundError('User');
}

export async function updateUser(db: Db, id: number, input: { name: string; role: Role }): Promise<void> {
  const name = cleanText(input.name);
  if (!name) throw new ValidationError('Name is required');
  await db.transaction(async () => {
    const u = await db.first<any>('SELECT * FROM users WHERE id = ?', [id]);
    if (!u) throw new NotFoundError('User');
    const dup = await db.first('SELECT id FROM users WHERE name = ? COLLATE NOCASE AND active = 1 AND id <> ?', [name, id]);
    if (dup) throw new ValidationError(`There is already a user called "${name}"`);
    if (u.role === 'owner' && input.role !== 'owner' && u.active && !(await hasActiveOwner(db, id))) {
      throw new ValidationError('There must always be at least one owner');
    }
    await db.run('UPDATE users SET name = ?, role = ?, updated_at = ? WHERE id = ?', [name, input.role, nowStamp(), id]);
  });
}

export async function deactivateUser(db: Db, id: number): Promise<void> {
  await db.transaction(async () => {
    const u = await db.first<any>('SELECT * FROM users WHERE id = ? AND active = 1', [id]);
    if (!u) throw new NotFoundError('User');
    if (u.role === 'owner' && !(await hasActiveOwner(db, id))) throw new ValidationError('There must always be at least one owner');
    await db.run('UPDATE users SET active = 0, updated_at = ? WHERE id = ?', [nowStamp(), id]);
  });
}

export async function reactivateUser(db: Db, id: number): Promise<void> {
  const r = await db.run('UPDATE users SET active = 1, updated_at = ? WHERE id = ?', [nowStamp(), id]);
  if (r.changes === 0) throw new NotFoundError('User');
}

/* Simple brute-force slowdown: tracked in memory by the app, pure so it is testable. */
export interface LockoutState {
  failures: number;
  lockedUntil: number; // epoch ms, 0 = not locked
}

export const MAX_ATTEMPTS = 5;
export const LOCKOUT_MS = 30_000;

export function registerFailure(s: LockoutState, nowMs: number): LockoutState {
  const failures = s.failures + 1;
  if (failures >= MAX_ATTEMPTS) return { failures: 0, lockedUntil: nowMs + LOCKOUT_MS };
  return { failures, lockedUntil: s.lockedUntil };
}

export function isLocked(s: LockoutState, nowMs: number): boolean {
  return s.lockedUntil > nowMs;
}
