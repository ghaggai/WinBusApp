/** Pull the transaction code (and amount) out of a pasted M-Pesa confirmation SMS. */
export function parseMpesa(text: string): { code: string | null; amount: number | null } {
  const t = text.trim();
  // Codes are 10 letters/digits and always mix both, which rules out ordinary words and phone numbers.
  const code =
    (t.toUpperCase().match(/\b[A-Z0-9]{10}\b/g) ?? []).find((c) => /\d/.test(c) && /[A-Z]/.test(c)) ?? null;
  const m = /k(?:sh|es)\.?\s?([\d,]+(?:\.\d{1,2})?)/i.exec(t);
  const amount = m ? Math.round(Number(m[1].replace(/,/g, '')) * 100) : null;
  return { code, amount };
}
