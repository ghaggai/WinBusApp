/**
 * Minimal async database interface.
 *
 * All business logic talks to this interface only. On the phone it is backed by
 * expo-sqlite (see expoDb.ts); in tests it is backed by Node's built-in SQLite
 * (tests/helpers/testDb.ts). Both run real SQL, so tests exercise the real queries.
 */
export type SqlValue = string | number | null;

export interface RunResult {
  changes: number;
  lastInsertRowId: number;
}

export interface Db {
  /** Run one or more statements that return no rows (DDL, PRAGMA...). */
  exec(sql: string): Promise<void>;
  /** Run a single INSERT/UPDATE/DELETE. */
  run(sql: string, params?: SqlValue[]): Promise<RunResult>;
  /** Return every matching row. */
  all<T = any>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** Return the first matching row, or null. */
  first<T = any>(sql: string, params?: SqlValue[]): Promise<T | null>;
  /**
   * Run `fn` atomically. Nested calls join the outer transaction, so any
   * function can safely use `transaction` without knowing who called it.
   * If `fn` throws, everything done inside is rolled back.
   */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** The raw, non-transactional operations an adapter must provide. */
export interface RawDb {
  exec(sql: string): Promise<void>;
  run(sql: string, params: SqlValue[]): Promise<RunResult>;
  all<T>(sql: string, params: SqlValue[]): Promise<T[]>;
  first<T>(sql: string, params: SqlValue[]): Promise<T | null>;
}

/** Wrap a raw adapter into a Db with re-entrant transactions. */
export function createDb(raw: RawDb): Db {
  let depth = 0;
  return {
    exec: (sql) => raw.exec(sql),
    run: (sql, params = []) => raw.run(sql, params),
    all: <T = any>(sql: string, params: SqlValue[] = []) => raw.all<T>(sql, params),
    first: <T = any>(sql: string, params: SqlValue[] = []) => raw.first<T>(sql, params),
    async transaction<T>(fn: () => Promise<T>): Promise<T> {
      if (depth > 0) return fn();
      depth++;
      await raw.exec('BEGIN');
      try {
        const result = await fn();
        await raw.exec('COMMIT');
        return result;
      } catch (err) {
        await raw.exec('ROLLBACK');
        throw err;
      } finally {
        depth--;
      }
    },
  };
}
