import { Db } from '../db/types';
import { nowStamp, todayDate } from '../utils/time';
import { percentOf } from '../utils/money';
import { getBoolSetting, getNumberSetting, setBoolSetting, setSetting } from './settings';
import { NotFoundError, ValidationError, cleanText, requirePositiveInt } from './errors';

export interface DiscountCode {
  id: number;
  code: string;
  kind: 'percent' | 'amount';
  /** Whole percent, or minor units. */
  value: number;
  expiresOn: string | null;
  active: boolean;
}

const map = (r: any): DiscountCode => ({ id: r.id, code: r.code, kind: r.kind, value: r.value, expiresOn: r.expires_on, active: !!r.active });

export async function listDiscountCodes(db: Db): Promise<DiscountCode[]> {
  return (await db.all<any>('SELECT * FROM discount_codes ORDER BY active DESC, code')).map(map);
}

export async function createDiscountCode(
  db: Db,
  input: { code: string; kind: 'percent' | 'amount'; value: number; expiresOn?: string | null },
): Promise<number> {
  const code = cleanText(input.code)?.toUpperCase().replace(/\s+/g, '');
  if (!code) throw new ValidationError('Enter a code');
  const value = requirePositiveInt(input.value, 'Discount');
  if (input.kind === 'percent' && value > 100) throw new ValidationError('A percentage cannot be more than 100');
  const expires = cleanText(input.expiresOn);
  if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) throw new ValidationError('Expiry date must look like 2027-01-31');
  if (await db.first('SELECT id FROM discount_codes WHERE code = ?', [code])) throw new ValidationError(`Code ${code} already exists`);
  const r = await db.run('INSERT INTO discount_codes (code, kind, value, expires_on, active, created_at) VALUES (?, ?, ?, ?, 1, ?)', [
    code, input.kind, value, expires, nowStamp(),
  ]);
  return r.lastInsertRowId;
}

export async function setDiscountCodeActive(db: Db, id: number, active: boolean): Promise<void> {
  const r = await db.run('UPDATE discount_codes SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
  if (r.changes === 0) throw new NotFoundError('Discount code');
}

/** How much a code takes off `amount`. Throws if the code cannot be used. */
export async function discountForCode(db: Db, code: string, amount: number, today: string = todayDate()): Promise<number> {
  const r = await db.first<any>('SELECT * FROM discount_codes WHERE code = ?', [code.trim()]);
  if (!r || !r.active) throw new ValidationError('That discount code is not valid');
  if (r.expires_on && r.expires_on < today) throw new ValidationError('That discount code has expired');
  return Math.min(amount, r.kind === 'percent' ? percentOf(amount, r.value) : r.value);
}

export interface LoyaltySettings {
  enabled: boolean;
  /** Minor units a customer must spend to earn one point. */
  spendPerPoint: number;
  /** Minor units one point is worth when spent. */
  pointValue: number;
}

export async function getLoyaltySettings(db: Db): Promise<LoyaltySettings> {
  return {
    enabled: await getBoolSetting(db, 'loyalty_enabled', false),
    spendPerPoint: await getNumberSetting(db, 'loyalty_spend_per_point', 10000),
    pointValue: await getNumberSetting(db, 'loyalty_point_value', 100),
  };
}

export async function saveLoyaltySettings(db: Db, s: LoyaltySettings): Promise<void> {
  requirePositiveInt(s.spendPerPoint, 'Spend per point');
  requirePositiveInt(s.pointValue, 'Point value');
  await setBoolSetting(db, 'loyalty_enabled', s.enabled);
  await setSetting(db, 'loyalty_spend_per_point', String(s.spendPerPoint));
  await setSetting(db, 'loyalty_point_value', String(s.pointValue));
}

/** Points are derived from sales, so returns and cancelled sales correct them automatically. */
export async function loyaltyFor(db: Db, customerId: number): Promise<LoyaltySettings & { points: number }> {
  const s = await getLoyaltySettings(db);
  const r = await db.first<{ spent: number; used: number }>(
    `SELECT COALESCE(SUM(total - returned_total), 0) AS spent, COALESCE(SUM(points_redeemed), 0) AS used
       FROM sales WHERE customer_id = ? AND status = 'completed'`,
    [customerId],
  );
  const points = Math.max(0, Math.floor((r?.spent ?? 0) / s.spendPerPoint) - (r?.used ?? 0));
  return { ...s, points };
}
