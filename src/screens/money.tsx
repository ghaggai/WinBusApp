import React, { useState } from 'react';
import { sharePdf } from '../app/output';
import { dataUri } from '../app/media';
import { reportHtml } from '../domain/documents';
import { View } from 'react-native';
import { useAction, useApp, useQuery } from '../app/store';
import { Button, Card, Chips, DateField, Empty, Field, fmt, Line, List, ListItem, money, MoneyField, moneyText, Picker, s, Screen, Sheet, T, Toggle } from '../app/ui';
import { colors } from '../app/theme';
import { exclusive } from '../app/lock';
import { addExpenseCategory, createExpense, Expense, expenseBreakdown, listExpenseCategories, listExpenses, voidExpense } from '../domain/expenses';
import { PAYMENT_METHODS, PaymentMethod, paymentLabel } from '../domain/sales';
import { cashSummary, closeCashSession, getCashSession, listCashSessions, MethodTotals, suggestedOpeningFloat } from '../domain/cash';
import { rangeFor, RangeKey } from '../domain/reports';
import { prettyDate, todayDate } from '../utils/time';
import { formatAmount } from '../utils/money';
import { VoidForm } from './sell';

export const RANGES: { value: RangeKey; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'year', label: 'This year' },
];

export function ExpensesScreen() {
  const { db, profile, can } = useApp();
  const { busy, run } = useAction();
  const [range, setRange] = useState<RangeKey>('month');
  const [adding, setAdding] = useState(false);
  const [voiding, setVoiding] = useState<Expense | null>(null);
  const data = useQuery(async (d) => {
    const r = rangeFor(range);
    return { list: await listExpenses(d, r), totals: await expenseBreakdown(d, r.from, r.to) };
  }, [range]);
  return (
    <View style={s.fill}>
      <List
        data={data?.list}
        keyOf={(e) => e.id}
        empty="No expenses in this period."
        header={
          <View style={{ gap: 8 }}>
            <Chips options={RANGES} value={range} onChange={setRange} />
            <Card>
              <Line label="Total spent" value={fmt(data?.totals.total ?? 0, profile.currency)} bold />
              {data?.totals.byCategory.map((c) => <Line key={c.name} label={c.name} value={fmt(c.total, profile.currency)} />)}
            </Card>
          </View>
        }
        render={(e) => (
          <ListItem
            title={e.categoryName ?? 'Expense'}
            subtitle={[prettyDate(e.date), paymentLabel(e.method), e.description].filter(Boolean).join(' · ')}
            right={fmt(e.amount, profile.currency)}
            onPress={can('view_profit') ? () => setVoiding(e) : undefined}
          />
        )}
      />
      <View style={s.footer}><Button title="Add expense" icon="add" onPress={() => setAdding(true)} /></View>
      <Sheet visible={adding} title="Add expense" onClose={() => setAdding(false)}>
        <ExpenseForm onDone={() => setAdding(false)} />
      </Sheet>
      <Sheet visible={!!voiding} title="Remove expense" onClose={() => setVoiding(null)}>
        <T>Entered by mistake? Give a reason to remove it.</T>
        <VoidForm busy={busy} onSave={(reason) => run(async () => { await exclusive(() => voidExpense(db, voiding!.id, reason)); setVoiding(null); })} />
      </Sheet>
    </View>
  );
}

function ExpenseForm({ onDone }: { onDone: () => void }) {
  const { db, user } = useApp();
  const { busy, run } = useAction();
  const categories = useQuery((d) => listExpenseCategories(d), []);
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [newCategory, setNewCategory] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [date, setDate] = useState(todayDate());
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  return (
    <>
      <MoneyField label="Amount" value={amount} onChangeText={setAmount} />
      <Picker label="Category" value={categoryId} onChange={setCategoryId} options={(categories ?? []).map((c) => ({ value: c.id, label: c.name, sub: c.affectsProfit ? undefined : 'Not counted against profit' }))} addLabel="New category" onAdd={() => setNewCategory('')} />
      {newCategory !== null ? (
        <Card>
          <Field label="New category name" value={newCategory} onChangeText={setNewCategory} />
          <Button kind="secondary" title="Add category" onPress={() => run(async () => { setCategoryId(await exclusive(() => addExpenseCategory(db, newCategory))); setNewCategory(null); })} />
        </Card>
      ) : null}
      <Chips options={PAYMENT_METHODS.map((m) => ({ value: m.id, label: m.label }))} value={method} onChange={setMethod} />
      <DateField label="Date" value={date} onChange={setDate} />
      <Field label="Description (optional)" value={description} onChangeText={setDescription} />
      {method !== 'cash' ? <Field label="Reference / M-Pesa code" value={reference} onChangeText={setReference} autoCapitalize="characters" /> : null}
      <Button title="Save expense" busy={busy} onPress={() => run(async () => {
        if (!categoryId) throw new Error('Choose a category');
        await exclusive(() => createExpense(db, { categoryId, amount: money(amount), method, date, description, reference, createdBy: user?.id }));
        onDone();
      })} />
    </>
  );
}

const nonZero = (t: MethodTotals) => PAYMENT_METHODS.filter((m) => t[m.id] !== 0).map((m) => `${m.label} ${formatAmount(t[m.id])}`).join(', ');

export function CashUpScreen() {
  const { db, profile, user, can } = useApp();
  const { busy, run } = useAction();
  const date = todayDate();
  const [float, setFloat] = useState<string | null>(null);
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');
  const data = useQuery(async (d) => ({
    summary: await cashSummary(d, date),
    suggested: await suggestedOpeningFloat(d, date),
    today: await getCashSession(d, date),
    history: await listCashSessions(d, 30),
  }), [date]);
  if (!data) return <Screen><Empty text="Loading…" /></Screen>;
  const { summary } = data;
  const floatText = float ?? moneyText(data.today?.openingFloat ?? data.suggested);
  const safe = (t: string) => { try { return money(t); } catch { return 0; } };
  const expected = safe(floatText) + summary.net.cash;
  const diff = safe(counted) - expected;
  const c = profile.currency;
  const rows: [string, MethodTotals, number][] = [
    ['Sales', summary.salesReceived, 1],
    ['Debts collected', summary.debtCollected, 1],
    ['Order deposits', summary.deposits, 1],
    ['Refunds', summary.refundsPaid, -1],
    ['Expenses', summary.expensesPaid, -1],
    ['Suppliers', summary.suppliersPaid, -1],
  ];
  return (
    <Screen>
      <T kind="title">{prettyDate(date)}</T>
      {data.today ? <T kind="muted">Already counted today. Saving again replaces it.</T> : null}
      <MoneyField label="Cash in the till at opening" value={floatText} onChangeText={setFloat} />
      <Card>
        <T kind="heading">Cash today</T>
        {rows.map(([label, t, sign]) => <Line key={label} label={label} value={`${sign < 0 && t.cash ? '-' : ''}${fmt(t.cash, c)}`} />)}
        <Line label="Till should hold" value={fmt(expected, c)} bold />
      </Card>
      <Card>
        <T kind="heading">Other money today</T>
        {PAYMENT_METHODS.filter((m) => m.id !== 'cash').map((m) => <Line key={m.id} label={`${m.label} (net)`} value={fmt(summary.net[m.id], c)} />)}
        {rows.map(([label, t]) => {
          const other = nonZero({ ...t, cash: 0 });
          return other ? <T key={label} kind="muted">{label}: {other}</T> : null;
        })}
      </Card>
      {can('close_cash') ? (
        <>
          <MoneyField label="Cash you counted" value={counted} onChangeText={setCounted} />
          {counted.trim() ? <T kind="title" color={diff < 0 ? colors.danger : colors.primary}>{diff === 0 ? 'Till balances' : diff < 0 ? `Short by ${fmt(-diff, c)}` : `Over by ${fmt(diff, c)}`}</T> : null}
          <Field label="Note (optional)" value={notes} onChangeText={setNotes} />
          <Button title="Save cash-up" busy={busy} onPress={() => run(async () => {
            if (!counted.trim()) throw new Error('Count the cash and enter the amount');
            await exclusive(() => closeCashSession(db, { date, openingFloat: money(floatText, 'Opening cash'), countedCash: money(counted, 'Counted cash'), notes, closedBy: user?.id }));
            setCounted('');
          })} />
        </>
      ) : null}
      <Button kind="secondary" title="Share today's cash-up (PDF)" icon="document-outline" busy={busy} onPress={() => run(async () => {
        const saved = data.today;
        await sharePdf(
          reportHtml({ ...profile, logoUri: await dataUri(profile.logoUri) }, 'DAILY CASH-UP', [['Date', prettyDate(date)]], [
            {
              heading: 'Cash',
              rows: [
                ['Opening cash', fmt(safe(floatText), c)],
                ...rows.map(([label, t, sign]) => [label, fmt(sign * t.cash, c)]),
                ['Till should hold', fmt(expected, c)],
                ...(saved ? [['Counted', fmt(saved.countedCash, c)], ['Difference', fmt(saved.difference, c)]] : [['Counted', 'Not yet saved']]),
              ],
            },
            { heading: 'Other money (net)', rows: PAYMENT_METHODS.filter((x) => x.id !== 'cash').map((x) => [x.label, fmt(summary.net[x.id], c)]) },
          ]),
          `Cash-up ${date}`,
        );
      })} />
      <T kind="heading">Past cash-ups</T>
      {data.history.map((h) => (
        <ListItem key={h.id} title={prettyDate(h.date)} subtitle={`Counted ${fmt(h.countedCash, c)} · expected ${fmt(h.expectedCash, c)}`} right={h.difference === 0 ? 'OK' : fmt(h.difference, c)} />
      ))}
    </Screen>
  );
}
