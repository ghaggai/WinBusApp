/** Getting things out of the app: messages, files, printers. */
import { Linking, Platform, Share } from 'react-native';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';
import { smsLink, telLink, whatsappLink } from '../utils/phone';
import { escposBytes, fromBase64, toBase64 } from '../utils/escpos';
import { LOGO_RASTER_BASE64 } from '../brand/logo';
import { allowAway } from './lock';
import { alert } from './ui';

const web = Platform.OS === 'web';

async function open(url: string, failMessage: string): Promise<void> {
  allowAway();
  try {
    await Linking.openURL(url);
  } catch {
    alert('Could not open', failMessage);
  }
}

export async function shareText(message: string): Promise<void> {
  allowAway();
  await Share.share({ message });
}

/** Opens WhatsApp to this number, or lets the person pick a contact if there is none. */
export function sendWhatsApp(phone: string | null | undefined, message: string): Promise<void> {
  const url = whatsappLink(phone, message) ?? `https://wa.me/?text=${encodeURIComponent(message)}`;
  return open(url, 'WhatsApp could not be opened.');
}

export function sendSms(phone: string | null | undefined, message: string): Promise<void> {
  const url = smsLink(phone, message) ?? `sms:?body=${encodeURIComponent(message)}`;
  return open(url, 'The messaging app could not be opened.');
}

export async function call(phone: string | null | undefined): Promise<void> {
  const url = telLink(phone);
  if (url) await open(url, 'The phone app could not be opened.');
}

export async function printHtml(html: string): Promise<void> {
  allowAway();
  await Print.printAsync({ html });
}

function download(name: string, content: string, mime: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = name;
  a.click();
}

export async function shareTextFile(name: string, content: string, mime: string): Promise<void> {
  if (web) return download(name, content, mime);
  const f = new File(Paths.cache, name);
  f.create({ overwrite: true });
  await f.write(content);
  allowAway();
  await Sharing.shareAsync(f.uri, { mimeType: mime, dialogTitle: name });
}

export async function sharePdf(html: string, name: string): Promise<void> {
  if (web) return printHtml(html);
  const { uri } = await Print.printToFileAsync({ html });
  const target = new File(Paths.cache, `${name.replace(/[^A-Za-z0-9 _.-]/g, '')}.pdf`);
  if (target.exists) target.delete();
  await new File(uri).copy(target);
  allowAway();
  await Sharing.shareAsync(target.uri, { mimeType: 'application/pdf', dialogTitle: name });
}

export async function shareImage(uri: string, mimeType = 'image/jpeg'): Promise<void> {
  if (web) return;
  allowAway();
  await Sharing.shareAsync(uri, { mimeType });
}

/**
 * Bluetooth thermal printing goes through the free "RawBT" Android app, which
 * holds the printer pairing and accepts raw receipt data from other apps.
 */
export async function bluetoothPrint(text: string): Promise<void> {
  if (Platform.OS !== 'android') return alert('Android only', 'Bluetooth receipt printing works on Android phones.');
  await open(
    `rawbt:base64,${toBase64(escposBytes(text, fromBase64(LOGO_RASTER_BASE64)))}`,
    'Install the free "RawBT" app from the Play Store, pair your printer in it, then try again.',
  );
}
