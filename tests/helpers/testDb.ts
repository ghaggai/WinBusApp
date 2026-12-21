import { DatabaseSync } from 'node:sqlite';
import { createDb, Db, RawDb, SqlValue } from '../../src/db/types';
import { runMigrations } from '../../src/db/migrations';
import { setClock } from '../../src/utils/time';

/** Open a fresh in-memory SQLite database with all migrations applied. */
export async function createTestDb(options: { migrate?: boolean } = {}): Promise<Db> {
  const native = new DatabaseSync(':memory:');
  native.exec('PRAGMA foreign_keys = ON;');
  const raw: RawDb = {
    exec: async (sql) => {
      native.exec(sql);
    },
    run: async (sql, params: SqlValue[]) => {
      const r = native.prepare(sql).run(...params);
      return { changes: Number(r.changes), lastInsertRowId: Number(r.lastInsertRowid) };
    },
    all: async <T>(sql: string, params: SqlValue[]) =>
      native.prepare(sql).all(...params).map((r) => ({ ...r })) as T[],
    first: async <T>(sql: string, params: SqlValue[]) => {
      const row = native.prepare(sql).get(...params);
      return (row ? { ...row } : null) as T | null;
    },
  };
  const db = createDb(raw);
  if (options.migrate !== false) await runMigrations(db);
  return db;
}

/** Freeze "now" at a local date/time for the duration of a test. */
export function freezeTime(stamp: string): void {
  const [date, time = '00:00:00'] = stamp.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm, ss] = time.split(':').map(Number);
  setClock(() => new Date(y, m - 1, d, hh, mm, ss || 0));
}

export function unfreezeTime(): void {
  setClock(null);
}
