import React, { useEffect, useState } from 'react';
import { Image, View } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useAction, useApp, useQuery } from '../app/store';
import {
  alert, Badge, Button, Card, Chips, confirm, Empty, Field, fmt, IconButton, Line, List, ListItem, money,
  MoneyField, moneyText, Picker, Row, s, Screen, Sheet, T, whole,
} from '../app/ui';
import { colors } from '../app/theme';
import { photoUri, pickPhoto } from '../app/media';
import { exclusive } from '../app/lock';
import { sendWhatsApp, shareImage } from '../app/output';
import {
  addCategory, createProduct, deleteCategory, deleteProduct, findByCode, getProduct, listCategories, listProducts,
  Product, setProductActive, stockStatus, updateProduct, Variant,
} from '../domain/catalog';
import { ADJUST_TYPE_LABELS, adjustStock, listMovements, ManualAdjustType, setStockCount } from '../domain/stock';
import { prettyDateTime } from '../utils/time';
import { scan } from './scanner';

export function ProductsScreen() {
  const nav = useNavigation<any>();
  const route = useRoute<any>();
  const { db, profile, can } = useApp();
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<string>('all');
  useEffect(() => {
    if (route.params?.filter) setFilter(route.params.filter);
  }, [route.params]);
  const categories = useQuery((d) => listCategories(d), []);
  const products = useQuery(
    (d) =>
      listProducts(d, {
        search: q,
        onlyLowStock: filter === 'low',
        includeInactive: filter === 'archived',
        categoryId: filter.startsWith('c') ? Number(filter.slice(1)) : undefined,
      }).then((l) => (filter === 'archived' ? l.filter((p) => !p.active) : l)),
    [q, filter],
  );
  return (
    <View style={s.fill}>
      <List
        data={products}
        keyOf={(p) => p.id}
        empty={filter === 'low' ? 'Nothing is running low.' : 'No products yet. Add your first one.'}
        header={
          <View style={{ gap: 8 }}>
            <Row>
              <View style={s.fill}><Field placeholder="Search products" value={q} onChangeText={setQ} /></View>
              <Button
                kind="secondary"
                icon="barcode-outline"
                title="Scan"
                onPress={() =>
                  scan(nav, async (code) => {
                    const i = await exclusive(() => findByCode(db, code));
                    if (i) nav.navigate('ProductDetail', { id: i.productId });
                    else if (can('manage_products')) nav.navigate('ProductForm', { barcode: code });
                    else alert('Not found', `No item has the code ${code}`);
                  })
                }
              />
            </Row>
            <Chips
              options={[
                { value: 'all', label: 'All' },
                { value: 'low', label: 'Low stock' },
                ...(categories ?? []).filter((c) => c.productCount > 0).map((c) => ({ value: `c${c.id}`, label: c.name })),
                { value: 'archived', label: 'Archived' },
              ]}
              value={filter}
              onChange={setFilter}
            />
          </View>
        }
        render={(p) => (
          <ListItem
            title={p.name}
            subtitle={[p.categoryName, p.variantCount > 1 ? `${p.variantCount} variants` : null].filter(Boolean).join(' · ')}
            image={photoUri(p.photoUri)}
            icon="bag-outline"
            right={fmt(p.minPrice, profile.currency) + (p.maxPrice > p.minPrice ? '+' : '')}
            rightSub={`${p.totalStock} in stock`}
            badge={p.outCount ? <Badge tone="danger" text="Out of stock" /> : p.lowCount ? <Badge tone="warn" text="Low stock" /> : undefined}
            onPress={() => nav.navigate('ProductDetail', { id: p.id })}
          />
        )}
      />
      {can('manage_products') ? (
        <View style={s.footer}><Button title="Add product" icon="add" onPress={() => nav.navigate('ProductForm', {})} /></View>
      ) : null}
    </View>
  );
}

export function ProductDetailScreen() {
  const nav = useNavigation<any>();
  const { id } = useRoute<any>().params;
  const { db, profile, can } = useApp();
  const { busy, run } = useAction();
  const product = useQuery((d) => getProduct(d, id), [id]);
  const [adjust, setAdjust] = useState<Variant | null>(null);
  if (!product) return <Screen><Empty text="Loading…" /></Screen>;
  const uri = photoUri(product.photoUri);
  const showCost = can('view_profit');

  const details = [
    product.name,
    product.description,
    ...product.variants.map((v) => `${v.name || 'Price'}: ${fmt(v.sellingPrice, profile.currency)}${v.stockQty > 0 ? '' : ' (sold out)'}`),
    `From ${profile.name}${profile.phone ? `, ${profile.phone}` : ''}`,
    profile.storeLink,
  ].filter(Boolean).join('\n');

  const remove = () =>
    confirm('Delete product?', 'If it has ever been sold or bought it is archived instead, so your records stay correct.', 'Delete', () =>
      run(async () => {
        await exclusive(() => deleteProduct(db, product.id));
        nav.goBack();
      }), true);

  return (
    <Screen>
      {uri ? <Image source={{ uri }} style={{ width: '100%', aspectRatio: 1.3, borderRadius: 12 }} resizeMode="cover" /> : null}
      <T kind="title">{product.name}</T>
      {product.categoryName ? <T kind="muted">{product.categoryName}</T> : null}
      {product.description ? <T>{product.description}</T> : null}
      {product.variants.map((v) => {
        const st = stockStatus(v);
        return (
          <Card key={v.id}>
            <Row>
              <T kind="heading" style={s.fill}>{v.name || 'Stock'}</T>
              <Badge tone={st === 'ok' ? 'ok' : st === 'low' ? 'warn' : 'danger'} text={`${v.stockQty} in stock`} />
            </Row>
            <Line label="Selling price" value={fmt(v.sellingPrice, profile.currency)} />
            {showCost ? <Line label="Cost price" value={fmt(v.costPrice, profile.currency)} /> : null}
            {v.sku || v.barcode ? <T kind="muted">{[v.sku && `SKU ${v.sku}`, v.barcode && `Barcode ${v.barcode}`].filter(Boolean).join(' · ')}</T> : null}
            {can('adjust_stock') ? <Button kind="secondary" title="Adjust stock" icon="swap-vertical-outline" onPress={() => setAdjust(v)} /> : null}
          </Card>
        );
      })}
      <Row>
        <Button style={s.fill} kind="secondary" icon="logo-whatsapp" title="Share details" onPress={() => sendWhatsApp(null, details)} />
        {uri ? <Button style={s.fill} kind="secondary" icon="image-outline" title="Share photo" onPress={() => shareImage(uri)} /> : null}
      </Row>
      {can('manage_products') ? (
        <>
          <Button title="Edit product" icon="create-outline" onPress={() => nav.navigate('ProductForm', { id: product.id })} />
          {product.active ? (
            <Button kind="danger" title="Delete product" busy={busy} onPress={remove} />
          ) : (
            <Button kind="secondary" title="Restore from archive" onPress={() => run(() => exclusive(() => setProductActive(db, product.id, true)))} />
          )}
        </>
      ) : null}
      <Sheet visible={!!adjust} title={`Adjust ${adjust?.name || product.name}`} onClose={() => setAdjust(null)}>
        {adjust ? <AdjustForm variant={adjust} onDone={() => setAdjust(null)} /> : null}
      </Sheet>
    </Screen>
  );
}

function AdjustForm({ variant, onDone }: { variant: Variant; onDone: () => void }) {
  const { db } = useApp();
  const { busy, run } = useAction();
  const [type, setType] = useState<ManualAdjustType | 'count'>('restock');
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const history = useQuery((d) => listMovements(d, variant.id, 15), [variant.id]);
  const types: (ManualAdjustType | 'count')[] = ['restock', 'damaged', 'gift', 'lost', 'own_use', 'found', 'count'];
  return (
    <>
      <Chips options={types.map((t) => ({ value: t, label: t === 'count' ? 'Stock count' : ADJUST_TYPE_LABELS[t] }))} value={type} onChange={setType} />
      <Field label={type === 'count' ? 'Number on the shelf now' : 'How many'} value={qty} onChangeText={setQty} keyboardType="number-pad" />
      <Field label="Note (optional)" value={reason} onChangeText={setReason} />
      <Button
        title="Save"
        busy={busy}
        onPress={() =>
          run(async () => {
            if (!qty.trim()) throw new Error('Enter a quantity');
            const n = whole(qty);
            await exclusive(async () => {
              if (type === 'count') await setStockCount(db, variant.id, n, reason);
              else await adjustStock(db, { variantId: variant.id, type, quantity: n, reason });
            });
            onDone();
          })
        }
      />
      <T kind="heading">Recent changes</T>
      {history?.map((m) => (
        <Line
          key={m.id}
          label={`${prettyDateTime(m.createdAt)} · ${m.type.replace('_', ' ')}${m.reason ? ` · ${m.reason}` : ''}`}
          value={m.qtyChange > 0 ? `+${m.qtyChange}` : String(m.qtyChange)}
          color={m.qtyChange < 0 ? colors.danger : undefined}
        />
      ))}
    </>
  );
}

interface VForm {
  id?: number;
  name: string;
  cost: string;
  price: string;
  stock: string;
  reorder: string;
  sku: string;
  barcode: string;
}

const blank = (from?: VForm): VForm => ({ name: '', cost: from?.cost ?? '', price: from?.price ?? '', stock: '', reorder: from?.reorder ?? '', sku: '', barcode: '' });

export function ProductFormScreen() {
  const { id, barcode } = useRoute<any>().params ?? {};
  const { db } = useApp();
  const [initial, setInitial] = useState<Product | null | undefined>(id ? undefined : null);
  useEffect(() => {
    if (id) exclusive(() => getProduct(db, id)).then(setInitial);
  }, [db, id]);
  if (initial === undefined) return <Screen><Empty text="Loading…" /></Screen>;
  return <ProductForm initial={initial} barcode={barcode} />;
}

function ProductForm({ initial, barcode }: { initial: Product | null; barcode?: string }) {
  const nav = useNavigation<any>();
  const { db, can } = useApp();
  const { busy, run } = useAction();
  const [name, setName] = useState(initial?.name ?? '');
  const [categoryId, setCategoryId] = useState<number | null>(initial?.categoryId ?? null);
  const [newCategory, setNewCategory] = useState<string | null>(null);
  const [description, setDescription] = useState(initial?.description ?? '');
  const [photo, setPhoto] = useState<string | null>(initial?.photoUri ?? null);
  const [variants, setVariants] = useState<VForm[]>(
    initial
      ? initial.variants.map((v) => ({ id: v.id, name: v.name, cost: moneyText(v.costPrice), price: moneyText(v.sellingPrice), stock: '', reorder: v.reorderLevel ? String(v.reorderLevel) : '', sku: v.sku ?? '', barcode: v.barcode ?? '' }))
      : [{ ...blank(), barcode: barcode ?? '' }],
  );
  const categories = useQuery((d) => listCategories(d), []);
  const set = (i: number, patch: Partial<VForm>) => setVariants((l) => l.map((v, j) => (j === i ? { ...v, ...patch } : v)));
  const uri = photoUri(photo);
  const multiple = variants.length > 1;

  const save = () =>
    run(async () => {
      const input = {
        name,
        categoryId,
        description,
        photoUri: photo,
        variants: variants.map((v) => ({
          id: v.id,
          name: v.name,
          sku: v.sku,
          barcode: v.barcode,
          costPrice: money(v.cost, 'Cost price'),
          sellingPrice: money(v.price, 'Selling price'),
          openingStock: whole(v.stock, 'Stock'),
          reorderLevel: whole(v.reorder, 'Low-stock level'),
        })),
      };
      if (initial) {
        await exclusive(() => updateProduct(db, initial.id, input));
        nav.goBack();
      } else {
        const id = await exclusive(() => createProduct(db, input));
        nav.replace('ProductDetail', { id });
      }
    });

  return (
    <Screen footer={<Button title="Save product" busy={busy} onPress={save} />}>
      {uri ? <Image source={{ uri }} style={{ width: 160, height: 160, borderRadius: 12, alignSelf: 'center' }} /> : null}
      <Row>
        <Button style={s.fill} kind="secondary" icon="camera-outline" title="Take photo" onPress={() => run(async () => { const p = await pickPhoto('camera'); if (p) setPhoto(p); })} />
        <Button style={s.fill} kind="secondary" icon="images-outline" title="Gallery" onPress={() => run(async () => { const p = await pickPhoto('library'); if (p) setPhoto(p); })} />
      </Row>
      <Field label="Product name" value={name} onChangeText={setName} />
      <Picker label="Category" value={categoryId} onChange={setCategoryId} options={(categories ?? []).map((c) => ({ value: c.id, label: c.name }))} addLabel="New category" onAdd={() => setNewCategory('')} />
      <Field label="Description (optional)" value={description} onChangeText={setDescription} multiline />

      {variants.map((v, i) => (
        <Card key={v.id ?? `new${i}`}>
          {multiple ? (
            <Row>
              <T kind="heading" style={s.fill}>Variant {i + 1}</T>
              <IconButton icon="trash-outline" color={colors.danger} label={`Remove variant ${i + 1}`} onPress={() => setVariants((l) => l.filter((_, j) => j !== i))} />
            </Row>
          ) : null}
          {multiple || v.name ? <Field label="Colour / size" value={v.name} onChangeText={(t) => set(i, { name: t })} /> : null}
          <Row>
            {can('view_profit') ? <View style={s.fill}><MoneyField label="Cost price" value={v.cost} onChangeText={(t) => set(i, { cost: t })} /></View> : null}
            <View style={s.fill}><MoneyField label="Selling price" value={v.price} onChangeText={(t) => set(i, { price: t })} /></View>
          </Row>
          <Row>
            {v.id === undefined ? <View style={s.fill}><Field label="Stock now" value={v.stock} onChangeText={(t) => set(i, { stock: t })} keyboardType="number-pad" placeholder="0" /></View> : null}
            <View style={s.fill}><Field label="Warn me at" value={v.reorder} onChangeText={(t) => set(i, { reorder: t })} keyboardType="number-pad" placeholder="0 = off" /></View>
          </Row>
          <Row>
            <View style={s.fill}><Field label="Barcode" value={v.barcode} onChangeText={(t) => set(i, { barcode: t })} /></View>
            <IconButton icon="barcode-outline" label="Scan barcode" onPress={() => scan(nav, (code) => set(i, { barcode: code }))} />
            <View style={s.fill}><Field label="SKU" value={v.sku} onChangeText={(t) => set(i, { sku: t })} autoCapitalize="characters" /></View>
          </Row>
        </Card>
      ))}
      <Button
        kind="secondary"
        icon="add"
        title="Add another colour or size"
        onPress={() => setVariants((l) => [...(l.length === 1 && !l[0].name ? [{ ...l[0], name: 'Option 1' }] : l), blank(l[0])])}
      />

      <Sheet visible={newCategory !== null} title="New category" onClose={() => setNewCategory(null)}>
        <Field label="Name" value={newCategory ?? ''} onChangeText={setNewCategory} autoFocus />
        <Button title="Add" onPress={() => run(async () => { setCategoryId(await exclusive(() => addCategory(db, newCategory ?? ''))); setNewCategory(null); })} />
      </Sheet>
    </Screen>
  );
}

export function CategoriesScreen() {
  const { db } = useApp();
  const { run } = useAction();
  const [name, setName] = useState('');
  const categories = useQuery((d) => listCategories(d), []);
  return (
    <Screen>
      <Field label="New category" value={name} onChangeText={setName} />
      <Button title="Add category" onPress={() => run(async () => { await exclusive(() => addCategory(db, name)); setName(''); })} />
      {categories?.map((c) => (
        <Card key={c.id}>
          <Row>
            <T style={s.fill}>{c.name} ({c.productCount})</T>
            <IconButton icon="trash-outline" color={colors.danger} label={`Delete ${c.name}`} onPress={() =>
              confirm('Delete category?', 'The products are kept.', 'Delete', () => run(() => exclusive(() => deleteCategory(db, c.id))), true)} />
          </Row>
        </Card>
      ))}
    </Screen>
  );
}
