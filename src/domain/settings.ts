import { Db } from '../db/types';

export async function getSetting(db: Db, key: string): Promise<string | null> {
  const row = await db.first<{ value: string | null }>('SELECT value FROM settings WHERE key = ?', [key]);
  return row?.value ?? null;
}

export async function setSetting(db: Db, key: string, value: string | null): Promise<void> {
  if (value === null) {
    await db.run('DELETE FROM settings WHERE key = ?', [key]);
    return;
  }
  await db.run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

export async function getBoolSetting(db: Db, key: string, fallback: boolean): Promise<boolean> {
  const v = await getSetting(db, key);
  if (v === null) return fallback;
  return v === '1' || v === 'true';
}

export async function setBoolSetting(db: Db, key: string, value: boolean): Promise<void> {
  await setSetting(db, key, value ? '1' : '0');
}

export async function getNumberSetting(db: Db, key: string, fallback: number): Promise<number> {
  const v = await getSetting(db, key);
  if (v === null) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export async function getAllSettings(db: Db): Promise<Record<string, string>> {
  const rows = await db.all<{ key: string; value: string | null }>('SELECT key, value FROM settings');
  const out: Record<string, string> = {};
  for (const r of rows) if (r.value !== null) out[r.key] = r.value;
  return out;
}

/**
 * The business details shown on receipts, invoices and statements.
 * These are placeholders until the real name, logo and contacts are provided:
 * change them in Settings > Business profile, or edit DEFAULT_PROFILE below.
 */
export interface BusinessProfile {
  name: string;
  tagline: string;
  logoUri: string | null;
  phone: string;
  email: string;
  address: string;
  taxPin: string;
  currency: string;
  receiptFooter: string;
  vatEnabled: boolean;
  vatRate: number; // percent, e.g. 16
  paymentInstructions: string; // e.g. "Till 123456" shown on invoices
  storeLink: string; // online shop / social page, shown on receipts and the catalogue
}

export const DEFAULT_PROFILE: BusinessProfile = {
  name: 'Zunkuft Enterprises',
  tagline: '',
  logoUri: null,
  phone: '',
  email: '',
  address: '',
  taxPin: '',
  currency: 'KSh',
  receiptFooter: 'Thank you for shopping with us!',
  vatEnabled: false,
  vatRate: 16,
  paymentInstructions: '',
  storeLink: '',
};

const PROFILE_KEYS: Record<keyof BusinessProfile, string> = {
  name: 'biz_name',
  tagline: 'biz_tagline',
  logoUri: 'biz_logo_uri',
  phone: 'biz_phone',
  email: 'biz_email',
  address: 'biz_address',
  taxPin: 'biz_tax_pin',
  currency: 'biz_currency',
  receiptFooter: 'biz_receipt_footer',
  vatEnabled: 'biz_vat_enabled',
  vatRate: 'biz_vat_rate',
  paymentInstructions: 'biz_payment_instructions',
  storeLink: 'biz_store_link',
};

export async function getBusinessProfile(db: Db): Promise<BusinessProfile> {
  const all = await getAllSettings(db);
  const p: BusinessProfile = { ...DEFAULT_PROFILE };
  const str = (k: keyof BusinessProfile) => all[PROFILE_KEYS[k]];
  if (str('name') !== undefined && str('name').trim() !== '') p.name = str('name');
  if (str('tagline') !== undefined) p.tagline = str('tagline');
  if (str('logoUri') !== undefined && str('logoUri') !== '') p.logoUri = str('logoUri');
  if (str('phone') !== undefined) p.phone = str('phone');
  if (str('email') !== undefined) p.email = str('email');
  if (str('address') !== undefined) p.address = str('address');
  if (str('taxPin') !== undefined) p.taxPin = str('taxPin');
  if (str('currency') !== undefined && str('currency').trim() !== '') p.currency = str('currency');
  if (str('receiptFooter') !== undefined) p.receiptFooter = str('receiptFooter');
  if (str('vatEnabled') !== undefined) p.vatEnabled = str('vatEnabled') === '1';
  if (str('vatRate') !== undefined && Number.isFinite(Number(str('vatRate')))) p.vatRate = Number(str('vatRate'));
  if (str('paymentInstructions') !== undefined) p.paymentInstructions = str('paymentInstructions');
  if (str('storeLink') !== undefined) p.storeLink = str('storeLink');
  return p;
}

export async function saveBusinessProfile(db: Db, changes: Partial<BusinessProfile>): Promise<BusinessProfile> {
  await db.transaction(async () => {
    for (const [field, value] of Object.entries(changes) as [keyof BusinessProfile, unknown][]) {
      const key = PROFILE_KEYS[field];
      if (!key) continue;
      if (value === null || value === undefined) await setSetting(db, key, null);
      else if (typeof value === 'boolean') await setSetting(db, key, value ? '1' : '0');
      else await setSetting(db, key, String(value));
    }
  });
  return getBusinessProfile(db);
}
