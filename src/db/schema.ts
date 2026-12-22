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
  {
    version: 2,
    name: 'customers and suppliers',
    sql: `
      CREATE TABLE customers (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        name         TEXT NOT NULL,
        phone        TEXT,
        email        TEXT,
        address      TEXT,
        notes        TEXT,
        birthday     TEXT,                -- 'MM-DD' (year not needed)
        credit_limit INTEGER NOT NULL DEFAULT 0, -- 0 = no limit set
        active       INTEGER NOT NULL DEFAULT 1,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      );
      CREATE INDEX idx_customers_name ON customers(name COLLATE NOCASE);
      CREATE INDEX idx_customers_phone ON customers(phone);

      CREATE TABLE suppliers (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        name           TEXT NOT NULL,
        contact_person TEXT,
        phone          TEXT,
        email          TEXT,
        address        TEXT,
        notes          TEXT,
        active         INTEGER NOT NULL DEFAULT 1,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      );
      CREATE INDEX idx_suppliers_name ON suppliers(name COLLATE NOCASE);
    `,
  },
  {
    version: 3,
    name: 'sales, payments and returns',
    sql: `
      CREATE TABLE sales (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_no     TEXT NOT NULL UNIQUE,
        customer_id    INTEGER REFERENCES customers(id) ON DELETE SET NULL,
        subtotal       INTEGER NOT NULL,          -- sum of line totals
        discount       INTEGER NOT NULL DEFAULT 0, -- sale-level discount
        tax            INTEGER NOT NULL DEFAULT 0, -- VAT included in total (informational)
        total          INTEGER NOT NULL,          -- subtotal - discount
        amount_paid    INTEGER NOT NULL DEFAULT 0, -- net of refunds
        returned_total INTEGER NOT NULL DEFAULT 0, -- value of goods returned
        status         TEXT NOT NULL DEFAULT 'completed', -- completed | voided
        void_reason    TEXT,
        voided_at      TEXT,
        notes          TEXT,
        due_date       TEXT,                      -- when a credit balance is expected
        created_by     INTEGER,
        created_at     TEXT NOT NULL
      );
      CREATE INDEX idx_sales_created ON sales(created_at);
      CREATE INDEX idx_sales_customer ON sales(customer_id);
      CREATE INDEX idx_sales_status ON sales(status);

      CREATE TABLE sale_items (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        sale_id       INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        variant_id    INTEGER NOT NULL REFERENCES variants(id),
        product_name  TEXT NOT NULL,   -- snapshots, so receipts survive later renames
        variant_name  TEXT NOT NULL DEFAULT '',
        qty           INTEGER NOT NULL,
        unit_price    INTEGER NOT NULL,
        unit_cost     INTEGER NOT NULL,
        discount      INTEGER NOT NULL DEFAULT 0, -- total off this line
        line_total    INTEGER NOT NULL,           -- qty * unit_price - discount
        returned_qty  INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
      CREATE INDEX idx_sale_items_variant ON sale_items(variant_id);

      -- Money in (positive) and money out (negative: refunds).
      CREATE TABLE payments (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        sale_id     INTEGER REFERENCES sales(id) ON DELETE CASCADE,
        customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
        kind        TEXT NOT NULL,  -- sale_payment | debt_payment | refund | void_refund
        method      TEXT NOT NULL,  -- cash | mpesa | card | bank | other
        amount      INTEGER NOT NULL,
        reference   TEXT,           -- e.g. M-Pesa transaction code
        note        TEXT,
        created_by  INTEGER,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_payments_sale ON payments(sale_id);
      CREATE INDEX idx_payments_customer ON payments(customer_id);
      CREATE INDEX idx_payments_created ON payments(created_at);

      CREATE TABLE sale_returns (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        sale_id    INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
        total      INTEGER NOT NULL,   -- value of goods returned
        refunded   INTEGER NOT NULL DEFAULT 0, -- money actually paid back
        reason     TEXT,
        created_by INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_returns_sale ON sale_returns(sale_id);
      CREATE INDEX idx_returns_created ON sale_returns(created_at);

      CREATE TABLE sale_return_items (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        return_id    INTEGER NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
        sale_item_id INTEGER NOT NULL REFERENCES sale_items(id),
        variant_id   INTEGER NOT NULL REFERENCES variants(id),
        qty          INTEGER NOT NULL,
        amount       INTEGER NOT NULL,
        restocked    INTEGER NOT NULL DEFAULT 1
      );
    `,
  },
  {
    version: 4,
    name: 'purchases and supplier payments',
    sql: `
      CREATE TABLE purchases (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        supplier_id   INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
        ref_no        TEXT,                       -- supplier's invoice / delivery note number
        purchase_date TEXT NOT NULL,              -- 'YYYY-MM-DD' goods arrived
        total         INTEGER NOT NULL,
        amount_paid   INTEGER NOT NULL DEFAULT 0, -- net of supplier refunds
        status        TEXT NOT NULL DEFAULT 'received', -- received | voided
        void_reason   TEXT,
        notes         TEXT,
        due_date      TEXT,
        created_by    INTEGER,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX idx_purchases_supplier ON purchases(supplier_id);
      CREATE INDEX idx_purchases_date ON purchases(purchase_date);

      CREATE TABLE purchase_items (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
        variant_id  INTEGER NOT NULL REFERENCES variants(id),
        item_name   TEXT NOT NULL,
        qty         INTEGER NOT NULL,
        unit_cost   INTEGER NOT NULL,
        line_total  INTEGER NOT NULL
      );
      CREATE INDEX idx_purchase_items_purchase ON purchase_items(purchase_id);
      CREATE INDEX idx_purchase_items_variant ON purchase_items(variant_id);

      -- Money paid to suppliers (positive) or refunded by them (negative).
      CREATE TABLE supplier_payments (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        purchase_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
        supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
        kind        TEXT NOT NULL DEFAULT 'payment', -- payment | void_refund
        method      TEXT NOT NULL,
        amount      INTEGER NOT NULL,
        reference   TEXT,
        note        TEXT,
        created_by  INTEGER,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_supplier_payments_purchase ON supplier_payments(purchase_id);
      CREATE INDEX idx_supplier_payments_created ON supplier_payments(created_at);
    `,
  },
  {
    version: 5,
    name: 'expenses and cash-up',
    sql: `
      CREATE TABLE expense_categories (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        name           TEXT NOT NULL UNIQUE COLLATE NOCASE,
        affects_profit INTEGER NOT NULL DEFAULT 1, -- 0 for owner drawings etc.
        created_at     TEXT NOT NULL
      );
      INSERT INTO expense_categories (name, affects_profit, created_at) VALUES
        ('Rent', 1, '2026-01-01T00:00:00'),
        ('Transport', 1, '2026-01-01T00:00:00'),
        ('Salaries', 1, '2026-01-01T00:00:00'),
        ('Electricity and water', 1, '2026-01-01T00:00:00'),
        ('Airtime and internet', 1, '2026-01-01T00:00:00'),
        ('Marketing', 1, '2026-01-01T00:00:00'),
        ('Packaging', 1, '2026-01-01T00:00:00'),
        ('Licences and fees', 1, '2026-01-01T00:00:00'),
        ('Repairs', 1, '2026-01-01T00:00:00'),
        ('Other', 1, '2026-01-01T00:00:00'),
        ('Owner drawings', 0, '2026-01-01T00:00:00');

      CREATE TABLE expenses (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        category_id  INTEGER REFERENCES expense_categories(id) ON DELETE SET NULL,
        description  TEXT,
        amount       INTEGER NOT NULL,
        method       TEXT NOT NULL,
        expense_date TEXT NOT NULL,   -- 'YYYY-MM-DD'
        reference    TEXT,
        status       TEXT NOT NULL DEFAULT 'active', -- active | voided
        void_reason  TEXT,
        created_by   INTEGER,
        created_at   TEXT NOT NULL
      );
      CREATE INDEX idx_expenses_date ON expenses(expense_date);
      CREATE INDEX idx_expenses_category ON expenses(category_id);

      -- End-of-day count of the cash drawer.
      CREATE TABLE cash_sessions (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        session_date  TEXT NOT NULL UNIQUE,  -- 'YYYY-MM-DD'
        opening_float INTEGER NOT NULL,
        expected_cash INTEGER NOT NULL,
        counted_cash  INTEGER NOT NULL,
        difference    INTEGER NOT NULL,      -- counted - expected
        notes         TEXT,
        closed_by     INTEGER,
        created_at    TEXT NOT NULL
      );
    `,
  },
  {
    version: 6,
    name: 'users',
    sql: `
      CREATE TABLE users (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        role       TEXT NOT NULL,            -- owner | manager | cashier
        pin_salt   TEXT NOT NULL,
        pin_hash   TEXT NOT NULL,
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 7,
    name: 'orders, deposits, discount codes and loyalty',
    sql: `
      CREATE TABLE orders (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        order_no      TEXT NOT NULL UNIQUE,
        customer_id   INTEGER REFERENCES customers(id) ON DELETE SET NULL,
        description   TEXT NOT NULL,
        variant_id    INTEGER,               -- set when pre-ordering a catalogue item
        qty           INTEGER NOT NULL DEFAULT 1,
        total         INTEGER NOT NULL,      -- agreed price for the whole order
        cost          INTEGER NOT NULL DEFAULT 0, -- expected cost of a custom item (total)
        due_date      TEXT,
        status        TEXT NOT NULL DEFAULT 'open', -- open | ready | completed | cancelled
        sale_id       INTEGER,
        kept_deposit  INTEGER NOT NULL DEFAULT 0,   -- deposit kept on cancellation
        cancelled_at  TEXT,
        notes         TEXT,
        created_by    INTEGER,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX idx_orders_status ON orders(status);

      CREATE TABLE discount_codes (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        code       TEXT NOT NULL UNIQUE COLLATE NOCASE,
        kind       TEXT NOT NULL,            -- percent | amount
        value      INTEGER NOT NULL,         -- whole percent, or minor units
        expires_on TEXT,
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      ALTER TABLE payments ADD COLUMN order_id INTEGER;
      ALTER TABLE sales ADD COLUMN discount_code TEXT;
      ALTER TABLE sales ADD COLUMN points_redeemed INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 8,
    name: 'M-Pesa till receipts and eTIMS invoice numbers',
    sql: `
      CREATE TABLE unclaimed_mpesa_receipts (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_code TEXT NOT NULL UNIQUE COLLATE NOCASE,
        amount           INTEGER NOT NULL,
        customer         TEXT NOT NULL DEFAULT '',
        occurred_at      TEXT NOT NULL,   -- time in the message
        received_at      TEXT NOT NULL,   -- when this phone got it
        source           TEXT NOT NULL,   -- sms | app | paste
        raw_message      TEXT NOT NULL,
        status           TEXT NOT NULL DEFAULT 'unclaimed' CHECK (status IN ('unclaimed', 'claimed', 'dismissed')),
        sale_id          INTEGER,
        claimed_at       TEXT
      );
      CREATE INDEX idx_mpesa_receipts_status ON unclaimed_mpesa_receipts(status, received_at);

      -- Payment-looking messages the parser did not understand, kept so formats can be fixed.
      CREATE TABLE mpesa_unrecognized (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        source      TEXT NOT NULL,
        raw_message TEXT NOT NULL UNIQUE,
        received_at TEXT NOT NULL
      );

      ALTER TABLE sales ADD COLUMN etims_no TEXT;
    `,
  },
];
