import { createTestDb } from './helpers/testDb';
import { runMigrations, latestVersion } from '../src/db/migrations';
import { createDb } from '../src/db/types';
import { parseMoney, formatAmount, formatMoney, toInputString, percentOf } from '../src/utils/money';
import { addDays, startOfMonth, endOfMonth, startOfWeek, daysBetween, prettyDate, prettyDateTime } from '../src/utils/time';

describe('migrations', () => {
  test('creates the schema and records the version', async () => {
    const db = await createTestDb();
    const v = await db.first<{ user_version: number }>('PRAGMA user_version');
    expect(v?.user_version).toBe(latestVersion());
    const tables = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'");
    const names = tables.map((t) => t.name);
    for (const t of ['settings', 'categories', 'products', 'variants', 'stock_movements']) {
      expect(names).toContain(t);
    }
  });

  test('running twice is a no-op', async () => {
    const db = await createTestDb();
    const before = await db.first<{ user_version: number }>('PRAGMA user_version');
    await runMigrations(db);
    const after = await db.first<{ user_version: number }>('PRAGMA user_version');
    expect(after).toEqual(before);
  });

  test('a failing migration rolls back and keeps the previous version', async () => {
    const db = await createTestDb({ migrate: false });
    const migrations = [
      { version: 1, name: 'ok', sql: 'CREATE TABLE a (id INTEGER);' },
      { version: 2, name: 'bad', sql: 'CREATE TABLE b (id INTEGER); THIS IS NOT SQL;' },
    ];
    await expect(runMigrations(db, migrations)).rejects.toThrow();
    const v = await db.first<{ user_version: number }>('PRAGMA user_version');
    expect(v?.user_version).toBe(1);
    const b = await db.first("SELECT name FROM sqlite_master WHERE name='b'");
    expect(b).toBeNull();
  });
});

describe('transactions', () => {
  test('commit keeps changes, rollback discards them', async () => {
    const db = await createTestDb();
    await db.transaction(async () => {
      await db.run("INSERT INTO categories (name, created_at) VALUES ('Bags', 'x')");
    });
    await expect(
      db.transaction(async () => {
        await db.run("INSERT INTO categories (name, created_at) VALUES ('Shoes', 'x')");
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const rows = await db.all<{ name: string }>('SELECT name FROM categories');
    expect(rows.map((r) => r.name)).toEqual(['Bags']);
  });

  test('nested transactions join the outer one and roll back together', async () => {
    const db = await createTestDb();
    await expect(
      db.transaction(async () => {
        await db.run("INSERT INTO categories (name, created_at) VALUES ('A', 'x')");
        await db.transaction(async () => {
          await db.run("INSERT INTO categories (name, created_at) VALUES ('B', 'x')");
        });
        throw new Error('outer fails');
      }),
    ).rejects.toThrow('outer fails');
    const rows = await db.all('SELECT * FROM categories');
    expect(rows).toHaveLength(0);
  });

  test('a transaction works again after a failed one', async () => {
    const db = await createTestDb();
    await expect(db.transaction(async () => { throw new Error('x'); })).rejects.toThrow();
    await db.transaction(async () => {
      await db.run("INSERT INTO categories (name, created_at) VALUES ('Ok', 'x')");
    });
    expect(await db.all('SELECT * FROM categories')).toHaveLength(1);
  });

  test('run returns changes and the new row id', async () => {
    const db = await createTestDb();
    const r = await db.run("INSERT INTO categories (name, created_at) VALUES ('Z', 'x')");
    expect(r.changes).toBe(1);
    expect(r.lastInsertRowId).toBeGreaterThan(0);
    expect(createDb).toBeDefined();
  });
});

describe('money', () => {
  test.each([
    ['1500', 150000],
    ['1,500.50', 150050],
    [' 99.9 ', 9990],
    ['0.05', 5],
    ['.5', 50],
    ['KSh 2,000', 200000],
    ['12.', 1200],
  ])('parseMoney(%p) = %p', (input, expected) => {
    expect(parseMoney(input)).toBe(expected);
  });

  test.each(['', 'abc', '-5', '1.234', '1.2.3', '.', null, undefined])('parseMoney(%p) is invalid', (input) => {
    expect(parseMoney(input as any)).toBeNull();
  });

  test('parseMoney with numbers avoids float drift', () => {
    expect(parseMoney(19.99)).toBe(1999);
    expect(parseMoney(0.1 + 0.2)).toBe(30);
    expect(parseMoney(-1)).toBeNull();
  });

  test('formatting', () => {
    expect(formatAmount(150000)).toBe('1,500');
    expect(formatAmount(150050)).toBe('1,500.50');
    expect(formatAmount(5)).toBe('0.05');
    expect(formatAmount(-250000)).toBe('-2,500');
    expect(formatAmount(123456789)).toBe('1,234,567.89');
    expect(formatMoney(150000)).toBe('KSh 1,500');
    expect(formatMoney(-150000)).toBe('-KSh 1,500');
    expect(toInputString(150050)).toBe('1500.50');
    expect(toInputString(150000)).toBe('1500');
    expect(toInputString(0)).toBe('');
  });

  test('percentOf rounds to nearest minor unit', () => {
    expect(percentOf(100000, 10)).toBe(10000);
    expect(percentOf(999, 15)).toBe(150);
  });
});

describe('time helpers', () => {
  test('date arithmetic', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(startOfMonth('2026-12-21')).toBe('2026-12-01');
    expect(endOfMonth('2026-02-10')).toBe('2026-02-28');
    expect(endOfMonth('2028-02-10')).toBe('2028-02-29');
    // 21 Dec 2026 is a Monday
    expect(startOfWeek('2026-12-21')).toBe('2026-12-21');
    expect(startOfWeek('2026-12-27')).toBe('2026-12-21');
    expect(startOfWeek('2026-12-20')).toBe('2026-12-14');
    expect(daysBetween('2026-12-01', '2026-12-21')).toBe(20);
  });

  test('pretty printing', () => {
    expect(prettyDate('2026-12-21')).toBe('21 Dec 2026');
    expect(prettyDateTime('2026-12-21T08:30:00')).toBe('21 Dec 2026, 08:30');
  });
});
