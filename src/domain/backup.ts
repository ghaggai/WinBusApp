import { Db } from '../db/types';
import { latestVersion } from '../db/migrations';
import { nowStamp } from '../utils/time';
import { ValidationError } from './errors';

export const BACKUP_FORMAT = 'winbus-backup';

/** Parent tables first, so rows can be restored with foreign keys on. */
export const BACKUP_TABLES = [
  'settings', 'categories', 'products', 'variants', 'customers', 'suppliers', 'users',
  'expense_categories', 'sales', 'sale_items', 'sale_returns', 'sale_return_items', 'payments',
  'purchases', 'purchase_items', 'supplier_payments', 'expenses', 'cash_sessions', 'stock_movements', 'orders', 'discount_codes',
  'unclaimed_mpesa_receipts',
] as const;

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  schemaVersion: number;
  createdAt: string;
  tables: Record<string, Record<string, string | number | null>[]>;
}

export async function createBackup(db: Db): Promise<BackupFile> {
  const tables: BackupFile['tables'] = {};
  for (const t of BACKUP_TABLES) tables[t] = await db.all(`SELECT * FROM ${t} ORDER BY rowid`);
  return { format: BACKUP_FORMAT, schemaVersion: latestVersion(), createdAt: nowStamp(), tables };
}

export function validateBackup(data: unknown): BackupFile {
  const b = data as BackupFile;
  if (!b || typeof b !== 'object' || b.format !== BACKUP_FORMAT || typeof b.tables !== 'object' || b.tables === null) {
    throw new ValidationError('This file is not a backup from this app');
  }
  if (!Number.isInteger(b.schemaVersion) || b.schemaVersion > latestVersion()) {
    throw new ValidationError('This backup comes from a newer version of the app. Update the app first.');
  }
  for (const t of BACKUP_TABLES) {
    if (b.tables[t] !== undefined && !Array.isArray(b.tables[t])) throw new ValidationError('The backup file is damaged');
  }
  return b;
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Replace everything in the database with the contents of a backup.
 * All-or-nothing: if anything is wrong, the current data is left untouched.
 * Tables or columns that did not exist when the backup was made keep their defaults.
 */
export async function restoreBackup(db: Db, data: unknown): Promise<{ rows: number }> {
  const backup = validateBackup(data);
  return db.transaction(async () => {
    await db.exec('PRAGMA defer_foreign_keys = ON');
    for (const t of [...BACKUP_TABLES].reverse()) await db.run(`DELETE FROM ${t}`);
    await db.run("DELETE FROM sqlite_sequence WHERE name IN (" + BACKUP_TABLES.map(() => '?').join(',') + ')', [...BACKUP_TABLES]);
    let rows = 0;
    for (const t of BACKUP_TABLES) {
      const list = backup.tables[t] ?? [];
      const known = new Set((await db.all<{ name: string }>(`PRAGMA table_info(${t})`)).map((c) => c.name));
      for (const row of list) {
        const cols = Object.keys(row).filter((c) => known.has(c));
        if (cols.some((c) => !IDENT.test(c))) throw new ValidationError('The backup file is damaged');
        if (cols.length === 0) continue;
        await db.run(
          `INSERT INTO ${t} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
          cols.map((c) => row[c] as string | number | null),
        );
        rows++;
      }
    }
    const bad = await db.all('PRAGMA foreign_key_check');
    if (bad.length > 0) throw new ValidationError('The backup file is inconsistent and was not restored');
    return { rows };
  });
}

export function backupFileName(date: string): string {
  return `winbus-backup-${date}.json`;
}

export function summarizeBackup(b: BackupFile): { products: number; customers: number; sales: number; createdAt: string } {
  return {
    products: b.tables.products?.length ?? 0,
    customers: b.tables.customers?.length ?? 0,
    sales: b.tables.sales?.length ?? 0,
    createdAt: b.createdAt,
  };
}
