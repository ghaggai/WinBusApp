import { BusinessProfile } from './settings';
import { SaleDetail, CustomerStatement, paymentLabel } from './sales';
import { formatMoney, formatAmount } from '../utils/money';
import { prettyDate, prettyDateTime } from '../utils/time';
import { LOGO_LONG_URI } from '../brand/logo';

/** Escape text for safe inclusion in HTML (customer names, notes etc. are user-typed). */
export function esc(s: string | null | undefined): string {
  return (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
}

function contactLines(p: BusinessProfile): string[] {
  return [p.address, p.phone && `Tel: ${p.phone}`, p.email, p.taxPin && `PIN: ${p.taxPin}`].filter(Boolean) as string[];
}

/** Plain-text receipt, good for WhatsApp/SMS and 32-column Bluetooth printers. */
export function receiptText(sale: SaleDetail, p: BusinessProfile, width = 32): string {
  const m = (n: number) => formatMoney(n, p.currency);
  const line = '-'.repeat(width);
  const row = (l: string, r: string) => {
    const space = Math.max(1, width - l.length - r.length);
    return l + ' '.repeat(space) + r;
  };
  const out: string[] = [p.name, ...(p.tagline ? [p.tagline] : []), ...contactLines(p), line];
  out.push(`Receipt: ${sale.receiptNo}`, prettyDateTime(sale.createdAt));
  if (sale.customerName) out.push(`Customer: ${sale.customerName}`);
  if (sale.status === 'voided') out.push('*** CANCELLED ***');
  out.push(line);
  for (const i of sale.items) {
    out.push(i.displayName);
    out.push(row(`  ${i.qty} x ${formatAmount(i.unitPrice)}`, formatAmount(i.lineTotal + 0)));
    if (i.discount > 0) out.push(row('  Discount', `-${formatAmount(i.discount)}`));
  }
  out.push(line);
  if (sale.discount > 0) {
    out.push(row('Subtotal', m(sale.subtotal)), row('Discount', `-${m(sale.discount)}`));
  }
  out.push(row('TOTAL', m(sale.total)));
  if (sale.tax > 0) out.push(row(`incl. VAT`, m(sale.tax)));
  if (sale.returnedTotal > 0) out.push(row('Returned', `-${m(sale.returnedTotal)}`));
  for (const pay of sale.payments.filter((x) => x.amount > 0)) {
    out.push(row(`Paid ${paymentLabel(pay.method)}`, m(pay.amount)));
  }
  for (const pay of sale.payments.filter((x) => x.amount < 0)) {
    out.push(row(`Refund ${paymentLabel(pay.method)}`, `-${m(-pay.amount)}`));
  }
  if (sale.status === 'completed' && sale.balance > 0) {
    out.push(row('BALANCE DUE', m(sale.balance)));
    if (sale.dueDate) out.push(`Due: ${prettyDate(sale.dueDate)}`);
    if (p.paymentInstructions) out.push(p.paymentInstructions);
  }
  if (sale.etimsNo) out.push(line, `eTIMS: ${sale.etimsNo}`);
  if (p.receiptFooter) out.push(line, p.receiptFooter);
  if (p.storeLink) out.push(p.storeLink);
  return out.join('\n');
}

/** Short friendly message to send with a receipt over WhatsApp. */
export function receiptMessage(sale: SaleDetail, p: BusinessProfile): string {
  const hello = sale.customerName ? `Hello ${sale.customerName.split(' ')[0]},\n` : '';
  return `${hello}${receiptText(sale, p)}`;
}

const STYLE = `
  body{font-family:Arial,Helvetica,sans-serif;color:#222;margin:24px;font-size:13px}
  .head{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:3px solid #FF4433;padding-bottom:12px;margin-bottom:16px}
  .biz h1{margin:0 0 4px;font-size:22px} .biz div{color:#555}
  .logo{max-height:90px;max-width:240px;margin-bottom:6px}
  .doc{text-align:right} .doc h2{margin:0;font-size:20px;letter-spacing:1px;color:#FF4433}
  table{width:100%;border-collapse:collapse;margin:12px 0}
  th{background:#FFECEA;text-align:left;padding:6px;border-bottom:1px solid #FF4433}
  td{padding:6px;border-bottom:1px solid #e5e5e5} .r{text-align:right}
  .totals{margin-left:auto;width:55%} .totals td{border:none;padding:3px 6px}
  .grand td{font-weight:bold;font-size:15px;border-top:2px solid #222}
  .due{color:#b00020;font-weight:bold} .stamp{color:#b00020;font-size:18px;font-weight:bold;border:2px solid #b00020;display:inline-block;padding:2px 10px;transform:rotate(-6deg)}
  .foot{margin-top:24px;color:#555;text-align:center}
`;

function header(p: BusinessProfile, title: string, metaRows: [string, string][]): string {
  return `<div class="head">
    <div class="biz">
      <img class="logo" src="${esc(p.logoUri ?? LOGO_LONG_URI)}" />
      <h1>${esc(p.name)}</h1>
      ${p.tagline ? `<div>${esc(p.tagline)}</div>` : ''}
      ${contactLines(p).map((l) => `<div>${esc(l)}</div>`).join('')}
    </div>
    <div class="doc"><h2>${esc(title)}</h2>
      ${metaRows.map(([k, v]) => `<div><b>${esc(k)}:</b> ${esc(v)}</div>`).join('')}
    </div></div>`;
}

/** A4 invoice/receipt as HTML, for printing or saving as PDF. */
export function invoiceHtml(sale: SaleDetail, p: BusinessProfile, kind: 'invoice' | 'receipt' = sale.balance > 0 ? 'invoice' : 'receipt'): string {
  const m = (n: number) => esc(formatMoney(n, p.currency));
  const title = kind === 'invoice' ? 'INVOICE' : 'RECEIPT';
  const meta: [string, string][] = [['No', sale.receiptNo], ['Date', prettyDate(sale.createdAt.slice(0, 10))]];
  if (sale.dueDate && sale.balance > 0) meta.push(['Due', prettyDate(sale.dueDate)]);
  if (sale.etimsNo) meta.push(['eTIMS', sale.etimsNo]);
  const bill = sale.customerName
    ? `<p><b>Billed to:</b> ${esc(sale.customerName)}${sale.customerPhone ? ' (' + esc(sale.customerPhone) + ')' : ''}</p>`
    : '';
  const rows = sale.items
    .map(
      (i) => `<tr><td>${esc(i.displayName)}</td><td class="r">${i.qty}</td><td class="r">${m(i.unitPrice)}</td>
      <td class="r">${i.discount > 0 ? m(i.discount) : '-'}</td><td class="r">${m(i.lineTotal)}</td></tr>`,
    )
    .join('');
  const tot: string[] = [];
  if (sale.discount > 0) tot.push(`<tr><td>Subtotal</td><td class="r">${m(sale.subtotal)}</td></tr>`, `<tr><td>Discount</td><td class="r">-${m(sale.discount)}</td></tr>`);
  tot.push(`<tr class="grand"><td>Total</td><td class="r">${m(sale.total)}</td></tr>`);
  if (sale.tax > 0) tot.push(`<tr><td>VAT included (${p.vatRate}%)</td><td class="r">${m(sale.tax)}</td></tr>`);
  if (sale.returnedTotal > 0) tot.push(`<tr><td>Returned goods</td><td class="r">-${m(sale.returnedTotal)}</td></tr>`);
  for (const pay of sale.payments) {
    tot.push(`<tr><td>${pay.amount < 0 ? 'Refund' : 'Paid'} - ${esc(paymentLabel(pay.method))}${pay.reference ? ' ' + esc(pay.reference) : ''}</td><td class="r">${pay.amount < 0 ? '-' : ''}${m(Math.abs(pay.amount))}</td></tr>`);
  }
  if (sale.status === 'completed' && sale.balance > 0) tot.push(`<tr class="due"><td>Balance due</td><td class="r">${m(sale.balance)}</td></tr>`);
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>
    ${header(p, title, meta)}
    ${sale.status === 'voided' ? '<div class="stamp">CANCELLED</div>' : ''}
    ${bill}
    <table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Price</th><th class="r">Discount</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>
    <table class="totals">${tot.join('')}</table>
    ${sale.notes ? `<p><b>Notes:</b> ${esc(sale.notes)}</p>` : ''}
    ${sale.balance > 0 && p.paymentInstructions ? `<p><b>How to pay:</b> ${esc(p.paymentInstructions)}</p>` : ''}
    <div class="foot">${esc(p.receiptFooter)}</div></body></html>`;
}

/** Customer account statement as HTML. */
export function statementHtml(customerName: string, st: CustomerStatement, p: BusinessProfile, asOf: string): string {
  const m = (n: number) => esc(formatMoney(n, p.currency));
  const rows = st.lines
    .map(
      (l) => `<tr><td>${esc(prettyDate(l.date.slice(0, 10)))}</td><td>${esc(l.description)}</td>
      <td class="r">${l.debit ? m(l.debit) : ''}</td><td class="r">${l.credit ? m(l.credit) : ''}</td><td class="r">${m(l.balance)}</td></tr>`,
    )
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>
    ${header(p, 'STATEMENT', [['As at', prettyDate(asOf)], ['Customer', customerName]])}
    <table><thead><tr><th>Date</th><th>Details</th><th class="r">Charges</th><th class="r">Payments</th><th class="r">Balance</th></tr></thead>
    <tbody>${st.openingBalance ? `<tr><td></td><td>Balance brought forward</td><td></td><td></td><td class="r">${m(st.openingBalance)}</td></tr>` : ''}${rows}</tbody></table>
    <table class="totals"><tr class="grand"><td>Amount due</td><td class="r">${m(st.closingBalance)}</td></tr></table>
    ${st.closingBalance > 0 && p.paymentInstructions ? `<p><b>How to pay:</b> ${esc(p.paymentInstructions)}</p>` : ''}
    <div class="foot">${esc(p.receiptFooter)}</div></body></html>`;
}

/** Polite payment reminder for WhatsApp/SMS. */
export function reminderMessage(customerName: string, owing: number, p: BusinessProfile, dueDate?: string | null): string {
  const first = customerName.split(' ')[0];
  let msg = `Hello ${first}, this is a friendly reminder from ${p.name} that you have an outstanding balance of ${formatMoney(owing, p.currency)}`;
  if (dueDate) msg += ` (due ${prettyDate(dueDate)})`;
  msg += '.';
  if (p.paymentInstructions) msg += ` ${p.paymentInstructions}`;
  return `${msg} Thank you!`;
}

export function birthdayMessage(customerName: string, p: BusinessProfile): string {
  return `Happy birthday ${customerName.split(' ')[0]}! From all of us at ${p.name}. Pop in or message us for a special treat.`;
}

/** A branded page for reports: heading, details, then any number of tables. */
export function reportHtml(
  p: BusinessProfile,
  title: string,
  meta: [string, string][],
  tables: { heading?: string; rows: (string | number | null)[][]; headed?: boolean }[],
): string {
  const cell = (tag: 'td' | 'th', v: string | number | null, i: number) => `<${tag}${i && typeof v === 'string' && /^-?[\d,.]+$|^-?[A-Za-z]{2,4} [\d,.]+$/.test(v) ? ' class="r"' : ''}>${esc(v === null ? '' : String(v))}</${tag}>`;
  const body = tables
    .map((t) => {
      const rows = t.rows.map((r, n) => `<tr>${r.map((v, i) => cell(t.headed && n === 0 ? 'th' : 'td', v, i)).join('')}</tr>`).join('');
      return `${t.heading ? `<h3>${esc(t.heading)}</h3>` : ''}<table>${rows}</table>`;
    })
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${STYLE}</style></head><body>
    ${header(p, title, meta)}${body}</body></html>`;
}
