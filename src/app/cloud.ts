/**
 * Cloud backup on Supabase (see supabase/schema.sql). Each backup is a full
 * copy of one shop's records; photos are uploaded once each.
 */
import { Db } from '../db/types';
import { BackupFile, createBackup, restoreBackup } from '../domain/backup';
import { getSetting, setSetting } from '../domain/settings';
import { kvGet, kvSet } from './kv';
import { exclusive } from './lock';
import { photoBytes, writePhoto } from './media';
import { photosIn } from './backupFile';

const URL_ = (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').replace(/\/$/, '');
const KEY = process.env.EXPO_PUBLIC_SUPABASE_KEY ?? '';

export const cloudConfigured = () => !!URL_ && !!KEY;

interface Session {
  userId: string;
  email: string;
  refreshToken: string;
}

let access: { token: string; expiresAt: number } | null = null;

export async function cloudSession(): Promise<Session | null> {
  const s = await kvGet('cloud_session');
  return s ? (JSON.parse(s) as Session) : null;
}

async function request(path: string, init: RequestInit & { token?: string } = {}): Promise<any> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60_000);
  let res: Response;
  try {
    res = await fetch(URL_ + path, {
      ...init,
      signal: controller.signal,
      headers: {
        apikey: KEY,
        ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}),
        'Content-Type': 'application/json',
        ...(init.headers as Record<string, string>),
      },
    });
  } catch {
    throw new Error('No internet connection. Your data is safe on this phone; try again later.');
  } finally {
    clearTimeout(timeout);
  }
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) throw Object.assign(new Error(body?.msg ?? body?.error_description ?? body?.message ?? `Cloud error ${res.status}`), { status: res.status });
  return body;
}

async function keep(auth: any): Promise<void> {
  access = { token: auth.access_token, expiresAt: Date.now() + (auth.expires_in - 60) * 1000 };
  const s: Session = { userId: auth.user.id, email: auth.user.email, refreshToken: auth.refresh_token };
  await kvSet('cloud_session', JSON.stringify(s));
}

export async function signIn(email: string, password: string, isNew: boolean): Promise<void> {
  const body = JSON.stringify({ email: email.trim(), password });
  const auth = await request(isNew ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password', { method: 'POST', body });
  if (!auth?.access_token) throw new Error('Check your email to confirm the account, then sign in.');
  await keep(auth);
}

/** Check the account password without changing who is signed in (used for a forgotten PIN). */
export async function verifyPassword(password: string): Promise<void> {
  const s = await cloudSession();
  if (!s) throw new Error('Cloud backup is not signed in on this phone');
  await signIn(s.email, password, false);
}

export async function signOut(): Promise<void> {
  access = null;
  await kvSet('cloud_session', null);
}

async function token(): Promise<{ token: string; userId: string }> {
  const s = await cloudSession();
  if (!s) throw new Error('Sign in to cloud backup first');
  if (!access || access.expiresAt < Date.now()) {
    await keep(await request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: s.refreshToken }) }));
  }
  return { token: access!.token, userId: s.userId };
}

async function shopId(db: Db): Promise<string> {
  let id = await getSetting(db, 'shop_id');
  if (!id) {
    id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    await setSetting(db, 'shop_id', id);
  }
  return id;
}

/** A cheap summary of the data, to skip uploading when nothing has changed. */
function fingerprint(b: BackupFile): string {
  const s = JSON.stringify(b.tables);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return `${s.length}:${h}`;
}

export async function lastBackupAt(shopKey: string): Promise<string | null> {
  return kvGet(`cloud_at_${shopKey}`);
}

export async function uploadBackup(db: Db, shopKey: string, shopName: string, force = false): Promise<'uploaded' | 'unchanged'> {
  const { sid, backup } = await exclusive(async () => ({ sid: await shopId(db), backup: await createBackup(db) }));
  // Never let an empty, freshly installed phone push out real backups automatically.
  if (!force && !backup.tables.products?.length && !backup.tables.sales?.length) return 'unchanged';
  const print = fingerprint(backup);
  if (!force && (await kvGet(`cloud_fp_${shopKey}`)) === print) return 'unchanged';
  const auth = await token();

  const sent = new Set<string>(JSON.parse((await getSentPhotos(auth.userId, sid, auth.token)) ?? '[]'));
  for (const name of photosIn(backup)) {
    const file = name.slice('photos/'.length);
    if (sent.has(file)) continue;
    const bytes = await photoBytes(name);
    if (!bytes) continue;
    await request(`/storage/v1/object/photos/${auth.userId}/${sid}/${file}`, {
      method: 'POST',
      token: auth.token,
      body: bytes,
      headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
    });
  }

  await request('/rest/v1/backups', {
    method: 'POST',
    token: auth.token,
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ shop_id: sid, shop_name: shopName, schema_version: backup.schemaVersion, payload: backup }),
  });
  await kvSet(`cloud_fp_${shopKey}`, print);
  await kvSet(`cloud_at_${shopKey}`, backup.createdAt);
  return 'uploaded';
}

async function getSentPhotos(userId: string, sid: string, t: string): Promise<string> {
  const list = await request('/storage/v1/object/list/photos', {
    method: 'POST',
    token: t,
    body: JSON.stringify({ prefix: `${userId}/${sid}`, limit: 10000 }),
  });
  return JSON.stringify((list ?? []).map((o: { name: string }) => o.name));
}

export interface CloudBackup {
  id: string;
  shopId: string;
  shopName: string;
  createdAt: string;
}

export async function listCloudBackups(): Promise<CloudBackup[]> {
  const auth = await token();
  const rows = await request('/rest/v1/backups?select=id,shop_id,shop_name,created_at&order=created_at.desc&limit=60', { token: auth.token });
  return rows.map((r: any) => ({ id: r.id, shopId: r.shop_id, shopName: r.shop_name, createdAt: r.created_at }));
}

export async function restoreCloudBackup(db: Db, backup: CloudBackup): Promise<void> {
  const auth = await token();
  const rows = await request(`/rest/v1/backups?select=payload&id=eq.${encodeURIComponent(backup.id)}`, { token: auth.token });
  if (!rows?.[0]) throw new Error('That backup could not be found');
  const payload = rows[0].payload as BackupFile;
  await exclusive(() => restoreBackup(db, payload));
  for (const name of photosIn(payload)) {
    const file = name.slice('photos/'.length);
    try {
      const res = await fetch(`${URL_}/storage/v1/object/authenticated/photos/${auth.userId}/${backup.shopId}/${file}`, {
        headers: { apikey: KEY, Authorization: `Bearer ${auth.token}` },
      });
      if (!res.ok) continue;
      await writePhoto(name, new Uint8Array(await res.arrayBuffer()));
    } catch {
      // A missing photo must not stop the records being restored.
    }
  }
}
