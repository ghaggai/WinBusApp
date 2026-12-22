import React, { useState } from 'react';
import { View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useAction, useApp, useQuery } from '../app/store';
import { Badge, Button, Card, Chips, DateField, Empty, Field, fmt, Line, List, ListItem, money, MoneyField, moneyText, s, Screen, Sheet, T } from '../app/ui';
import { exclusive } from '../app/lock';
import { sendWhatsApp } from '../app/output';
import { addDeposit, cancelOrder, completeOrder, createOrder, getOrder, listOrders, markOrderReady, Order } from '../domain/orders';
import { PAYMENT_METHODS, PaymentMethod } from '../domain/sales';
import { prettyDate } from '../utils/time';
import { CustomerPicker, emptyPay, ItemPicker, PaymentFields, PayState, toPayment } from '../components/common';

const badge = (o: Order) =>
  o.status === 'ready' ? <Badge text="Ready for collection" /> : o.status === 'open' ? <Badge tone="warn" text="Waiting" /> : <Badge tone="muted" text={o.status === 'completed' ? 'Collected' : 'Cancelled'} />;

export function OrdersScreen() {
  const nav = useNavigation<any>();
  const { profile } = useApp();
  const [filter, setFilter] = useState('open');
  const orders = useQuery((d) => listOrders(d, { openOnly: filter === 'open' }), [filter]);
  return (
    <View style={s.fill}>
      <List
        data={orders}
        keyOf={(o) => o.id}
        empty="No orders. Use these for custom or pre-ordered items."
        header={<Chips options={[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All' }]} value={filter} onChange={setFilter} />}
        render={(o) => (
          <ListItem title={o.description} subtitle={`${o.customerName ?? ''}${o.dueDate ? ` · due ${prettyDate(o.dueDate)}` : ''}`} right={fmt(o.total, profile.currency)} rightSub={o.balance ? `${fmt(o.balance, profile.currency)} left` : undefined} badge={badge(o)} onPress={() => nav.navigate('OrderDetail', { id: o.id })} />
        )}
      />
      <View style={s.footer}><Button title="New order" icon="add" onPress={() => nav.navigate('OrderForm')} /></View>
    </View>
  );
}

export function OrderFormScreen() {
  const nav = useNavigation<any>();
  const { db, user, can } = useApp();
  const { busy, run } = useAction();
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [variantId, setVariantId] = useState<number | null>(null);
  const [description, setDescription] = useState('');
  const [qty, setQty] = useState('1');
  const [total, setTotal] = useState('');
  const [cost, setCost] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [pay, setPay] = useState<PayState>(emptyPay);
  return (
    <Screen footer={<Button title="Save order" busy={busy} onPress={() => run(async () => {
      if (!customerId) throw new Error('Choose the customer');
      const id = await exclusive(() => createOrder(db, { customerId, variantId, description, qty: variantId ? Number(qty) : 1, total: money(total, 'Price'), cost: money(cost, 'Cost'), dueDate, notes, deposit: toPayment(pay), createdBy: user?.id }));
      nav.replace('OrderDetail', { id });
    })} />}>
      <CustomerPicker value={customerId} onChange={setCustomerId} />
      <ItemPicker title="Pre-order an item" onPick={(i) => { setVariantId(i.variantId); setDescription(i.displayName); setTotal(moneyText(i.sellingPrice * (Number(qty) || 1))); }} />
      {variantId ? <Button kind="secondary" title="Make it a custom item instead" onPress={() => setVariantId(null)} /> : null}
      <Field label="What is being ordered" value={description} onChangeText={setDescription} multiline />
      {variantId ? <Field label="Quantity" value={qty} onChangeText={setQty} keyboardType="number-pad" /> : null}
      <MoneyField label="Total price agreed" value={total} onChangeText={setTotal} />
      {!variantId && can('view_profit') ? <MoneyField label="What it will cost you (for profit)" value={cost} onChangeText={setCost} /> : null}
      <DateField future label="Promised date" value={dueDate} onChange={setDueDate} />
      <T kind="heading">Deposit</T>
      <PaymentFields value={pay} onChange={setPay} label="Deposit paid now (optional)" />
      <Field label="Notes" value={notes} onChangeText={setNotes} />
    </Screen>
  );
}

export function OrderDetailScreen() {
  const nav = useNavigation<any>();
  const { id } = useRoute<any>().params;
  const { db, profile, user, can } = useApp();
  const { busy, run } = useAction();
  const [sheet, setSheet] = useState<'deposit' | 'collect' | 'cancel' | null>(null);
  const [pay, setPay] = useState<PayState>(emptyPay);
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const o = useQuery((d) => getOrder(d, id), [id]);
  if (!o) return <Screen><Empty text="Loading…" /></Screen>;
  const open = o.status === 'open' || o.status === 'ready';
  const c = profile.currency;
  const message = `Hello ${o.customerName?.split(' ')[0] ?? ''}, ${o.status === 'ready' ? 'your order is ready for collection' : 'an update on your order'} (${o.orderNo}: ${o.description}).${o.balance ? ` Balance: ${fmt(o.balance, c)}.` : ''} ${profile.name}`;
  const close = () => { setSheet(null); setPay(emptyPay()); };
  return (
    <Screen>
      <Card>
        <T kind="title">{o.orderNo}</T>
        {badge(o)}
        <T>{o.description}</T>
        <T kind="muted">{o.customerName}{o.dueDate ? ` · due ${prettyDate(o.dueDate)}` : ''}</T>
        {o.notes ? <T kind="muted">{o.notes}</T> : null}
        <Line label="Price" value={fmt(o.total, c)} />
        <Line label="Deposits" value={fmt(o.deposited, c)} />
        {open ? <Line label="Still to pay" value={fmt(o.balance, c)} bold /> : null}
        {o.keptDeposit ? <Line label="Deposit kept" value={fmt(o.keptDeposit, c)} /> : null}
      </Card>
      <Button kind="secondary" icon="logo-whatsapp" title="Message customer" onPress={() => sendWhatsApp(o.customerPhone, message)} />
      {open ? (
        <>
          {o.balance > 0 ? <Button kind="secondary" title="Add deposit" icon="cash-outline" onPress={() => setSheet('deposit')} /> : null}
          {o.status === 'open' ? <Button kind="secondary" title="Mark as ready" onPress={() => run(() => exclusive(() => markOrderReady(db, id)))} /> : null}
          <Button title="Customer collects (make sale)" icon="checkmark" onPress={() => setSheet('collect')} />
          {can('void_sales') ? <Button kind="danger" title="Cancel order" onPress={() => setSheet('cancel')} /> : null}
        </>
      ) : null}
      {o.saleId ? <Button kind="secondary" title="View receipt" onPress={() => nav.navigate('SaleDetail', { id: o.saleId })} /> : null}

      <Sheet visible={sheet === 'deposit'} title="Add deposit" onClose={close}>
        <PaymentFields value={pay} onChange={setPay} />
        <Button title="Save deposit" busy={busy} onPress={() => run(async () => {
          const p = toPayment(pay);
          if (!p) throw new Error('Enter the amount');
          await exclusive(() => addDeposit(db, id, p, user?.id));
          close();
        })} />
      </Sheet>
      <Sheet visible={sheet === 'collect'} title="Collect order" onClose={close}>
        <PaymentFields value={pay} onChange={setPay} label="Paid now (blank = everything left, 0 = on credit)" placeholder={moneyText(o.balance)} />
        <Button title="Complete" busy={busy} onPress={() => run(async () => {
          const p = toPayment(pay, o.balance);
          const r = await exclusive(() => completeOrder(db, id, { payments: p ? [p] : [], createdBy: user?.id }));
          close();
          nav.navigate('SaleDetail', { id: r.saleId });
        })} />
      </Sheet>
      <Sheet visible={sheet === 'cancel'} title="Cancel order" onClose={close}>
        {o.deposited > 0 ? (
          <>
            <T>Refund the {fmt(o.deposited, c)} deposit by:</T>
            <Chips options={PAYMENT_METHODS.map((m) => ({ value: m.id, label: m.label }))} value={method} onChange={setMethod} />
            <Button title="Cancel and refund" busy={busy} onPress={() => run(async () => { await exclusive(() => cancelOrder(db, id, { refund: true, method, createdBy: user?.id })); close(); })} />
          </>
        ) : null}
        <Button kind="danger" title={o.deposited > 0 ? 'Cancel and keep the deposit' : 'Cancel order'} busy={busy} onPress={() => run(async () => { await exclusive(() => cancelOrder(db, id, { refund: false, createdBy: user?.id })); close(); })} />
      </Sheet>
    </Screen>
  );
}
