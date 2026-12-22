/** Backup to a file the owner can send to herself, and restore from it. */
import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Db } from '../db/types';
import { BackupFile, backupFileName, createBackup, validateBackup } from '../domain/backup';
import { todayDate } from '../utils/time';
import { photoBase64, writePhoto } from './media';
import { shareTextFile } from './output';
import { allowAway, exclusive } from './lock';

export function photosIn(b: BackupFile): string[] {
  const all = [
    ...(b.tables.products ?? []).map((p) => p.photo_uri),
    ...(b.tables.settings ?? []).filter((s) => s.key === 'biz_logo_uri').map((s) => s.value),
  ];
  return [...new Set(all.filter((u): u is string => typeof u === 'string' && u.startsWith('photos/')))];
}

export async function exportBackup(db: Db): Promise<void> {
  const backup = await exclusive(() => createBackup(db));
  const photos: Record<string, string> = {};
  for (const name of photosIn(backup)) {
    const b = await photoBase64(name);
    if (b) photos[name] = b;
  }
  await shareTextFile(backupFileName(todayDate()), JSON.stringify({ ...backup, photos }), 'application/json');
}

/** Returns null if the person cancels. */
export async function pickBackup(): Promise<(BackupFile & { photos?: Record<string, string> }) | null> {
  allowAway();
  const r = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  if (r.canceled) return null;
  const asset = r.assets[0];
  const text = Platform.OS === 'web' ? await (await fetch(asset.uri)).text() : await new File(asset.uri).text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That file is not a backup from this app');
  }
  return validateBackup(data);
}

export async function restorePhotos(photos: Record<string, string> | undefined): Promise<void> {
  for (const [name, b64] of Object.entries(photos ?? {})) await writePhoto(name, b64);
}
