import React, { useState } from 'react';
import { View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useApp, useQuery } from '../app/store';
import { Button, Chips, Empty, Field, IconButton, ListItem, MoneyField, Row, Sheet, T, fmt, money, s } from '../app/ui';
import { photoUri as photoUriSafe } from '../app/media';
import { findByCode, searchSellable, SellableItem } from '../domain/catalog';
import { PAYMENT_METHODS, PaymentInput, PaymentMethod } from '../domain/sales';
import { listCustomers } from '../domain/contacts';
import { parseMpesa } from '../utils/mpesa';
import { exclusive } from '../app/lock';
import { scan } from '../screens/scanner';
import { alert, Picker } from '../app/ui';

export function Stepper({ value, onChange, min = 0, max, label }: { value: number; onChange: (v: number) => void; min?: number; max?: number; label: string }) {
  return (
    <Row>
      <IconButton icon="remove-circle-outline" label={`Less ${label}`} onPress={() => onChange(Math.max(min, value - 1))} />
      <T kind="heading" style={{ minWidth: 28, textAlign: 'center' }}>{value}</T>
      <IconButton icon="add-circle-outline" label={`More ${label}`} onPress={() => onChange(max === undefined ? value + 1 : Math.min(max, value + 1))} />
    </Row>
  );
}

/** Button that opens a searchable (or scannable) list of stock items. */
export function ItemPicker({ title, onPick, showCost }: { title: string; onPick: (item: SellableItem) => void; showCost?: boolean }) {
  const nav = useNavigation<any>();
  const { db, profile } = useApp();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const items = useQuery((d) => searchSellable(d, { search: q, limit: 60 }), [q]);
  const pick = (i: SellableItem) => {
    onPick(i);
    setOpen(false);
  };
  return (
    <>
      <Row>
        <Button style={s.fill} kind="secondary" icon="add" title={title} onPress={() => { setQ(''); setOpen(true); }} />
        <Button
          kind="secondary"
          icon="barcode-outline"
          title="Scan"
          onPress={() =>
            scan(nav, async (code) => {
              const i = await exclusive(() => findByCode(db, code));
              if (i) onPick(i);
              else alert('Not found', `No item has the code ${code}`);
            })
          }
        />
      </Row>
      <Sheet visible={open} title={title} onClose={() => setOpen(false)}>
        <Field placeholder="Search name or code" value={q} onChangeText={setQ} />
        {items?.map((i) => (
          <ListItem
            key={i.variantId}
            title={i.displayName}
            subtitle={`${i.stockQty} in stock`}
            right={fmt(showCost ? i.costPrice : i.sellingPrice, profile.currency)}
            image={photoUriSafe(i.photoUri)}
            icon="bag-outline"
            onPress={() => pick(i)}
          />
        ))}
        {items?.length === 0 ? <Empty text="No items found. Add the product first." /> : null}
      </Sheet>
    </>
  );
}

export function CustomerPicker({ value, onChange }: { value: number | null; onChange: (id: number | null) => void }) {
  const nav = useNavigation<any>();
  const { profile } = useApp();
  const customers = useQuery((d) => listCustomers(d), []);
  return (
    <Picker
      label="Customer"
      placeholder="Walk-in customer"
      value={value}
      onChange={onChange}
      addLabel="New customer"
      onAdd={() => nav.navigate('CustomerForm', { onCreated: onChange })}
      options={(customers ?? []).map((c) => ({
        value: c.id,
        label: c.name,
        sub: [c.phone, c.balance > 0 ? `owes ${fmt(c.balance, profile.currency)}` : null].filter(Boolean).join(' · '),
      }))}
    />
  );
}

export interface PayState {
  method: PaymentMethod;
  amount: string;
  reference: string;
}

export const emptyPay = (): PayState => ({ method: 'cash', amount: '', reference: '' });

/** Turn what was typed into a payment, or null if nothing was paid. */
export function toPayment(p: PayState, fallbackAmount = 0): PaymentInput | null {
  const amount = p.amount.trim() ? money(p.amount) : fallbackAmount;
  return amount > 0 ? { method: p.method, amount, reference: p.reference } : null;
}

export function PaymentFields({ value, onChange, placeholder, label = 'Amount' }: { value: PayState; onChange: (v: PayState) => void; placeholder?: string; label?: string }) {
  return (
    <View style={{ gap: 8 }}>
      <Chips options={PAYMENT_METHODS.map((m) => ({ value: m.id, label: m.label }))} value={value.method} onChange={(method) => onChange({ ...value, method })} />
      <MoneyField label={label} value={value.amount} placeholder={placeholder} onChangeText={(amount) => onChange({ ...value, amount })} />
      {value.method !== 'cash' ? (
        <Field
          label={value.method === 'mpesa' ? 'M-Pesa code (or paste the whole SMS)' : 'Reference'}
          value={value.reference}
          autoCapitalize="characters"
          onChangeText={(t) => {
            const code = value.method === 'mpesa' && t.trim().includes(' ') ? parseMpesa(t).code : null;
            onChange({ ...value, reference: code ?? t });
          }}
        />
      ) : null}
    </View>
  );
}
