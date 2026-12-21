import { createTestDb } from './helpers/testDb';
import { Db } from '../src/db/types';
import {
  createUser, listUsers, verifyPin, changePin, setPin, updateUser, deactivateUser, reactivateUser, hasUsers,
  can, requirePermission, validatePin, registerFailure, isLocked, MAX_ATTEMPTS, LOCKOUT_MS, Hasher,
} from '../src/domain/users';
import { PermissionError, ValidationError, NotFoundError } from '../src/domain/errors';

let n = 0;
const fakeHasher: Hasher = {
  salt: () => `salt${++n}`,
  hash: async (salt, pin) => `h(${salt}|${pin})`,
};

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

test('roles and permissions', () => {
  expect(can('owner', 'manage_users')).toBe(true);
  expect(can('manager', 'view_profit')).toBe(true);
  expect(can('manager', 'manage_users')).toBe(false);
  expect(can('manager', 'backup')).toBe(false);
  expect(can('cashier', 'sell')).toBe(true);
  expect(can('cashier', 'view_profit')).toBe(false);
  expect(can('cashier', 'void_sales')).toBe(false);
  expect(() => requirePermission('cashier', 'adjust_stock')).toThrow(PermissionError);
  expect(() => requirePermission('owner', 'adjust_stock')).not.toThrow();
});

test('pin validation', () => {
  for (const ok of ['1234', '12345678']) expect(() => validatePin(ok)).not.toThrow();
  for (const bad of ['123', '123456789', 'abcd', '12 34', '']) expect(() => validatePin(bad)).toThrow('4 to 8 digits');
});

describe('accounts', () => {
  test('owner first, then staff; PIN is never stored in plain text', async () => {
    expect(await hasUsers(db)).toBe(false);
    await expect(createUser(db, { name: 'Sam', role: 'cashier', pin: '1111' }, fakeHasher)).rejects.toThrow('owner account first');
    const owner = await createUser(db, { name: 'Win', role: 'owner', pin: '4321' }, fakeHasher);
    const cashier = await createUser(db, { name: 'Sam', role: 'cashier', pin: '1111' }, fakeHasher);
    expect(await hasUsers(db)).toBe(true);
    const row = await db.first<any>('SELECT * FROM users WHERE id = ?', [owner]);
    expect(JSON.stringify(row)).not.toContain('"4321"');
    expect((await listUsers(db)).map((u) => [u.name, u.role])).toEqual([['Win', 'owner'], ['Sam', 'cashier']]);
    await expect(createUser(db, { name: 'sam', role: 'cashier', pin: '2222' }, fakeHasher)).rejects.toThrow('already a user');
    await expect(createUser(db, { name: ' ', role: 'cashier', pin: '2222' }, fakeHasher)).rejects.toThrow('Name');
    await expect(createUser(db, { name: 'X', role: 'boss' as any, pin: '2222' }, fakeHasher)).rejects.toThrow('role');
    await expect(createUser(db, { name: 'X', role: 'cashier', pin: '12' }, fakeHasher)).rejects.toThrow('PIN');
    expect(cashier).toBeGreaterThan(owner);
  });

  test('verify, change and reset PIN', async () => {
    const id = await createUser(db, { name: 'Win', role: 'owner', pin: '4321' }, fakeHasher);
    expect((await verifyPin(db, id, '4321', fakeHasher))?.name).toBe('Win');
    expect(await verifyPin(db, id, '0000', fakeHasher)).toBeNull();
    expect(await verifyPin(db, 999, '4321', fakeHasher)).toBeNull();
    await expect(changePin(db, id, 'wrong', '5555', fakeHasher)).rejects.toThrow('not correct');
    await expect(changePin(db, id, '4321', '12', fakeHasher)).rejects.toThrow('PIN');
    await changePin(db, id, '4321', '5555', fakeHasher);
    expect(await verifyPin(db, id, '4321', fakeHasher)).toBeNull();
    expect(await verifyPin(db, id, '5555', fakeHasher)).not.toBeNull();
    await setPin(db, id, '9999', fakeHasher);
    expect(await verifyPin(db, id, '9999', fakeHasher)).not.toBeNull();
    await expect(setPin(db, 999, '9999', fakeHasher)).rejects.toThrow(NotFoundError);
  });

  test('there is always at least one owner', async () => {
    const owner = await createUser(db, { name: 'Win', role: 'owner', pin: '4321' }, fakeHasher);
    await expect(deactivateUser(db, owner)).rejects.toThrow('at least one owner');
    await expect(updateUser(db, owner, { name: 'Win', role: 'manager' })).rejects.toThrow('at least one owner');
    const second = await createUser(db, { name: 'Partner', role: 'owner', pin: '1212' }, fakeHasher);
    await updateUser(db, owner, { name: 'Win', role: 'manager' });
    await expect(deactivateUser(db, second)).rejects.toThrow('at least one owner');
  });

  test('deactivated users cannot log in and can be restored', async () => {
    await createUser(db, { name: 'Win', role: 'owner', pin: '4321' }, fakeHasher);
    const sam = await createUser(db, { name: 'Sam', role: 'cashier', pin: '1111' }, fakeHasher);
    await deactivateUser(db, sam);
    expect(await verifyPin(db, sam, '1111', fakeHasher)).toBeNull();
    expect((await listUsers(db)).map((u) => u.name)).toEqual(['Win']);
    expect(await listUsers(db, true)).toHaveLength(2);
    await expect(deactivateUser(db, sam)).rejects.toThrow(NotFoundError);
    await reactivateUser(db, sam);
    expect(await verifyPin(db, sam, '1111', fakeHasher)).not.toBeNull();
    await updateUser(db, sam, { name: 'Samuel', role: 'manager' });
    expect((await listUsers(db)).find((u) => u.id === sam)).toMatchObject({ name: 'Samuel', role: 'manager' });
    await expect(updateUser(db, 999, { name: 'Q', role: 'cashier' })).rejects.toThrow(NotFoundError);
    await expect(updateUser(db, sam, { name: 'win', role: 'cashier' })).rejects.toThrow('already a user');
  });
});

test('lockout after repeated wrong PINs', () => {
  let s = { failures: 0, lockedUntil: 0 };
  for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
    s = registerFailure(s, 1000);
    expect(isLocked(s, 1000)).toBe(false);
  }
  s = registerFailure(s, 1000);
  expect(isLocked(s, 1000)).toBe(true);
  expect(isLocked(s, 1000 + LOCKOUT_MS - 1)).toBe(true);
  expect(isLocked(s, 1000 + LOCKOUT_MS)).toBe(false);
  expect(s.failures).toBe(0);
  expect(ValidationError).toBeDefined();
});
