import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useAction, useApp, useQuery } from '../app/store';
import {
  alert, Badge, Button, Card, Chips, confirm, DateField, Empty, Field, fmt, IconButton, Line, List, ListItem,
  money, MoneyField, moneyText, Row, s, Screen, Sheet, T, Toggle,
} from '../app/ui';
import { colors } from '../app/theme';
import { dataUri, photoUri } from '../app/media';
import { exclusive } from '../app/lock';
import { bluetoothPrint, printHtml, sendSms, sendWhatsApp, sharePdf } from '../app/output';
import { findByCode, listCategories, searchSellable, SellableItem } from '../domain/catalog';
import {
  createSale, getSale, listSales, PAYMENT_METHODS, paymentLabel, PaymentInput, PaymentMethod, receiveCustomerPayment,
  recordReturn, SaleDetail, voidSale,
} from '../domain/sales';
import { discountForCode, loyaltyFor } from '../domain/promos';
import { listCustomers } from '../domain/contacts';
import { invoiceHtml, receiptMessage, receiptText } from '../domain/documents';
import { getNumberSetting } from '../domain/settings';
import { prettyDate, prettyDateTime } from '../utils/time';
import { MpesaReceipts } from '../components/mpesa';
import { EtimsCard } from '../components/etims';
import { ReceiptImageButton } from '../components/receiptImage';
import { syncMpesa } from '../app/mpesa';
import { isFresh, listUnclaimed, MpesaReceipt, receiptsForSale } from '../domain/mpesaReceipts';
import { scan } from './scanner';
import { CustomerPicker, emptyPay, PaymentFields, PayState, Stepper, toPayment } from '../components/common';

export function SellScreen() {
  const nav = useNavigation<any>();
  const { db, profile, cart, setCart } = useApp();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<number | null>(null);
  const categories = useQuery((d) => listCategories(d), []);
  const items = useQuery((d) => searchSellable(d, { search: q, categoryId: category ?? undefined, limit: 100 }), [q, category]);
  const receipts = useQuery((d) => listUnclaimed(d), []);
  const latest = receipts?.find((r) => isFresh(r));
  const { user } = useApp();
  const { busy, run } = useAction();

  const add = (i: SellableItem) =>
    setCart((c) => {
      const found = c.find((l) => l.variantId === i.variantId);
      if (found) return c.map((l) => (l === found ? { ...l, qty: l.qty + 1 } : l));
      return [...c, { variantId: i.variantId, name: i.displayName, qty: 1, unitPrice: i.sellingPrice, listPrice: i.sellingPrice, stockQty: i.stockQty }];
    });

  const count = cart.reduce((n, l) => n + l.qty, 0);
  const total = cart.reduce((n, l) => n + l.qty * l.unitPrice, 0);

  /** Exact cash, no customer, no discount: the most common hand-entered sale. */
  const cashSale = () =>
    confirm('Cash sale', `Received ${fmt(total, profile.currency)} in cash?`, 'Save sale', () => run(async () => {
      const r = await exclusive(() => createSale(db, {
        items: cart.map((l) => ({ variantId: l.variantId, qty: l.qty, unitPrice: l.unitPrice })),
        payments: total > 0 ? [{ method: 'cash', amount: total }] : [],
        createdBy: user?.id,
      }));
      setCart([]);
      nav.navigate('SaleDetail', { id: r.saleId, fresh: true, change: 0 });
    }));

  return (
    <View style={s.fill}>
      <List
        data={items}
        keyOf={(i) => i.variantId}
        empty="Nothing to sell yet. Add products in the Products tab."
        header={
          <View style={{ gap: 8 }}>
            <Row>
              <View style={s.fill}>
                <Field placeholder="Search name or code" value={q} onChangeText={setQ} />
              </View>
              <Button
                title="Scan"
                icon="barcode-outline"
                kind="secondary"
                onPress={() =>
                  scan(nav, async (code) => {
                    const i = await exclusive(() => findByCode(db, code));
                    if (i) add(i);
                    else alert('Not found', `No item has the code ${code}`);
                  })
                }
              />
            </Row>
            {categories?.length ? (
              <Chips options={[{ value: null, label: 'All' }, ...categories.filter((c) => c.productCount > 0).map((c) => ({ value: c.id as number | null, label: c.name }))]} value={category} onChange={setCategory} />
            ) : null}
          </View>
        }
        render={(i) => {
          const inCart = cart.find((l) => l.variantId === i.variantId)?.qty;
          return (
            <ListItem
              title={i.displayName}
              subtitle={i.stockQty > 0 ? `${i.stockQty} left` : 'Out of stock'}
              image={photoUri(i.photoUri)}
              icon="bag-outline"
              right={fmt(i.sellingPrice, profile.currency)}
              badge={inCart ? <Badge text={`${inCart} in sale`} /> : undefined}
              onPress={() => add(i)}
            />
          );
        }}
      />
      {count > 0 || latest ? (
        <View style={s.footer}>
          {latest ? <T kind="heading" color={colors.primary}>M-Pesa {fmt(latest.amount, profile.currency)} received{latest.customer ? ` from ${latest.customer}` : ''}</T> : null}
          {count > 0 ? (
            <Row>
              {!latest ? <Button kind="secondary" title="Cash" icon="cash-outline" busy={busy} onPress={cashSale} /> : null}
              <Button style={s.fill} title={`Charge ${fmt(total, profile.currency)}  (${count})`} icon="cart-outline" onPress={() => nav.navigate('Checkout')} />
            </Row>
          ) : <T kind="muted">Add the items sold, then tap Charge.</T>}
        </View>
      ) : null}
    </View>
  );
}

export function CheckoutScreen() {
  const nav = useNavigation<any>();
  const { db, profile, cart, setCart, can, user } = useApp();
  const { busy, run } = useAction();
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [discount, setDiscount] = useState('');
  const [code, setCode] = useState('');
  const [usePoints, setUsePoints] = useState(false);
  const [later, setLater] = useState(false);
  const [pay, setPay] = useState<PayState>(emptyPay);
  const [pay2, setPay2] = useState<PayState | null>(null);
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const loyalty = useQuery(async (d) => (customerId ? loyaltyFor(d, customerId) : null), [customerId]);
  const receipts = useQuery((d) => listUnclaimed(d), []);
  const customers = useQuery((d) => listCustomers(d), []);
  const [receipt, setReceipt] = useState<MpesaReceipt | null>(null);
  // Set once the person chooses how this sale was paid, so a new alert never overwrites it.
  const touched = useRef(false);
  // The customer picked from a payment's phone number, so it can be taken back with the payment.
  const autoCustomer = useRef<number | null>(null);

  useEffect(() => {
    syncMpesa(db).catch(() => undefined);
  }, [db]);

  const fill = (r: MpesaReceipt | null) => {
    setReceipt(r);
    const previous = autoCustomer.current;
    autoCustomer.current = null;
    if (previous !== null) setCustomerId((id) => (id === previous ? null : id));
    if (!r) {
      if (receipt) setPay(emptyPay());
      return;
    }
    setLater(false);
    setPay({ method: 'mpesa', amount: moneyText(r.amount), reference: r.transactionCode });
    const digits = /(?:254|0)([17]\d{8})\b/.exec(r.customer)?.[1];
    const match = digits ? customers?.find((x) => x.phone?.replace(/\D/g, '').endsWith(digits)) : undefined;
    if (match && (customerId === null || customerId === previous)) {
      autoCustomer.current = match.id;
      setCustomerId(match.id);
    }
  };

  const newest = receipts?.find((r) => isFresh(r));
  useEffect(() => {
    // Only an empty form is filled. A payment that arrives later is offered, never swapped in.
    if (!touched.current && !receipt && newest && customers) fill(newest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest?.transactionCode, !!customers]);

  const choose = (r: MpesaReceipt | null) => {
    touched.current = true;
    fill(r);
  };
  const editPay = (p: PayState) => {
    touched.current = true;
    if (receipt && p.method !== 'mpesa') {
      // Switching to cash or bank: drop the M-Pesa amount and code.
      fill(null);
      setPay({ method: p.method, amount: '', reference: '' });
      return;
    }
    if (receipt && p.reference !== receipt.transactionCode) setReceipt(null);
    setPay(p);
  };

  const subtotal = cart.reduce((n, l) => n + l.qty * l.unitPrice, 0);
  const safe = (t: string) => {
    try { return money(t); } catch { return 0; }
  };
  const manual = Math.min(safe(discount), subtotal);
  const codeInfo = useQuery(async (d) => {
    if (!code.trim()) return { off: 0, error: null as string | null };
    try {
      return { off: await discountForCode(d, code, subtotal - manual), error: null };
    } catch (e) {
      return { off: 0, error: (e as Error).message };
    }
  }, [code, subtotal, manual]);
  const afterCode = subtotal - manual - (codeInfo?.off ?? 0);
  const points = usePoints && loyalty?.enabled ? Math.min(loyalty.points, Math.floor(afterCode / loyalty.pointValue)) : 0;
  const total = afterCode - points * (loyalty?.pointValue ?? 0);

  const second = pay2 ? safe(pay2.amount) : 0;
  const due = Math.max(0, total - second);
  const received = later ? 0 : pay.amount.trim() ? safe(pay.amount) : due;
  const change = pay.method === 'cash' ? Math.max(0, received - due) : 0;
  const owing = Math.max(0, total - Math.min(received, due) - second);

  const update = (variantId: number, patch: { qty?: number; unitPrice?: number }) =>
    setCart((c) => c.map((l) => (l.variantId === variantId ? { ...l, ...patch } : l)).filter((l) => l.qty > 0));

  const complete = () =>
    run(async () => {
      if (cart.length === 0) throw new Error('Add something to sell first');
      const payments: PaymentInput[] = [];
      if (!later) {
        const first = toPayment(pay, due);
        if (first) payments.push({ ...first, amount: first.method === 'cash' ? Math.min(first.amount, due) : first.amount });
      }
      if (receipt && !later && safe(pay.amount) > due) {
        throw new Error(`The customer paid ${fmt(safe(pay.amount), profile.currency)} but this sale is ${fmt(due, profile.currency)}. Add the missing item or change the price.`);
      }
      if (pay2) {
        const p = toPayment(pay2);
        if (p) payments.push(p);
      }
      const r = await exclusive(() =>
        createSale(db, {
          customerId,
          items: cart.map((l) => ({ variantId: l.variantId, qty: l.qty, unitPrice: l.unitPrice })),
          discount: money(discount, 'Discount'),
          discountCode: code,
          redeemPoints: points,
          payments,
          dueDate,
          notes,
          createdBy: user?.id,
        }),
      );
      setCart([]);
      nav.replace('SaleDetail', { id: r.saleId, fresh: true, change });
    });

  if (cart.length === 0) return <Screen><Empty text="The sale is empty." /></Screen>;

  return (
    <Screen footer={<Button title={owing > 0 ? `Save sale (${fmt(owing, profile.currency)} on credit)` : `Complete sale ${fmt(total, profile.currency)}`} icon="checkmark" onPress={complete} busy={busy} />}>
      {cart.map((l) => (
        <Card key={l.variantId}>
          <Row>
            <T kind="heading" style={s.fill}>{l.name}</T>
            <IconButton icon="trash-outline" color={colors.danger} label={`Remove ${l.name}`} onPress={() => update(l.variantId, { qty: 0 })} />
          </Row>
          <Row>
            <Stepper label={l.name} value={l.qty} onChange={(qty) => update(l.variantId, { qty })} />
            <View style={s.fill} />
            <T kind="heading">{fmt(l.qty * l.unitPrice, profile.currency)}</T>
          </Row>
          {l.qty > l.stockQty ? <T kind="muted" color={colors.danger}>Only {l.stockQty} in stock</T> : null}
          {can('give_discounts') ? <PriceEdit price={l.unitPrice} list={l.listPrice} onSave={(unitPrice) => update(l.variantId, { unitPrice })} /> : null}
        </Card>
      ))}

      <CustomerPicker value={customerId} onChange={(id) => { setCustomerId(id); setUsePoints(false); }} />
      {loyalty?.enabled && loyalty.points > 0 ? (
        <Toggle label={`Use loyalty points (${loyalty.points})`} hint={`Worth ${fmt(loyalty.points * loyalty.pointValue, profile.currency)}`} value={usePoints} onChange={setUsePoints} />
      ) : null}

      <Row>
        {can('give_discounts') ? (
          <View style={s.fill}><MoneyField label="Discount" value={discount} onChangeText={setDiscount} /></View>
        ) : null}
        <View style={s.fill}><Field label="Discount code" value={code} onChangeText={setCode} autoCapitalize="characters" /></View>
      </Row>
      {codeInfo?.error ? <T kind="muted" color={colors.danger}>{codeInfo.error}</T> : null}

      <Card>
        <Line label="Subtotal" value={fmt(subtotal, profile.currency)} />
        {subtotal !== total ? <Line label="Discounts" value={`-${fmt(subtotal - total, profile.currency)}`} /> : null}
        <Line label="Total" value={fmt(total, profile.currency)} bold />
      </Card>

      <Chips options={[{ value: 'now', label: 'Pay now' }, { value: 'later', label: 'Pay later (credit)' }]} value={later ? 'later' : 'now'} onChange={(v) => { touched.current = true; if (v === 'later') { fill(null); setPay2(null); } setLater(v === 'later'); }} />
      {!later ? (
        <>
          <MpesaReceipts receipts={receipts ?? []} selected={receipt} onSelect={choose} />
          <PaymentFields value={pay} onChange={editPay} label="Amount received (blank = full amount)" placeholder={moneyText(due)} />
          {receipt && received !== due ? (
            <T color={colors.warn}>{received > due ? `That is ${fmt(received - due, profile.currency)} more than the sale.` : `${fmt(due - received, profile.currency)} short. Add a second payment or sell on credit.`}</T>
          ) : null}
          {pay.method === 'cash' && due > 0 ? (
            <Chips options={[...new Set([due, ...[10000, 20000, 50000, 100000, 200000].filter((n) => n > due)])].slice(0, 4).map((n) => ({ value: moneyText(n), label: n === due ? 'Exact' : fmt(n, profile.currency) }))} value={pay.amount} onChange={(amount) => editPay({ ...pay, amount })} />
          ) : null}
          {change > 0 ? <T kind="title">Change: {fmt(change, profile.currency)}</T> : null}
          {pay2 ? (
            <Card>
              <Row><T kind="heading" style={s.fill}>Second payment</T><IconButton icon="close" label="Remove second payment" onPress={() => setPay2(null)} /></Row>
              <PaymentFields value={pay2} onChange={setPay2} />
            </Card>
          ) : (
            <Button kind="secondary" title="Split payment" icon="git-branch-outline" onPress={() => { touched.current = true; setPay2({ ...emptyPay(), method: 'mpesa' }); }} />
          )}
        </>
      ) : null}
      {owing > 0 ? (
        <>
          <T color={colors.warn}>{customerId ? `${fmt(owing, profile.currency)} will be added to what this customer owes.` : 'Choose a customer to sell on credit.'}</T>
          <DateField future label="Pay by" value={dueDate} onChange={setDueDate} />
        </>
      ) : null}
      <Field label="Note on this sale (optional)" value={notes} onChangeText={setNotes} />
    </Screen>
  );
}

function PriceEdit({ price, list, onSave }: { price: number; list: number; onSave: (p: number) => void }) {
  const [text, setText] = useState<string | null>(null);
  if (text === null) {
    const label = `Price each: ${moneyText(price) || '0'}${price !== list ? ` (was ${moneyText(list) || '0'})` : ''} · Change`;
    return <Button kind="secondary" title={label} onPress={() => setText(moneyText(price))} />;
  }
  return (
    <MoneyField
      label="Price each"
      value={text}
      autoFocus
      onChangeText={(t) => {
        setText(t);
        try { onSave(money(t)); } catch { /* keep typing */ }
      }}
      onBlur={() => setText(null)}
    />
  );
}

export function SaleDetailScreen() {
  const nav = useNavigation<any>();
  const { id, fresh, change } = useRoute<any>().params;
  const { db, profile, can, user } = useApp();
  const { busy, run } = useAction();
  const sale = useQuery((d) => getSale(d, id), [id]);
  const paidBy = useQuery((d) => receiptsForSale(d, id), [id]);
  const [sheet, setSheet] = useState<'return' | 'pay' | 'void' | null>(null);
  if (!sale) return <Screen><Empty text="Loading…" /></Screen>;

  const forPrint = async () => ({ ...profile, logoUri: await dataUri(profile.logoUri) });
  const printThermal = () =>
    run(async () => {
      const width = await exclusive(() => getNumberSetting(db, 'receipt_width', 32));
      await bluetoothPrint(receiptText(sale, profile, width));
    });
  const returnable = sale.status === 'completed' && sale.items.some((i) => i.qty > i.returnedQty);

  return (
    <Screen footer={fresh ? <Button title="New sale" icon="add" onPress={() => nav.goBack()} /> : undefined}>
      {fresh ? (
        <Card style={{ backgroundColor: colors.primarySoft }}>
          <T kind="title">Sale saved</T>
          {change > 0 ? <T kind="big">Change: {fmt(change, profile.currency)}</T> : null}
        </Card>
      ) : null}
      <Card>
        <Row>
          <T kind="title" style={s.fill}>{sale.receiptNo}</T>
          {sale.status === 'voided' ? <Badge tone="danger" text="Cancelled" /> : sale.balance > 0 ? <Badge tone="warn" text={`Owes ${fmt(sale.balance, profile.currency)}`} /> : <Badge text="Paid" />}
        </Row>
        <T kind="muted">{prettyDateTime(sale.createdAt)}{sale.customerName ? ` · ${sale.customerName}` : ''}</T>
        {sale.items.map((i) => (
          <Line key={i.id} label={`${i.qty} x ${i.displayName}${i.returnedQty ? ` (${i.returnedQty} returned)` : ''}`} value={fmt(i.lineTotal, profile.currency)} />
        ))}
        {sale.discount > 0 ? <Line label="Discount" value={`-${fmt(sale.discount, profile.currency)}`} /> : null}
        <Line label="Total" value={fmt(sale.total, profile.currency)} bold />
        {sale.returnedTotal > 0 ? <Line label="Returned" value={`-${fmt(sale.returnedTotal, profile.currency)}`} /> : null}
        {sale.payments.map((p) => (
          <Line key={p.id} label={`${p.amount < 0 ? 'Refunded' : p.kind === 'deposit' ? 'Deposit' : 'Paid'} · ${paymentLabel(p.method)}${p.reference ? ` ${p.reference}` : ''}`} value={fmt(Math.abs(p.amount), profile.currency)} />
        ))}
        {paidBy?.filter((r) => r.customer).map((r) => <T key={r.id} kind="muted">{r.transactionCode} paid by {r.customer}</T>)}
        {sale.dueDate && sale.balance > 0 ? <T kind="muted">Due {prettyDate(sale.dueDate)}</T> : null}
        {sale.notes ? <T kind="muted">{sale.notes}</T> : null}
        {sale.voidReason ? <T kind="muted">Cancelled: {sale.voidReason}</T> : null}
      </Card>

      {profile.taxPin && sale.status === 'completed' ? <EtimsCard sale={sale} /> : null}

      <ReceiptImageButton sale={sale} />
      <Button kind="secondary" title="Send receipt on WhatsApp" icon="logo-whatsapp" onPress={() => sendWhatsApp(sale.customerPhone, receiptMessage(sale, profile))} />
      <Row>
        <Button style={s.fill} kind="secondary" title="SMS" icon="chatbubble-outline" onPress={() => sendSms(sale.customerPhone, receiptText(sale, profile))} />
        <Button style={s.fill} kind="secondary" title="Bluetooth" icon="print-outline" onPress={printThermal} />
      </Row>
      <Row>
        <Button style={s.fill} kind="secondary" title="Print" icon="document-outline" onPress={() => run(async () => printHtml(invoiceHtml(sale, await forPrint())))} />
        <Button style={s.fill} kind="secondary" title="Share PDF" icon="share-outline" onPress={() => run(async () => sharePdf(invoiceHtml(sale, await forPrint()), `${sale.balance > 0 ? 'Invoice' : 'Receipt'} ${sale.receiptNo}`))} />
      </Row>
      {sale.balance > 0 && sale.customerId ? <Button title="Receive payment" icon="cash-outline" onPress={() => setSheet('pay')} /> : null}
      {returnable && can('void_sales') ? <Button kind="secondary" title="Return / refund" icon="return-down-back-outline" onPress={() => setSheet('return')} /> : null}
      {sale.status === 'completed' && sale.returns.length === 0 && can('void_sales') ? <Button kind="danger" title="Cancel this sale" onPress={() => setSheet('void')} /> : null}

      <Sheet visible={sheet === 'pay'} title="Receive payment" onClose={() => setSheet(null)}>
        <PayOff owing={sale.balance} busy={busy} onSave={(p) => run(async () => {
          await exclusive(() => receiveCustomerPayment(db, { ...p, customerId: sale.customerId!, saleId: sale.id, createdBy: user?.id }));
          setSheet(null);
        })} />
      </Sheet>
      <Sheet visible={sheet === 'return'} title="Return items" onClose={() => setSheet(null)}>
        <ReturnForm sale={sale} busy={busy} onSave={(input) => run(async () => {
          const r = await exclusive(() => recordReturn(db, { ...input, saleId: sale.id, createdBy: user?.id }));
          setSheet(null);
          alert('Return saved', r.refunded > 0 ? `Give the customer back ${fmt(r.refunded, profile.currency)}.` : 'The amount was taken off what the customer owes.');
        })} />
      </Sheet>
      <Sheet visible={sheet === 'void'} title="Cancel sale" onClose={() => setSheet(null)}>
        <VoidForm busy={busy} onSave={(reason) => confirm('Cancel this sale?', 'Items go back into stock and payments are refunded.', 'Cancel sale', () => run(async () => {
          await exclusive(() => voidSale(db, { saleId: sale.id, reason, createdBy: user?.id }));
          setSheet(null);
        }), true)} />
      </Sheet>
    </Screen>
  );
}

export function PayOff({ owing, onSave, busy }: { owing: number; busy: boolean; onSave: (p: { amount: number; method: PaymentMethod; reference: string }) => void }) {
  const { profile } = useApp();
  const [pay, setPay] = useState<PayState>(emptyPay);
  return (
    <>
      <T>Owing: {fmt(owing, profile.currency)}</T>
      <PaymentFields value={pay} onChange={setPay} label="Amount (blank = everything)" placeholder={moneyText(owing)} />
      <Button title="Save payment" busy={busy} onPress={() => {
        try {
          const p = toPayment(pay, owing);
          if (p) onSave({ amount: p.amount, method: p.method, reference: pay.reference });
        } catch (e) { alert('Please check', (e as Error).message); }
      }} />
    </>
  );
}

function ReturnForm({ sale, onSave, busy }: { sale: SaleDetail; busy: boolean; onSave: (i: { items: { saleItemId: number; qty: number }[]; refundMethod: PaymentMethod; restock: boolean; reason: string }) => void }) {
  const [qty, setQty] = useState<Record<number, number>>({});
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [restock, setRestock] = useState(true);
  const [reason, setReason] = useState('');
  return (
    <>
      {sale.items.filter((i) => i.qty > i.returnedQty).map((i) => (
        <Row key={i.id}>
          <T style={s.fill}>{i.displayName}</T>
          <Stepper label={i.displayName} value={qty[i.id] ?? 0} max={i.qty - i.returnedQty} onChange={(v) => setQty({ ...qty, [i.id]: v })} />
        </Row>
      ))}
      <T kind="muted">If money is due back, pay it by:</T>
      <Chips options={PAYMENT_METHODS.map((m) => ({ value: m.id, label: m.label }))} value={method} onChange={setMethod} />
      <Toggle label="Put back into stock" hint="Turn off if the item is damaged" value={restock} onChange={setRestock} />
      <Field label="Reason" value={reason} onChangeText={setReason} />
      <Button title="Save return" busy={busy} onPress={() => onSave({ items: Object.entries(qty).filter(([, n]) => n > 0).map(([k, n]) => ({ saleItemId: Number(k), qty: n })), refundMethod: method, restock, reason })} />
    </>
  );
}

export function VoidForm({ onSave, busy }: { onSave: (reason: string) => void; busy: boolean }) {
  const [reason, setReason] = useState('');
  return (
    <>
      <Field label="Reason" value={reason} onChangeText={setReason} />
      <Button kind="danger" title="Confirm cancellation" busy={busy} disabled={!reason.trim()} onPress={() => onSave(reason)} />
    </>
  );
}

export function SalesHistoryScreen() {
  const nav = useNavigation<any>();
  const { profile } = useApp();
  const [q, setQ] = useState('');
  const [owing, setOwing] = useState('all');
  const sales = useQuery((d) => listSales(d, { search: q, onlyOwing: owing === 'owing' }), [q, owing]);
  return (
    <List
      data={sales}
      keyOf={(x) => x.id}
      empty="No sales yet."
      header={
        <View style={{ gap: 8 }}>
          <Field placeholder="Receipt number, customer or phone" value={q} onChangeText={setQ} />
          <Chips options={[{ value: 'all', label: 'All' }, { value: 'owing', label: 'Not fully paid' }]} value={owing} onChange={setOwing} />
        </View>
      }
      render={(x) => (
        <ListItem
          title={x.customerName ?? 'Walk-in customer'}
          subtitle={`${x.receiptNo} · ${prettyDateTime(x.createdAt)} · ${x.itemCount} ${x.itemCount === 1 ? 'item' : 'items'}`}
          right={fmt(x.total, profile.currency)}
          badge={x.status === 'voided' ? <Badge tone="danger" text="Cancelled" /> : x.balance > 0 ? <Badge tone="warn" text={`Owes ${fmt(x.balance, profile.currency)}`} /> : x.returnedTotal > 0 ? <Badge tone="muted" text="Returned" /> : undefined}
          onPress={() => nav.navigate('SaleDetail', { id: x.id })}
        />
      )}
    />
  );
}
