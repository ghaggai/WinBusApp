import React, { useEffect, useState } from 'react';
import { useNavigation } from '@react-navigation/native';
import { useApp, useQuery } from '../app/store';
import { Button, Card, fmt, Line, ListItem, Row, s, Screen, T, IconName } from '../app/ui';
import { colors } from '../app/theme';
import { sendWhatsApp } from '../app/output';
import { cloudConfigured, cloudSession, lastBackupAt } from '../app/cloud';
import { dashboard, overdueSales } from '../domain/reports';
import { upcomingBirthdays } from '../domain/contacts';
import { listOrders } from '../domain/orders';
import { listSales } from '../domain/sales';
import { getCashSession } from '../domain/cash';
import { birthdayMessage, reminderMessage } from '../domain/documents';
import { Permission } from '../domain/users';
import { prettyDate, todayDate } from '../utils/time';

export function HomeScreen() {
  const nav = useNavigation<any>();
  const { profile, can, user, shop, shops, version } = useApp();
  const today = todayDate();
  const data = useQuery(async (d) => ({
    dash: await dashboard(d, today),
    overdue: await overdueSales(d, today),
    birthdays: await upcomingBirthdays(d, 7, today),
    orders: await listOrders(d, { openOnly: true }),
    mySales: await listSales(d, { from: today, to: today, status: 'completed' }),
    cash: await getCashSession(d, today),
  }), [today]);
  const [backupNote, setBackupNote] = useState<string | null>(null);
  useEffect(() => {
    (async () => {
      if (!cloudConfigured() || !(await cloudSession())) return setBackupNote('Your records are only on this phone. Set up a backup.');
      const at = await lastBackupAt(shop.id);
      setBackupNote(at ? null : 'No cloud backup yet. Tap to back up.');
    })();
  }, [shop.id, version]);
  const c = profile.currency;
  const dash = data?.dash;

  return (
    <Screen>
      <T kind="muted">{prettyDate(today)}{user ? ` · ${user.name}` : ''}{shops.length > 1 ? ` · ${shop.name}` : ''}</T>
      <Button title="New sale" icon="cart-outline" onPress={() => nav.navigate('Sell')} />
      {dash && can('view_profit') ? (
        <>
          <Card onPress={() => nav.navigate('Reports')}>
            <T kind="muted">Sales today</T>
            <T kind="big">{fmt(dash.today.netSales, c)}</T>
            <T kind="muted">{dash.today.salesCount} sales · yesterday {fmt(dash.yesterdayNetSales, c)}</T>
            <Line label="Profit on today's sales" value={fmt(dash.today.grossProfit, c)} />
            <Line label="This month's sales" value={fmt(dash.month.netSales, c)} />
            <Line label="This month's net profit" value={fmt(dash.monthNetProfit, c)} />
          </Card>
          <Card>
            <Line label="Customers owe you" value={fmt(dash.owedByCustomers, c)} />
            <Line label="You owe suppliers" value={fmt(dash.owedToSuppliers, c)} />
            <Line label="Stock value (cost)" value={fmt(dash.stock.costValue, c)} />
          </Card>
        </>
      ) : (
        <Card>
          <T kind="muted">Your sales today</T>
          <T kind="big">{data ? data.mySales.filter((x) => x.createdBy === user?.id).length : 0}</T>
        </Card>
      )}
      {dash && dash.lowStockCount + dash.outOfStockCount > 0 ? (
        <ListItem icon="alert-circle-outline" title="Stock running low" subtitle={`${dash.lowStockCount} low · ${dash.outOfStockCount} out of stock`} onPress={() => nav.navigate('Products', { filter: 'low' })} />
      ) : null}
      {data?.orders.slice(0, 3).map((o) => (
        <ListItem key={`o${o.id}`} icon="gift-outline" title={o.description} subtitle={`Order for ${o.customerName}${o.dueDate ? ` · due ${prettyDate(o.dueDate)}` : ''}`} onPress={() => nav.navigate('OrderDetail', { id: o.id })} />
      ))}
      {data?.overdue.slice(0, 5).map((x) => (
        <Card key={`d${x.saleId}`}>
          <T kind="heading">{x.customerName} owes {fmt(x.owing, c)}</T>
          <T kind="muted" color={colors.danger}>{x.daysLate} days late · {x.receiptNo}</T>
          <Row>
            <Button style={s.fill} kind="secondary" title="Open" onPress={() => nav.navigate('SaleDetail', { id: x.saleId })} />
            <Button style={s.fill} kind="secondary" icon="logo-whatsapp" title="Remind" onPress={() => sendWhatsApp(x.phone, reminderMessage(x.customerName, x.owing, profile, x.dueDate))} />
          </Row>
        </Card>
      ))}
      {data?.birthdays.map((b) => (
        <ListItem key={`b${b.id}`} icon="balloon-outline" title={`${b.name}'s birthday`} subtitle={b.inDays === 0 ? 'Today · tap to send wishes' : `In ${b.inDays} days`} onPress={() => sendWhatsApp(b.phone, birthdayMessage(b.name, profile))} />
      ))}
      {data && !data.cash && data.mySales.length > 0 && can('close_cash') ? (
        <ListItem icon="calculator-outline" title="Cash-up not done today" onPress={() => nav.navigate('CashUp')} />
      ) : null}
      {backupNote && can('backup') ? <ListItem icon="cloud-upload-outline" title={backupNote} onPress={() => nav.navigate('Backup')} /> : null}
    </Screen>
  );
}

export function MoreScreen() {
  const nav = useNavigation<any>();
  const { can, user, setLocked } = useApp();
  const items: [string, string, IconName, Permission?][] = [
    ['SalesHistory', 'Sales and receipts', 'receipt-outline'],
    ['Orders', 'Orders and deposits', 'gift-outline'],
    ['Mpesa', 'M-Pesa capture', 'phone-portrait-outline', 'sell'],
    ['Expenses', 'Expenses', 'wallet-outline', 'record_expenses'],
    ['CashUp', 'Daily cash-up', 'calculator-outline', 'close_cash'],
    ['Suppliers', 'Suppliers and purchases', 'cube-outline', 'manage_purchases'],
    ['Reports', 'Reports', 'bar-chart-outline', 'view_profit'],
    ['Catalogue', 'Share catalogue', 'share-social-outline'],
    ['Categories', 'Product categories', 'pricetags-outline', 'manage_products'],
    ['Discounts', 'Discount codes', 'ticket-outline', 'edit_settings'],
    ['Business', 'Business name, logo and contacts', 'storefront-outline', 'edit_settings'],
    ['Preferences', 'Receipts, stock and loyalty', 'options-outline', 'edit_settings'],
    ['Users', 'Staff and PIN', 'people-outline', 'manage_users'],
    ['Security', 'Lock and fingerprint', 'lock-closed-outline'],
    ['Backup', 'Backup and restore', 'cloud-upload-outline', 'backup'],
    ['Shops', 'Shops', 'business-outline', 'manage_users'],
  ];
  return (
    <Screen>
      {items.filter(([, , , p]) => !p || can(p)).map(([route, title, icon]) => (
        <ListItem key={route} title={title} icon={icon} onPress={() => nav.navigate(route)} />
      ))}
      {user ? <Button kind="secondary" title="Lock / switch user" icon="lock-closed-outline" onPress={() => setLocked(true)} /> : null}
    </Screen>
  );
}
