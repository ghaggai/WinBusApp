import React, { useEffect, useState } from 'react';
import { Image, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import * as LocalAuthentication from 'expo-local-authentication';
import { useAction, useApp, useQuery } from '../app/store';
import { alert, Badge, Button, Card, Chips, confirm, DateField, Field, fmt, ListItem, money, MoneyField, moneyText, Picker, Row, s, Screen, Sheet, T, Toggle } from '../app/ui';
import { dataUri, photoUri, pickPhoto } from '../app/media';
import { exclusive } from '../app/lock';
import { kvGet, kvSet } from '../app/kv';
import { sharePdf, shareText } from '../app/output';
import { exportBackup, pickBackup, restorePhotos } from '../app/backupFile';
import { CloudBackup, cloudConfigured, cloudSession, lastBackupAt, listCloudBackups, restoreCloudBackup, signIn, signOut, uploadBackup } from '../app/cloud';
import { restoreBackup, summarizeBackup } from '../domain/backup';
import { getBoolSetting, getNumberSetting, getSetting, saveBusinessProfile, setBoolSetting, setSetting } from '../domain/settings';
import { createDiscountCode, getLoyaltySettings, listDiscountCodes, saveLoyaltySettings, setDiscountCodeActive } from '../domain/promos';
import { changePin, createUser, deactivateUser, listUsers, Role, ROLE_LABELS, setPin, updateUser, User } from '../domain/users';
import { listProducts, getProduct } from '../domain/catalog';
import { esc } from '../domain/documents';
import { formatLocalDateTime, prettyDateTime } from '../utils/time';

const localTime = (iso: string) => prettyDateTime(formatLocalDateTime(new Date(iso)));

export function BusinessScreen() {
  const nav = useNavigation<any>();
  const { db, profile } = useApp();
  const { busy, run } = useAction();
  const [f, setF] = useState(profile);
  const set = (k: keyof typeof f) => (v: any) => setF((x) => ({ ...x, [k]: v }));
  const logo = photoUri(f.logoUri);
  return (
    <Screen footer={<Button title="Save" busy={busy} onPress={() => run(async () => {
      if (!Number.isFinite(Number(f.vatRate))) throw new Error('VAT rate must be a number');
      await exclusive(() => saveBusinessProfile(db, { ...f, vatRate: Number(f.vatRate) }));
      nav.goBack();
    })} />}>
      {logo ? <Image source={{ uri: logo }} style={{ width: 120, height: 120, alignSelf: 'center', borderRadius: 12 }} resizeMode="contain" /> : null}
      <Button kind="secondary" title="Choose logo" icon="image-outline" onPress={() => run(async () => { const p = await pickPhoto('library'); if (p) set('logoUri')(p); })} />
      <Field label="Business name" value={f.name} onChangeText={set('name')} />
      <Field label="Tagline" value={f.tagline} onChangeText={set('tagline')} />
      <Field label="Phone" value={f.phone} onChangeText={set('phone')} keyboardType="phone-pad" />
      <Field label="Email" value={f.email} onChangeText={set('email')} autoCapitalize="none" />
      <Field label="Address" value={f.address} onChangeText={set('address')} multiline />
      <Field label="Online shop or social page" value={f.storeLink} onChangeText={set('storeLink')} autoCapitalize="none" />
      <Field label="How to pay you (e.g. M-Pesa Till 123456)" value={f.paymentInstructions} onChangeText={set('paymentInstructions')} />
      <Field label="Receipt footer" value={f.receiptFooter} onChangeText={set('receiptFooter')} />
      <Field label="Currency label" value={f.currency} onChangeText={set('currency')} />
      <Field label="KRA PIN" value={f.taxPin} onChangeText={set('taxPin')} autoCapitalize="characters" />
      <Toggle label="Show VAT on receipts" hint="Prices are treated as including VAT" value={f.vatEnabled} onChange={set('vatEnabled')} />
      {f.vatEnabled ? <Field label="VAT rate %" value={String(f.vatRate)} onChangeText={set('vatRate')} keyboardType="decimal-pad" /> : null}
    </Screen>
  );
}

export function PreferencesScreen() {
  const nav = useNavigation<any>();
  const { db } = useApp();
  const { busy, run } = useAction();
  const [f, setF] = useState<{ prefix: string; width: string; negative: boolean; cost: string; loyalty: boolean; spend: string; value: string } | null>(null);
  useEffect(() => {
    exclusive(async () => {
      const l = await getLoyaltySettings(db);
      return {
        prefix: (await getSetting(db, 'receipt_prefix')) ?? 'R',
        width: String(await getNumberSetting(db, 'receipt_width', 32)),
        negative: await getBoolSetting(db, 'allow_negative_stock', false),
        cost: (await getSetting(db, 'cost_method')) ?? 'average',
        loyalty: l.enabled,
        spend: moneyText(l.spendPerPoint),
        value: moneyText(l.pointValue),
      };
    }).then(setF);
  }, [db]);
  if (!f) return <Screen><T>Loading…</T></Screen>;
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  return (
    <Screen footer={<Button title="Save" busy={busy} onPress={() => run(async () => {
      await exclusive(() => db.transaction(async () => {
        await setSetting(db, 'receipt_prefix', f.prefix.trim() || 'R');
        await setSetting(db, 'receipt_width', f.width);
        await setBoolSetting(db, 'allow_negative_stock', f.negative);
        await setSetting(db, 'cost_method', f.cost);
        await saveLoyaltySettings(db, { enabled: f.loyalty, spendPerPoint: money(f.spend, 'Spend per point'), pointValue: money(f.value, 'Point value') });
      }));
      nav.goBack();
    })} />}>
      <Field label="Receipt number starts with" value={f.prefix} onChangeText={(prefix) => set({ prefix })} />
      <T kind="muted">Receipt printer paper</T>
      <Chips options={[{ value: '32', label: '58 mm' }, { value: '48', label: '80 mm' }]} value={f.width} onChange={(width) => set({ width })} />
      <Toggle label="Allow selling when stock shows zero" value={f.negative} onChange={(negative) => set({ negative })} />
      <T kind="muted">When new stock costs a different price</T>
      <Chips options={[{ value: 'average', label: 'Average the cost' }, { value: 'latest', label: 'Use latest cost' }]} value={f.cost} onChange={(cost) => set({ cost })} />
      <Toggle label="Loyalty points" value={f.loyalty} onChange={(loyalty) => set({ loyalty })} />
      {f.loyalty ? (
        <>
          <MoneyField label="Customer earns 1 point for every" value={f.spend} onChangeText={(spend) => set({ spend })} />
          <MoneyField label="Each point is worth" value={f.value} onChangeText={(value) => set({ value })} />
        </>
      ) : null}
    </Screen>
  );
}

export function DiscountsScreen() {
  const { db, profile } = useApp();
  const { run } = useAction();
  const codes = useQuery((d) => listDiscountCodes(d), []);
  const [code, setCode] = useState('');
  const [kind, setKind] = useState<'percent' | 'amount'>('percent');
  const [value, setValue] = useState('');
  const [expires, setExpires] = useState('');
  return (
    <Screen>
      <Field label="Code (e.g. XMAS10)" value={code} onChangeText={setCode} autoCapitalize="characters" />
      <Chips options={[{ value: 'percent', label: 'Percent off' }, { value: 'amount', label: 'Amount off' }]} value={kind} onChange={setKind} />
      <MoneyField label={kind === 'percent' ? 'Percent' : 'Amount'} value={value} onChangeText={setValue} />
      <DateField future label="Expires (optional)" value={expires} onChange={setExpires} />
      <Button title="Create code" onPress={() => run(async () => {
        await exclusive(() => createDiscountCode(db, { code, kind, value: kind === 'percent' ? Number(value) : money(value), expiresOn: expires }));
        setCode(''); setValue('');
      })} />
      {codes?.map((x) => (
        <Card key={x.id}>
          <Toggle label={x.code} hint={`${x.kind === 'percent' ? `${x.value}% off` : `${fmt(x.value, profile.currency)} off`}${x.expiresOn ? ` · until ${x.expiresOn}` : ''}`} value={x.active} onChange={(v) => run(() => exclusive(() => setDiscountCodeActive(db, x.id, v)))} />
        </Card>
      ))}
    </Screen>
  );
}

export function UsersScreen() {
  const { db, user, setUser } = useApp();
  const { busy, run } = useAction();
  const users = useQuery((d) => listUsers(d), []);
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('cashier');
  const [pin, setPinText] = useState('');
  const first = users?.length === 0;
  const open = (u: User | 'new') => {
    setEditing(u);
    setName(u === 'new' ? '' : u.name);
    setRole(u === 'new' ? (first ? 'owner' : 'cashier') : u.role);
    setPinText('');
  };
  return (
    <Screen footer={<Button title={first ? 'Set my owner PIN' : 'Add staff member'} icon="person-add-outline" onPress={() => open('new')} />}>
      <T kind="muted">A cashier can sell and manage customers, but cannot see cost prices, profit or reports. A manager can do most things except manage staff, backups and business settings.</T>
      {users?.map((u) => <ListItem key={u.id} title={u.name} subtitle={ROLE_LABELS[u.role]} icon="person-outline" badge={u.id === user?.id ? <Badge text="You" /> : undefined} onPress={() => open(u)} />)}
      <Sheet visible={!!editing} title={editing === 'new' ? 'New user' : 'Edit user'} onClose={() => setEditing(null)}>
        <Field label="Name" value={name} onChangeText={setName} />
        {!first ? <Chips options={(Object.keys(ROLE_LABELS) as Role[]).map((r) => ({ value: r, label: ROLE_LABELS[r] }))} value={role} onChange={setRole} /> : null}
        <Field label={editing === 'new' ? 'PIN (4 to 8 digits)' : 'New PIN (leave blank to keep)'} value={pin} onChangeText={setPinText} keyboardType="number-pad" secureTextEntry maxLength={8} />
        <Button title="Save" busy={busy} onPress={() => run(async () => {
          if (editing === 'new') {
            const id = await exclusive(() => createUser(db, { name, role, pin }));
            if (first) setUser({ id, name: name.trim(), role: 'owner', active: true });
          } else if (editing) {
            await exclusive(async () => {
              await updateUser(db, editing.id, { name, role });
              if (pin) await setPin(db, editing.id, pin);
            });
            if (editing.id === user?.id) setUser({ ...editing, name: name.trim(), role });
          }
          setEditing(null);
        })} />
        {editing && editing !== 'new' && editing.id !== user?.id ? (
          <Button kind="danger" title="Remove this user" onPress={() => run(async () => { await exclusive(() => deactivateUser(db, editing.id)); setEditing(null); })} />
        ) : null}
      </Sheet>
    </Screen>
  );
}

export function SecurityScreen() {
  const { db, user, setLocked } = useApp();
  const { busy, run } = useAction();
  const [available, setAvailable] = useState(false);
  const [bio, setBio] = useState(false);
  const [oldPin, setOld] = useState('');
  const [newPin, setNew] = useState('');
  useEffect(() => {
    (async () => {
      setAvailable((await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync()));
      setBio((await kvGet('bio_user')) === String(user?.id));
    })().catch(() => undefined);
  }, [user]);
  if (!user) return <Screen><T>Set an owner PIN first, under Staff and PIN.</T></Screen>;
  return (
    <Screen>
      {available ? (
        <Toggle label="Unlock with fingerprint" hint="Anyone whose fingerprint opens this phone can then open the app as you." value={bio} onChange={(v) => run(async () => {
          if (v) {
            const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Confirm your fingerprint' });
            if (!r.success) return;
          }
          await kvSet('bio_user', v ? String(user.id) : null);
          setBio(v);
        })} />
      ) : <T kind="muted">No fingerprint is set up on this phone.</T>}
      <Field label="Current PIN" value={oldPin} onChangeText={setOld} keyboardType="number-pad" secureTextEntry />
      <Field label="New PIN" value={newPin} onChangeText={setNew} keyboardType="number-pad" secureTextEntry />
      <Button title="Change PIN" busy={busy} onPress={() => run(async () => { await exclusive(() => changePin(db, user.id, oldPin, newPin)); setOld(''); setNew(''); alert('PIN changed'); })} />
      <Button kind="secondary" title="Lock now" icon="lock-closed-outline" onPress={() => setLocked(true)} />
    </Screen>
  );
}

/** Cloud sign-in, backup now and restore. Also used on first run. */
export function CloudPanel({ onRestored, restoreOnly }: { onRestored: () => void; restoreOnly?: boolean }) {
  const { db, shop } = useApp();
  const { busy, run } = useAction();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [signedIn, setSignedIn] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);
  const [list, setList] = useState<CloudBackup[] | null>(null);
  const refresh = async () => {
    setSignedIn((await cloudSession())?.email ?? null);
    setLast(await lastBackupAt(shop.id));
  };
  useEffect(() => { refresh(); }, [shop.id]);

  if (!cloudConfigured()) return <Card><T kind="heading">Cloud backup</T><T kind="muted">Not set up in this build yet. See "Cloud backup" in the README. Until then, use a backup file.</T></Card>;
  const restore = (b: CloudBackup) =>
    confirm('Restore this backup?', `Everything in this shop on this phone is replaced with the copy from ${localTime(b.createdAt)}.`, 'Restore', () => run(async () => {
      await restoreCloudBackup(db, b);
      onRestored();
    }), true);

  return (
    <Card>
      <T kind="heading">Cloud backup</T>
      {!signedIn ? (
        <>
          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry />
          <Button title="Sign in" busy={busy} onPress={() => run(async () => { await signIn(email, password, false); await refresh(); })} />
          {!restoreOnly ? <Button kind="secondary" title="Create account" busy={busy} onPress={() => run(async () => { await signIn(email, password, true); await refresh(); })} /> : null}
        </>
      ) : (
        <>
          <T>{signedIn}</T>
          <T kind="muted">{last ? `Last backed up ${prettyDateTime(last)}` : 'Not backed up from this phone yet'}</T>
          {!restoreOnly ? (
            <Button title="Back up now" busy={busy} onPress={() => run(async () => { await uploadBackup(db, shop.id, shop.name, true); await refresh(); alert('Backed up'); })} />
          ) : null}
          <Button kind="secondary" title="Restore from cloud" busy={busy} onPress={() => run(async () => {
            const l = await listCloudBackups();
            if (!l.length) throw new Error('There are no cloud backups for this account yet');
            setList(l);
          })} />
          <Button kind="secondary" title="Sign out" onPress={() => run(async () => { await signOut(); await refresh(); setList(null); })} />
        </>
      )}
      <Sheet visible={!!list} title="Choose a backup" onClose={() => setList(null)}>
        {list?.map((b) => <ListItem key={b.id} title={localTime(b.createdAt)} subtitle={b.shopName} onPress={() => restore(b)} />)}
      </Sheet>
    </Card>
  );
}

export function FileRestoreButton({ onRestored }: { onRestored: () => void }) {
  const { db } = useApp();
  const { busy, run } = useAction();
  return (
    <Button kind="secondary" title="Restore from a backup file" icon="folder-open-outline" busy={busy} onPress={() => run(async () => {
      const b = await pickBackup();
      if (!b) return;
      const sum = summarizeBackup(b);
      confirm('Restore this backup?', `Made ${prettyDateTime(sum.createdAt)}: ${sum.products} products, ${sum.customers} customers, ${sum.sales} sales. It replaces everything in this shop on this phone.`, 'Restore', () => run(async () => {
        await exclusive(() => restoreBackup(db, b));
        await restorePhotos(b.photos);
        onRestored();
      }), true);
    })} />
  );
}

export function BackupScreen() {
  const { db, reload } = useApp();
  const { busy, run } = useAction();
  const restored = () => { reload().then(() => alert('Restored', 'Your records are back.')); };
  return (
    <Screen>
      <Card>
        <T kind="heading">Backup file</T>
        <T kind="muted">Save a copy and send it to your email, Google Drive or WhatsApp. It holds all records, including customer details, so keep it private.</T>
        <Button title="Save backup file" icon="download-outline" busy={busy} onPress={() => run(() => exportBackup(db))} />
        <FileRestoreButton onRestored={restored} />
      </Card>
      <CloudPanel onRestored={restored} />
    </Screen>
  );
}

export function ShopsScreen() {
  const { shop, shops, addShop, switchShop } = useApp();
  const { run } = useAction();
  const [name, setName] = useState('');
  return (
    <Screen>
      <T kind="muted">Each shop keeps its own products, sales, staff, settings and backups.</T>
      {shops.map((x) => <ListItem key={x.id} title={x.name} icon="storefront-outline" badge={x.id === shop.id ? <Badge text="Open now" /> : undefined} onPress={x.id === shop.id ? undefined : () => confirm('Switch shop?', `Open ${x.name}?`, 'Switch', () => run(() => switchShop(x.id)))} />)}
      <Field label="New shop name" value={name} onChangeText={setName} />
      <Button title="Add shop" onPress={() => run(async () => { await addShop(name); setName(''); })} />
    </Screen>
  );
}

export function CatalogueScreen() {
  const { db, profile } = useApp();
  const { busy, run } = useAction();
  const [inStockOnly, setInStockOnly] = useState(true);

  const gather = () =>
    exclusive(async () => {
      const list = await listProducts(db);
      return list.filter((p) => !inStockOnly || p.totalStock > 0);
    });
  const price = (a: number, b: number) => (a === b ? fmt(a, profile.currency) : `${fmt(a, profile.currency)} - ${fmt(b, profile.currency)}`);
  const contact = [profile.phone, profile.storeLink, profile.address].filter(Boolean).join(' · ');

  const pdf = () =>
    run(async () => {
      const products = await gather();
      if (!products.length) throw new Error('There are no products to show');
      const cards: string[] = [];
      for (const p of products) {
        const img = await dataUri(p.photoUri);
        const full = await exclusive(() => getProduct(db, p.id));
        const options = full!.variants.filter((v) => v.name && (!inStockOnly || v.stockQty > 0)).map((v) => v.name).join(', ');
        cards.push(`<div class="c">${img ? `<img src="${img}">` : ''}<h3>${esc(p.name)}</h3><div class="p">${esc(price(p.minPrice, p.maxPrice))}</div><div>${esc(options)}</div></div>`);
      }
      const logo = await dataUri(profile.logoUri);
      await sharePdf(`<html><head><meta charset="utf-8"><style>body{font-family:Arial;margin:20px}.c{display:inline-block;vertical-align:top;width:31%;margin:1%;page-break-inside:avoid}.c img{width:100%;border-radius:8px}h3{margin:6px 0 2px;font-size:14px}.p{font-weight:bold}</style></head><body>${logo ? `<img src="${logo}" style="max-height:70px">` : ''}<h1>${esc(profile.name)}</h1><p>${esc(contact)}</p>${cards.join('')}</body></html>`, `${profile.name} catalogue`);
    });

  const text = () =>
    run(async () => {
      const products = await gather();
      if (!products.length) throw new Error('There are no products to show');
      await shareText([`*${profile.name}*`, ...products.map((p) => `• ${p.name}: ${price(p.minPrice, p.maxPrice)}`), '', contact].join('\n'));
    });

  return (
    <Screen>
      <T>Send customers a catalogue of what you sell, with photos and prices.</T>
      <Toggle label="Only items in stock" value={inStockOnly} onChange={setInStockOnly} />
      <Button title="Share photo catalogue (PDF)" icon="images-outline" busy={busy} onPress={pdf} />
      <Button kind="secondary" title="Share price list as a message" icon="logo-whatsapp" busy={busy} onPress={text} />
    </Screen>
  );
}
