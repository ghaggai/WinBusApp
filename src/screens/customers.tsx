import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useAction, useApp, useQuery } from '../app/store';
import { Badge, Button, Card, Chips, confirm, Empty, Field, fmt, Line, List, ListItem, money, MoneyField, moneyText, Row, s, Screen, Sheet, T } from '../app/ui';
import { colors } from '../app/theme';
import { dataUri } from '../app/media';
import { exclusive } from '../app/lock';
import { call, sendSms, sendWhatsApp, sharePdf } from '../app/output';
import { createCustomer, Customer, deleteCustomer, getCustomer, listCustomers, updateCustomer } from '../domain/contacts';
import { customerStatement, listSales, receiveCustomerPayment } from '../domain/sales';
import { loyaltyFor } from '../domain/promos';
import { birthdayMessage, reminderMessage, statementHtml } from '../domain/documents';
import { prettyDate, prettyDateTime, todayDate } from '../utils/time';
import { PayOff } from './sell';

export function CustomersScreen() {
  const nav = useNavigation<any>();
  const { profile } = useApp();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState('all');
  const customers = useQuery((d) => listCustomers(d, { search: q, onlyOwing: filter === 'owing' }), [q, filter]);
  return (
    <View style={s.fill}>
      <List
        data={customers}
        keyOf={(c) => c.id}
        empty={filter === 'owing' ? 'Nobody owes you money.' : 'No customers yet.'}
        header={
          <View style={{ gap: 8 }}>
            <Field placeholder="Search name or phone" value={q} onChangeText={setQ} />
            <Chips options={[{ value: 'all', label: 'All' }, { value: 'owing', label: 'Owing' }]} value={filter} onChange={setFilter} />
          </View>
        }
        render={(c) => (
          <ListItem
            title={c.name}
            subtitle={c.phone}
            icon="person-outline"
            right={c.balance > 0 ? fmt(c.balance, profile.currency) : undefined}
            rightSub={c.balance > 0 ? 'owes' : undefined}
            onPress={() => nav.navigate('CustomerDetail', { id: c.id })}
          />
        )}
      />
      <View style={s.footer}><Button title="Add customer" icon="person-add-outline" onPress={() => nav.navigate('CustomerForm', {})} /></View>
    </View>
  );
}

export function CustomerDetailScreen() {
  const nav = useNavigation<any>();
  const { id } = useRoute<any>().params;
  const { db, profile, user } = useApp();
  const { busy, run } = useAction();
  const [paying, setPaying] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const data = useQuery(async (d) => {
    const c = await getCustomer(d, id);
    const sales = await listSales(d, { customerId: id, limit: 50 });
    return { c, sales, loyalty: await loyaltyFor(d, id) };
  }, [id]);
  const c = data?.c;
  if (!c) return <Screen><Empty text="Loading…" /></Screen>;

  const oldestDue = data!.sales.filter((x) => x.balance > 0 && x.dueDate).map((x) => x.dueDate!).sort()[0];
  const reminder = reminderMessage(c.name, c.balance, profile, oldestDue);

  const statement = () =>
    run(async () => {
      const st = await exclusive(() => customerStatement(db, id));
      await sharePdf(statementHtml(c.name, st, { ...profile, logoUri: await dataUri(profile.logoUri) }, todayDate()), `Statement ${c.name}`);
    });

  return (
    <Screen>
      <Card>
        <T kind="title">{c.name}</T>
        {c.phone ? <T>{c.phone}</T> : null}
        {c.email ? <T kind="muted">{c.email}</T> : null}
        {c.address ? <T kind="muted">{c.address}</T> : null}
        {c.birthday ? <T kind="muted">Birthday: {prettyDate(`2000-${c.birthday}`).replace(' 2000', '')}</T> : null}
        {c.notes ? <T>{c.notes}</T> : null}
      </Card>
      <Row>
        <Button style={s.fill} kind="secondary" icon="call-outline" title="Call" disabled={!c.phone} onPress={() => call(c.phone)} />
        <Button style={s.fill} kind="secondary" icon="chatbubbles-outline" title="Message" onPress={() => setMessage('')} />
      </Row>
      <Card>
        <Line label="Owes you" value={fmt(c.balance, profile.currency)} bold color={c.balance > 0 ? colors.danger : undefined} />
        <Line label="Total bought" value={fmt(c.totalSpent, profile.currency)} />
        {c.creditLimit > 0 ? <Line label="Credit limit" value={fmt(c.creditLimit, profile.currency)} /> : null}
        {data!.loyalty.enabled ? <Line label="Loyalty points" value={String(data!.loyalty.points)} /> : null}
      </Card>
      {c.balance > 0 ? (
        <>
          <Button title="Receive payment" icon="cash-outline" onPress={() => setPaying(true)} />
          <Row>
            <Button style={s.fill} kind="secondary" icon="logo-whatsapp" title="Remind" onPress={() => sendWhatsApp(c.phone, reminder)} />
            <Button style={s.fill} kind="secondary" icon="chatbubble-outline" title="Remind by SMS" onPress={() => sendSms(c.phone, reminder)} />
          </Row>
        </>
      ) : null}
      <Button kind="secondary" icon="document-text-outline" title="Share statement (PDF)" busy={busy} onPress={statement} />

      <T kind="heading">Purchases</T>
      {data!.sales.length === 0 ? <Empty text="Nothing bought yet." /> : null}
      {data!.sales.map((x) => (
        <ListItem
          key={x.id}
          title={x.receiptNo}
          subtitle={prettyDateTime(x.createdAt)}
          right={fmt(x.total, profile.currency)}
          badge={x.status === 'voided' ? <Badge tone="danger" text="Cancelled" /> : x.balance > 0 ? <Badge tone="warn" text={`Owes ${fmt(x.balance, profile.currency)}`} /> : x.returnedTotal > 0 ? <Badge tone="muted" text="Returned" /> : undefined}
          onPress={() => nav.navigate('SaleDetail', { id: x.id })}
        />
      ))}
      <Button kind="secondary" icon="create-outline" title="Edit details" onPress={() => nav.navigate('CustomerForm', { id })} />
      <Button kind="danger" title="Delete customer" onPress={() => confirm('Delete customer?', `${c.name} will be removed from your list.`, 'Delete', () => run(async () => { await exclusive(() => deleteCustomer(db, id)); nav.goBack(); }), true)} />

      <Sheet visible={paying} title="Receive payment" onClose={() => setPaying(false)}>
        <PayOff owing={c.balance} busy={busy} onSave={(p) => run(async () => {
          await exclusive(() => receiveCustomerPayment(db, { ...p, customerId: id, createdBy: user?.id }));
          setPaying(false);
        })} />
      </Sheet>
      <Sheet visible={message !== null} title="Message" onClose={() => setMessage(null)}>
        <Button kind="secondary" title="Use birthday greeting" icon="gift-outline" onPress={() => setMessage(birthdayMessage(c.name, profile))} />
        <Field label="Message" value={message ?? ''} onChangeText={setMessage} multiline />
        <Button title="Send on WhatsApp" icon="logo-whatsapp" onPress={() => sendWhatsApp(c.phone, message || `Hello ${c.name.split(' ')[0]}, `)} />
        <Button kind="secondary" title="Send SMS" onPress={() => sendSms(c.phone, message ?? '')} />
      </Sheet>
    </Screen>
  );
}

export function CustomerFormScreen() {
  const { id, onCreated } = useRoute<any>().params ?? {};
  const { db } = useApp();
  const [initial, setInitial] = useState<Customer | null | undefined>(id ? undefined : null);
  useEffect(() => {
    if (id) exclusive(() => getCustomer(db, id)).then(setInitial);
  }, [db, id]);
  if (initial === undefined) return <Screen><Empty text="Loading…" /></Screen>;
  return <CustomerForm initial={initial} onCreated={onCreated} />;
}

function CustomerForm({ initial, onCreated }: { initial: Customer | null; onCreated?: (id: number) => void }) {
  const nav = useNavigation<any>();
  const { db, can } = useApp();
  const { busy, run } = useAction();
  const [f, setF] = useState({
    name: initial?.name ?? '',
    phone: initial?.phone ?? '',
    email: initial?.email ?? '',
    address: initial?.address ?? '',
    birthday: initial?.birthday ?? '',
    notes: initial?.notes ?? '',
    limit: moneyText(initial?.creditLimit ?? 0),
  });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const save = () =>
    run(async () => {
      const input = { ...f, creditLimit: money(f.limit, 'Credit limit') };
      if (initial) await exclusive(() => updateCustomer(db, initial.id, input));
      else {
        const id = await exclusive(() => createCustomer(db, input));
        onCreated?.(id);
      }
      nav.goBack();
    });
  return (
    <Screen footer={<Button title="Save customer" busy={busy} onPress={save} />}>
      <Field label="Name" value={f.name} onChangeText={set('name')} />
      <Field label="Phone" value={f.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
      <Field label="Birthday (month-day)" value={f.birthday} onChangeText={set('birthday')} placeholder="03-27" keyboardType="numbers-and-punctuation" />
      <Field label="Notes (preferences, sizes, colours)" value={f.notes} onChangeText={set('notes')} multiline />
      <Field label="Email (optional)" value={f.email} onChangeText={set('email')} keyboardType="email-address" autoCapitalize="none" />
      <Field label="Address (optional)" value={f.address} onChangeText={set('address')} />
      {can('view_profit') ? <MoneyField label="Credit limit (0 = no limit)" value={f.limit} onChangeText={set('limit')} /> : null}
    </Screen>
  );
}
