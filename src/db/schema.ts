import type { Migration } from './migrations';

/**
 * Money is always stored as INTEGER minor units (cents): 1500.50 KES = 150050.
 * This avoids floating point rounding errors in totals and reports.
 * Timestamps are device-local 'YYYY-MM-DDTHH:MM:SS' strings so that
 * "today" and "this month" match what the shop owner sees on the phone.
 *
 * Migrations are append-only. Never edit a shipped migration; add a new one.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'settings and catalog',
    sql: `
      CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT
      );

      CREATE TABLE categories (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE products (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        name        TEXT NOT NULL,
        category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
        description TEXT,
        photo_uri   TEXT,
        active      INTEGER NOT NULL DEFAULT 1,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX idx_products_category ON products(category_id);
      CREATE INDEX idx_products_name ON products(name COLLATE NOCASE);

      -- Every product has at least one variant. A plain product has a single
      -- variant with an empty name; a bag in 3 colours has 3 variants.
      CREATE TABLE variants (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        name          TEXT NOT NULL DEFAULT '',
        sku           TEXT,
        barcode       TEXT,
        cost_price    INTEGER NOT NULL DEFAULT 0,
        selling_price INTEGER NOT NULL DEFAULT 0,
        stock_qty     INTEGER NOT NULL DEFAULT 0,
        reorder_level INTEGER NOT NULL DEFAULT 0,
        active        INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX idx_variants_product ON variants(product_id);
      CREATE UNIQUE INDEX idx_variants_sku ON variants(sku) WHERE sku IS NOT NULL AND sku <> '';
      CREATE UNIQUE INDEX idx_variants_barcode ON variants(barcode) WHERE barcode IS NOT NULL AND barcode <> '';

      -- Every change to stock is a row here. variants.stock_qty is the running
      -- total, and always equals SUM(qty_change) for that variant.
      CREATE TABLE stock_movements (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
        qty_change INTEGER NOT NULL,
        type       TEXT NOT NULL,
        reason     TEXT,
        ref_type   TEXT,
        ref_id     INTEGER,
        unit_cost  INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_movements_variant ON stock_movements(variant_id, created_at);
      CREATE INDEX idx_movements_ref ON stock_movements(ref_type, ref_id);
    `,
  },
];
