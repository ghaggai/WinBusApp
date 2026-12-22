import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useAction, useApp, useQuery } from '../app/store';
import { Badge, Button, Card, confirm, DateField, Empty, Field, fmt, IconButton, Line, List, ListItem, money, MoneyField, moneyText, Picker, Row, s, Screen, Sheet, T, whole } from '../app/ui';
import { colors } from '../app/theme';
import { exclusive } from '../app/lock';
import { call, sendWhatsApp } from '../app/output';
import { archiveSupplier, createSupplier, getSupplier, listSuppliers, Supplier, updateSupplier } from '../domain/contacts';
import { createPurchase, getPurchase, listPurchases, listSupplierBalances, paySupplier, supplierBalance, voidPurchase } from '../domain/purchases';
import { paymentLabel } from '../domain/sales';
import { prettyDate, todayDate } from '../utils/time';
import { emptyPay, ItemPicker, PaymentFields, PayState, toPayment } from '../components/common';
import { PayOff, VoidForm } from './sell';

export function SuppliersScreen() {
  const nav = useNavigation<any>();
  const { profile } = useApp();
  const data = useQuery(async (d) => ({ balances: await listSupplierBalances(d), purchases: await listPurchases(d, { limit: 30 }) }), []);
  const owed = data?.balances.reduce((n, b) => n + b.balance, 0) ?? 0;
  return (
    <Screen
      footer={
        <>
          <Button title="Record stock bought" icon="cube-outline" onPress={() => nav.navigate('PurchaseForm', {})} />
          <Button kind="secondary" title="Add supplier" icon="add" onPress={() => nav.navigate('SupplierForm', {})} />
        </>
      }
    >
      <Card><Line label="You owe suppliers" value={fmt(owed, profile.currency)} bold /></Card>
      <T kind="heading">Suppliers</T>
      {data?.balances.length === 0 ? <Empty text="No suppliers yet." /> : null}
      {data?.balances.map((b) => (
        <ListItem key={b.supplierId} title={b.name} icon="business-outline" subtitle={`${b.purchaseCount} ${b.purchaseCount === 1 ? 'purchase' : 'purchases'}`} right={b.balance ? fmt(b.balance, profile.currency) : undefined} rightSub={b.balance ? 'you owe' : undefined} onPress={() => nav.navigate('SupplierDetail', { id: b.supplierId })} />
      ))}
      <T kind="heading">Recent purchases</T>
      {data?.purchases.map((p) => (
        <ListItem key={p.id} title={p.supplierName ?? 'No supplier'} subtitle={prettyDate(p.purchaseDate)} right={fmt(p.total, profile.currency)}
          badge={p.status === 'voided' ? <Badge tone="danger" text="Cancelled" /> : p.balance > 0 ? <Badge tone="warn" text={`Owe ${fmt(p.balance, profile.currency)}`} /> : undefined}
          onPress={() => nav.navigate('PurchaseDetail', { id: p.id })} />
      ))}
    </Screen>
  );
}

export function SupplierDetailScreen() {
  const nav = useNavigation<any>();
  const { id } = useRoute<any>().params;
  const { db, profile, user } = useApp();
  const { busy, run } = useAction();
  const [paying, setPaying] = useState(false);
  const data = useQuery(async (d) => ({ s: await getSupplier(d, id), balance: await supplierBalance(d, id), purchases: await listPurchases(d, { supplierId: id }) }), [id]);
  const sup = data?.s;
  if (!sup) return <Screen><Empty text="Loading…" /></Screen>;
  return (
    <Screen>
      <Card>
        <T kind="title">{sup.name}</T>
        {sup.contactPerson ? <T>{sup.contactPerson}</T> : null}
        {sup.phone ? <T>{sup.phone}</T> : null}
        {sup.email ? <T kind="muted">{sup.email}</T> : null}
        {sup.address ? <T kind="muted">{sup.address}</T> : null}
        {sup.notes ? <T>{sup.notes}</T> : null}
        <Line label="You owe" value={fmt(data!.balance, profile.currency)} bold />
      </Card>
      {sup.phone ? (
        <Row>
          <Button style={s.fill} kind="secondary" icon="call-outline" title="Call" onPress={() => call(sup.phone)} />
          <Button style={s.fill} kind="secondary" icon="logo-whatsapp" title="WhatsApp" onPress={() => sendWhatsApp(sup.phone, 'Hello, ')} />
        </Row>
      ) : null}
      {data!.balance > 0 ? <Button title="Pay supplier" icon="cash-outline" onPress={() => setPaying(true)} /> : null}
      <Button kind="secondary" title="Record stock bought" icon="cube-outline" onPress={() => nav.navigate('PurchaseForm', { supplierId: id })} />
      {data!.purchases.map((p) => (
        <ListItem key={p.id} title={prettyDate(p.purchaseDate)} subtitle={p.refNo} right={fmt(p.total, profile.currency)} rightSub={p.status === 'voided' ? 'cancelled' : p.balance ? `owe ${fmt(p.balance, profile.currency)}` : 'paid'} onPress={() => nav.navigate('PurchaseDetail', { id: p.id })} />
      ))}
      <Button kind="secondary" title="Edit supplier" onPress={() => nav.navigate('SupplierForm', { id })} />
      <Button kind="danger" title="Remove supplier" onPress={() => confirm('Remove supplier?', 'Past purchases are kept.', 'Remove', () => run(async () => { await exclusive(() => archiveSupplier(db, id)); nav.goBack(); }), true)} />
      <Sheet visible={paying} title="Pay supplier" onClose={() => setPaying(false)}>
        <PayOff owing={data!.balance} busy={busy} onSave={(p) => run(async () => { await exclusive(() => paySupplier(db, { ...p, supplierId: id, createdBy: user?.id })); setPaying(false); })} />
      </Sheet>
    </Screen>
  );
}

export function SupplierFormScreen() {
  const { id, onCreated } = useRoute<any>().params ?? {};
  const { db } = useApp();
  const [initial, setInitial] = useState<Supplier | null | undefined>(id ? undefined : null);
  useEffect(() => {
    if (id) exclusive(() => getSupplier(db, id)).then(setInitial);
  }, [db, id]);
  if (initial === undefined) return <Screen><Empty text="Loading…" /></Screen>;
  return <SupplierForm initial={initial} onCreated={onCreated} />;
}

function SupplierForm({ initial, onCreated }: { initial: Supplier | null; onCreated?: (id: number) => void }) {
  const nav = useNavigation<any>();
  const { db } = useApp();
  const { busy, run } = useAction();
  const [f, setF] = useState({ name: initial?.name ?? '', contactPerson: initial?.contactPerson ?? '', phone: initial?.phone ?? '', email: initial?.email ?? '', address: initial?.address ?? '', notes: initial?.notes ?? '' });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  return (
    <Screen footer={<Button title="Save supplier" busy={busy} onPress={() => run(async () => {
      if (initial) await exclusive(() => updateSupplier(db, initial.id, f));
      else {
        const id = await exclusive(() => createSupplier(db, f));
        onCreated?.(id);
      }
      nav.goBack();
    })} />}>
      <Field label="Supplier name" value={f.name} onChangeText={set('name')} />
      <Field label="Contact person" value={f.contactPerson} onChangeText={set('contactPerson')} />
      <Field label="Phone" value={f.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
      <Field label="Email" value={f.email} onChangeText={set('email')} autoCapitalize="none" keyboardType="email-address" />
      <Field label="Address" value={f.address} onChangeText={set('address')} />
      <Field label="Notes" value={f.notes} onChangeText={set('notes')} multiline />
    </Screen>
  );
}

interface PLine {
  variantId: number;
  name: string;
  qty: string;
  cost: string;
  price: string;
  oldPrice: string;
}

export function PurchaseFormScreen() {
  const nav = useNavigation<any>();
  const params = useRoute<any>().params ?? {};
  const { db, profile, user } = useApp();
  const { busy, run } = useAction();
  const suppliers = useQuery((d) => listSuppliers(d), []);
  const [supplierId, setSupplierId] = useState<number | null>(params.supplierId ?? null);
  const [date, setDate] = useState(todayDate());
  const [refNo, setRefNo] = useState('');
  const [lines, setLines] = useState<PLine[]>([]);
  const [pay, setPay] = useState<PayState>(emptyPay);
  const [dueDate, setDueDate] = useState('');
  const set = (i: number, patch: Partial<PLine>) => setLines((l) => l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const safe = (fn: () => number) => { try { return fn(); } catch { return 0; } };
  const total = lines.reduce((n, l) => n + safe(() => whole(l.qty) * money(l.cost)), 0);
  const paid = safe(() => money(pay.amount));

  const save = () =>
    run(async () => {
      const payment = toPayment(pay);
      await exclusive(() =>
        createPurchase(db, {
          supplierId,
          refNo,
          purchaseDate: date,
          dueDate,
          createdBy: user?.id,
          items: lines.map((l) => ({
            variantId: l.variantId,
            qty: whole(l.qty),
            unitCost: money(l.cost, 'Cost'),
            newSellingPrice: l.price !== l.oldPrice ? money(l.price, 'Selling price') : undefined,
          })),
          payments: payment ? [payment] : [],
        }),
      );
      nav.goBack();
    });

  return (
    <Screen footer={<Button title={`Save purchase ${fmt(total, profile.currency)}`} busy={busy} onPress={save} />}>
      <Picker label="Supplier" value={supplierId} onChange={setSupplierId} options={(suppliers ?? []).map((x) => ({ value: x.id, label: x.name }))} addLabel="New supplier" onAdd={() => nav.navigate('SupplierForm', { onCreated: setSupplierId })} />
      <ItemPicker title="Add item" showCost onPick={(i) => setLines((l) => l.some((x) => x.variantId === i.variantId) ? l : [...l, { variantId: i.variantId, name: i.displayName, qty: '1', cost: moneyText(i.costPrice), price: moneyText(i.sellingPrice), oldPrice: moneyText(i.sellingPrice) }])} />
      {lines.map((l, i) => (
        <Card key={l.variantId}>
          <Row>
            <T kind="heading" style={s.fill}>{l.name}</T>
            <IconButton icon="trash-outline" color={colors.danger} label={`Remove ${l.name}`} onPress={() => setLines((x) => x.filter((_, j) => j !== i))} />
          </Row>
          <Row>
            <View style={s.fill}><Field label="Quantity" value={l.qty} onChangeText={(qty) => set(i, { qty })} keyboardType="number-pad" /></View>
            <View style={s.fill}><MoneyField label="Cost each" value={l.cost} onChangeText={(cost) => set(i, { cost })} /></View>
            <View style={s.fill}><MoneyField label="Sell at" value={l.price} onChangeText={(price) => set(i, { price })} /></View>
          </Row>
        </Card>
      ))}
      <Field label="Supplier invoice number (optional)" value={refNo} onChangeText={setRefNo} />
      <DateField label="Date received" value={date} onChange={setDate} />
      <T kind="heading">Paid now</T>
      <PaymentFields value={pay} onChange={setPay} label="Amount paid (blank = nothing yet)" />
      {total > paid ? (
        <>
          <T color={colors.warn}>You will owe {fmt(total - paid, profile.currency)}.</T>
          <DateField future label="Pay by" value={dueDate} onChange={setDueDate} />
        </>
      ) : null}
    </Screen>
  );
}

export function PurchaseDetailScreen() {
  const { id } = useRoute<any>().params;
  const { db, profile, user } = useApp();
  const { busy, run } = useAction();
  const [sheet, setSheet] = useState<'pay' | 'void' | null>(null);
  const p = useQuery((d) => getPurchase(d, id), [id]);
  if (!p) return <Screen><Empty text="Loading…" /></Screen>;
  return (
    <Screen>
      <Card>
        <T kind="title">{p.supplierName ?? 'Purchase'}</T>
        <T kind="muted">{prettyDate(p.purchaseDate)}{p.refNo ? ` · ${p.refNo}` : ''}</T>
        {p.status === 'voided' ? <Badge tone="danger" text={`Cancelled: ${p.voidReason}`} /> : null}
        {p.items.map((i) => <Line key={i.id} label={`${i.qty} x ${i.itemName}`} value={fmt(i.lineTotal, profile.currency)} />)}
        <Line label="Total" value={fmt(p.total, profile.currency)} bold />
        {p.payments.map((x) => <Line key={x.id} label={`${x.amount < 0 ? 'Refunded' : 'Paid'} · ${paymentLabel(x.method)} ${x.reference ?? ''}`} value={fmt(Math.abs(x.amount), profile.currency)} />)}
        {p.balance > 0 ? <Line label={`You owe${p.dueDate ? ` (by ${prettyDate(p.dueDate)})` : ''}`} value={fmt(p.balance, profile.currency)} bold color={colors.danger} /> : null}
      </Card>
      {p.balance > 0 && p.supplierId ? <Button title="Pay" onPress={() => setSheet('pay')} /> : null}
      {p.status === 'received' ? <Button kind="danger" title="Cancel purchase" onPress={() => setSheet('void')} /> : null}
      <Sheet visible={sheet === 'pay'} title="Pay supplier" onClose={() => setSheet(null)}>
        <PayOff owing={p.balance} busy={busy} onSave={(x) => run(async () => { await exclusive(() => paySupplier(db, { ...x, supplierId: p.supplierId!, purchaseId: p.id, createdBy: user?.id })); setSheet(null); })} />
      </Sheet>
      <Sheet visible={sheet === 'void'} title="Cancel purchase" onClose={() => setSheet(null)}>
        <VoidForm busy={busy} onSave={(reason) => run(async () => { await exclusive(() => voidPurchase(db, { purchaseId: p.id, reason, createdBy: user?.id })); setSheet(null); })} />
      </Sheet>
    </Screen>
  );
}
