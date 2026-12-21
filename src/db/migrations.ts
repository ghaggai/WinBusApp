import { Db } from './types';
import { MIGRATIONS } from './schema';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

/**
 * Apply every migration newer than the database's current `user_version`.
 * Each migration runs in its own transaction, so a failure leaves the
 * database at the last good version.
 */
export async function runMigrations(db: Db, migrations: Migration[] = MIGRATIONS): Promise<number> {
  const row = await db.first<{ user_version: number }>('PRAGMA user_version');
  let current = row?.user_version ?? 0;
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (const m of ordered) {
    if (m.version <= current) continue;
    await db.transaction(async () => {
      await db.exec(m.sql);
      // PRAGMA does not accept bound parameters; version is a trusted integer.
      await db.exec(`PRAGMA user_version = ${Math.trunc(m.version)}`);
    });
    current = m.version;
  }
  return current;
}

export function latestVersion(migrations: Migration[] = MIGRATIONS): number {
  return migrations.reduce((max, m) => Math.max(max, m.version), 0);
}
