import React, { useState } from 'react';
import { useNavigation } from '@react-navigation/native';
import { useAction, useApp, useQuery } from '../app/store';
import { Bars, Button, Card, Chips, Empty, fmt, Line, ListItem, Screen, T } from '../app/ui';
import { dataUri } from '../app/media';
import { exclusive } from '../app/lock';
import { sendWhatsApp, sharePdf, shareTextFile } from '../app/output';
import { dailySales, productPerformance, profitAndLoss, ProfitAndLoss, rangeFor, RangeKey, receivables, salesByCategory, salesByPaymentMethod, salesSummary, slowMovers, topCustomers } from '../domain/reports';
import { stockValuation } from '../domain/stock';
import { paymentLabel } from '../domain/sales';
import { expensesCsv, expensesRows, salesCsv, salesRows, vatSummary } from '../domain/exports';
import { awaitingEtims } from '../domain/etims';
import { reminderMessage, reportHtml } from '../domain/documents';
import { BusinessProfile } from '../domain/settings';
import { prettyDate, prettyDateTime } from '../utils/time';
import { RANGES } from './money';

function pnlHtml(p: ProfitAndLoss, biz: BusinessProfile): string {
  const m = (n: number) => fmt(n, biz.currency);
  return reportHtml(biz, 'PROFIT AND LOSS', [['From', prettyDate(p.range.from)], ['To', prettyDate(p.range.to)]], [
    {
      rows: [
        ['Sales', m(p.netSales)],
        ['Cost of goods sold', m(-p.costOfGoods)],
        ['Gross profit', m(p.grossProfit)],
        ...(p.otherIncome ? [['Deposits kept', m(p.otherIncome)]] : []),
        ...p.expenses.map((e) => [e.name, m(-e.total)]),
        ['Total expenses', m(-p.totalExpenses)],
        ['Net profit', m(p.netProfit)],
      ],
    },
  ]);
}

export function ReportsScreen() {
  const nav = useNavigation<any>();
  const { db, profile } = useApp();
  const { busy, run } = useAction();
  const [range, setRange] = useState<RangeKey>('month');
  const [tab, setTab] = useState('sales');
  const c = profile.currency;
  const data = useQuery(async (d) => {
    const r = rangeFor(range);
    return {
      r,
      summary: await salesSummary(d, r),
      daily: await dailySales(d, r),
      methods: await salesByPaymentMethod(d, r),
      categories: await salesByCategory(d, r),
      best: await productPerformance(d, r, { order: 'best', limit: 10 }),
      worst: await productPerformance(d, r, { order: 'worst', limit: 10 }),
      slow: await slowMovers(d, r),
      customers: await topCustomers(d, r, 5),
      pnl: await profitAndLoss(d, r),
      stock: await stockValuation(d),
      owed: await receivables(d),
      vat: await vatSummary(d, r),
      etims: await awaitingEtims(d, r),
    };
  }, [range]);

  // Long periods are grouped by month so the chart stays readable.
  const bars = () => {
    if (!data) return [];
    if (data.daily.length <= 31) return data.daily.filter((p) => p.sales !== 0).map((p) => ({ label: prettyDate(p.date).slice(0, -5), value: p.sales }));
    const months = new Map<string, number>();
    for (const p of data.daily) months.set(p.date.slice(0, 7), (months.get(p.date.slice(0, 7)) ?? 0) + p.sales);
    return [...months].map(([m, value]) => ({ label: prettyDate(`${m}-01`).slice(2), value }));
  };

  return (
    <Screen>
      <Chips options={[{ value: 'sales', label: 'Sales' }, { value: 'items', label: 'Items' }, { value: 'profit', label: 'Profit & loss' }, { value: 'stock', label: 'Stock value' }, { value: 'owed', label: 'Who owes' }, { value: 'tax', label: 'Tax & export' }]} value={tab} onChange={setTab} />
      {tab !== 'stock' && tab !== 'owed' ? <Chips options={RANGES} value={range} onChange={setRange} /> : null}
      {!data ? <Empty text="Loading…" /> : null}

      {data && tab === 'sales' ? (
        <>
          <Card>
            <T kind="muted">Sales</T>
            <T kind="big">{fmt(data.summary.netSales, c)}</T>
            <Line label="Number of sales" value={String(data.summary.salesCount)} />
            <Line label="Items sold" value={String(data.summary.unitsSold)} />
            <Line label="Average sale" value={fmt(data.summary.averageSale, c)} />
            <Line label="Discounts given" value={fmt(data.summary.discounts, c)} />
            <Line label="Returns" value={fmt(data.summary.returns, c)} />
          </Card>
          <Card><T kind="heading">{data.daily.length <= 31 ? 'By day' : 'By month'}</T>{bars().length ? <Bars data={bars()} format={(v) => fmt(v, c)} /> : <Empty text="No sales in this period." />}</Card>
          {data.methods.length ? <Card><T kind="heading">How customers paid</T><Bars data={data.methods.map((m) => ({ label: paymentLabel(m.method), value: m.total }))} format={(v) => fmt(v, c)} /></Card> : null}
          {data.categories.length ? <Card><T kind="heading">By category</T><Bars data={data.categories.map((m) => ({ label: m.category, value: m.revenue }))} format={(v) => fmt(v, c)} /></Card> : null}
          {data.customers.length ? <Card><T kind="heading">Top customers</T>{data.customers.map((x) => <Line key={x.customerId} label={`${x.name} (${x.visits})`} value={fmt(x.spent, c)} />)}</Card> : null}
        </>
      ) : null}

      {data && tab === 'items' ? (
        <>
          <Card><T kind="heading">Best sellers</T>{data.best.length ? <Bars data={data.best.map((x) => ({ label: x.name, value: x.unitsSold }))} format={(v) => `${v} sold`} /> : <Empty text="No sales in this period." />}</Card>
          {data.worst.length ? <Card><T kind="heading">Selling least</T>{data.worst.map((x) => <Line key={x.variantId} label={x.name} value={`${x.unitsSold} sold`} />)}</Card> : null}
          <Card><T kind="heading">Not sold at all</T>{data.slow.length ? data.slow.map((x) => <Line key={x.variantId} label={`${x.name} (${x.stockQty} in stock)`} value={fmt(x.costValue, c)} />) : <Empty text="Everything in stock has sold." />}</Card>
        </>
      ) : null}

      {data && tab === 'profit' ? (
        <>
          <Card>
            <Line label="Sales" value={fmt(data.pnl.netSales, c)} />
            <Line label="Cost of goods sold" value={`-${fmt(data.pnl.costOfGoods, c)}`} />
            <Line label="Gross profit" value={fmt(data.pnl.grossProfit, c)} bold />
            {data.pnl.otherIncome ? <Line label="Deposits kept" value={fmt(data.pnl.otherIncome, c)} /> : null}
            {data.pnl.expenses.map((e) => <Line key={e.name} label={e.name} value={`-${fmt(e.total, c)}`} />)}
            <Line label="Net profit" value={fmt(data.pnl.netProfit, c)} bold />
            {data.pnl.drawings ? <T kind="muted">You also took {fmt(data.pnl.drawings, c)} for yourself (not counted as a business cost).</T> : null}
          </Card>
          <Button kind="secondary" title="Share as PDF" icon="share-outline" busy={busy} onPress={() => run(async () => sharePdf(pnlHtml(data.pnl, { ...profile, logoUri: await dataUri(profile.logoUri) }), 'Profit and loss'))} />
        </>
      ) : null}

      {data && tab === 'stock' ? (
        <Card>
          <Line label="Items in stock" value={String(data.stock.units)} />
          <Line label="Value at cost" value={fmt(data.stock.costValue, c)} bold />
          <Line label="Value at selling price" value={fmt(data.stock.retailValue, c)} />
          <Line label="Profit if all sold" value={fmt(data.stock.potentialProfit, c)} />
        </Card>
      ) : null}

      {data && tab === 'owed' ? (
        <>
          <Card>
            <Line label="Customers owe you" value={fmt(data.owed.total, c)} bold />
            <Line label="Up to 30 days old" value={fmt(data.owed.ageing.current, c)} />
            <Line label="31 to 60 days" value={fmt(data.owed.ageing.d31_60, c)} />
            <Line label="61 to 90 days" value={fmt(data.owed.ageing.d61_90, c)} />
            <Line label="Over 90 days" value={fmt(data.owed.ageing.over90, c)} />
          </Card>
          {data.owed.rows.map((x) => (
            <Card key={x.customerId}>
              <ListItem title={x.name} subtitle={`Oldest is ${x.daysOverdue} days old`} right={fmt(x.balance, c)} onPress={() => nav.navigate('CustomerDetail', { id: x.customerId })} />
              <Button kind="secondary" icon="logo-whatsapp" title="Send reminder" onPress={() => sendWhatsApp(x.phone, reminderMessage(x.name, x.balance, profile))} />
            </Card>
          ))}
        </>
      ) : null}

      {data && tab === 'tax' ? (
        <>
          <Card>
            <Line label="Sales (after returns)" value={fmt(data.vat.sales, c)} />
            <Line label="VAT included in sales" value={fmt(data.vat.vat, c)} bold />
            <T kind="muted">VAT is only calculated on sales made while VAT is switched on in Settings. These files are for your accountant; they are not an eTIMS submission to KRA.</T>
          </Card>
          {profile.taxPin ? (
            <Card>
              <Line label="Sales without an eTIMS number" value={String(data.etims.length)} bold />
              {data.etims.slice(0, 50).map((x) => (
                <ListItem key={x.id} title={x.receiptNo} subtitle={prettyDateTime(x.createdAt)} right={fmt(x.total, c)} onPress={() => nav.navigate('SaleDetail', { id: x.id })} />
              ))}
            </Card>
          ) : <T kind="muted">Add your KRA PIN under Business profile to track eTIMS invoices.</T>}
          <Button kind="secondary" title="Export sales (CSV)" icon="download-outline" onPress={() => run(async () => shareTextFile(`sales-${data.r.from}-to-${data.r.to}.csv`, await exclusive(() => salesCsv(db, data.r)), 'text/csv'))} />
          <Button kind="secondary" title="Export expenses (CSV)" icon="download-outline" onPress={() => run(async () => shareTextFile(`expenses-${data.r.from}-to-${data.r.to}.csv`, await exclusive(() => expensesCsv(db, data.r)), 'text/csv'))} />
          {(['Sales', 'Expenses'] as const).map((name) => (
            <Button key={name} kind="secondary" title={`${name} report (PDF)`} icon="document-outline" onPress={() => run(async () => {
              const rows = await exclusive(() => (name === 'Sales' ? salesRows : expensesRows)(db, data.r));
              await sharePdf(
                reportHtml({ ...profile, logoUri: await dataUri(profile.logoUri) }, `${name.toUpperCase()} REPORT`, [['From', prettyDate(data.r.from)], ['To', prettyDate(data.r.to)]], [{ rows, headed: true }]),
                `${name} ${data.r.from} to ${data.r.to}`,
              );
            })} />
          ))}
        </>
      ) : null}
    </Screen>
  );
}
