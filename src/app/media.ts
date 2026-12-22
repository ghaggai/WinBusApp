/**
 * Product photos and the logo. The database stores short relative paths
 * ("photos/x.jpg") so they still work after a restore onto another phone.
 */
import { Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { Directory, File, Paths } from 'expo-file-system';
import { allowAway } from './lock';

const web = Platform.OS === 'web';

export function photoUri(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (web || !stored.startsWith('photos/')) return stored;
  return new File(Paths.document, stored).uri;
}

export async function pickPhoto(source: 'camera' | 'library'): Promise<string | null> {
  allowAway();
  if (source === 'camera') {
    const p = await ImagePicker.requestCameraPermissionsAsync();
    if (!p.granted) throw new Error('Allow camera access in your phone settings to take photos');
  }
  const launch = source === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
  const r = await launch({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.8 });
  if (r.canceled) return null;
  // Shrink, so backups stay small and cheap on mobile data.
  const context = ImageManipulator.manipulate(r.assets[0].uri);
  context.resize({ width: 800 });
  const image = await (await context.renderAsync()).saveAsync({ compress: 0.7, format: SaveFormat.JPEG, base64: web });
  if (web) return `data:image/jpeg;base64,${image.base64}`;
  new Directory(Paths.document, 'photos').create({ idempotent: true, intermediates: true });
  const name = `photos/p${Date.now()}.jpg`;
  await new File(image.uri).copy(new File(Paths.document, name));
  return name;
}

export async function photoBase64(stored: string): Promise<string | null> {
  if (web || !stored.startsWith('photos/')) return null;
  const f = new File(Paths.document, stored);
  return f.exists ? f.base64() : null;
}

export async function photoBytes(stored: string): Promise<ArrayBuffer | null> {
  if (web || !stored.startsWith('photos/')) return null;
  const f = new File(Paths.document, stored);
  return f.exists ? f.arrayBuffer() : null;
}

export async function dataUri(stored: string | null | undefined): Promise<string | null> {
  if (!stored) return null;
  if (stored.startsWith('data:')) return stored;
  const b = await photoBase64(stored);
  return b ? `data:image/jpeg;base64,${b}` : null;
}

export async function writePhoto(stored: string, data: string | Uint8Array): Promise<void> {
  if (web || !/^photos\/[A-Za-z0-9_.-]+$/.test(stored)) return;
  new Directory(Paths.document, 'photos').create({ idempotent: true, intermediates: true });
  const f = new File(Paths.document, stored);
  f.create({ overwrite: true });
  if (typeof data === 'string') await f.write(data, { encoding: 'base64' });
  else await f.write(data);
}
