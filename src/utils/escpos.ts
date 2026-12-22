/** Bytes for common 58mm/80mm thermal receipt printers (ESC/POS). */
export function escposBytes(text: string, logo: number[] = []): number[] {
  // Printers use single-byte code pages, so replace anything outside plain ASCII.
  const ascii = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\n\x20-\x7e]/g, '?');
  // The logo is a ready-made raster image, printed centred above the text.
  const head = logo.length ? [0x1b, 0x61, 0x01, ...logo, 0x1b, 0x61, 0x00] : [];
  return [0x1b, 0x40, ...head, ...Array.from(ascii, (c) => c.charCodeAt(0)), 0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x01];
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? '=' : B64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? '=' : B64[c & 63];
  }
  return out;
}

export function fromBase64(text: string): number[] {
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of text) {
    const value = B64.indexOf(ch);
    if (value < 0) continue;
    buffer = ((buffer << 6) | value) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 255);
    }
  }
  return out;
}
