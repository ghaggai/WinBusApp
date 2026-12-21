import * as SQLite from 'expo-sqlite';
import { createDb, Db, RawDb } from './types';
import { runMigrations } from './migrations';

export const DB_NAME = 'winbus.db';

/** Open the on-device database, apply any pending migrations, and return it. */
export async function openAppDb(name: string = DB_NAME): Promise<Db> {
  const native = await SQLite.openDatabaseAsync(name);
  await native.execAsync('PRAGMA journal_mode = WAL;');
  await native.execAsync('PRAGMA foreign_keys = ON;');
  const raw: RawDb = {
    exec: (sql) => native.execAsync(sql),
    run: async (sql, params) => {
      const r = await native.runAsync(sql, params);
      return { changes: r.changes, lastInsertRowId: r.lastInsertRowId };
    },
    all: (sql, params) => native.getAllAsync(sql, params),
    first: (sql, params) => native.getFirstAsync(sql, params),
  };
  const db = createDb(raw);
  await runMigrations(db);
  return db;
}

/** Close and delete the on-device database file (used by restore / reset). */
export async function deleteAppDb(name: string = DB_NAME): Promise<void> {
  await SQLite.deleteDatabaseAsync(name);
}
