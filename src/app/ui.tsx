/** Shared building blocks, sized for quick use with one thumb. */
import React, { useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Image, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView,
  StyleProp, StyleSheet, Switch, Text, TextInput, TextInputProps, View, ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { formatMoney, parseMoney, toInputString } from '../utils/money';
import { addDays, prettyDate, todayDate } from '../utils/time';
import { colors } from './theme';

export type IconName = React.ComponentProps<typeof Ionicons>['name'];

export function alert(title: string, message?: string): void {
  if (Platform.OS === 'web') globalThis.alert(message ? `${title}\n\n${message}` : title);
  else Alert.alert(title, message);
}

export function confirm(title: string, message: string, yes: string, onYes: () => void, destructive = false): void {
  if (Platform.OS === 'web') {
    // Run after the current action finishes, as a native alert button would.
    if (globalThis.confirm(`${title}\n\n${message}`)) setTimeout(onYes, 0);
    return;
  }
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: yes, style: destructive ? 'destructive' : 'default', onPress: onYes },
  ]);
}

export function Screen({ children, footer, scroll = true }: { children: React.ReactNode; footer?: React.ReactNode; scroll?: boolean }) {
  return (
    <KeyboardAvoidingView style={s.fill} behavior="padding">
      {scroll ? (
        <ScrollView style={s.fill} contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled">
          {children}
        </ScrollView>
      ) : (
        <View style={[s.fill, s.pad]}>{children}</View>
      )}
      {footer ? (
        <SafeAreaView edges={['bottom']} style={s.footer}>
          {footer}
        </SafeAreaView>
      ) : null}
    </KeyboardAvoidingView>
  );
}

export function Card({ children, style, onPress }: { children: React.ReactNode; style?: StyleProp<ViewStyle>; onPress?: () => void }) {
  if (onPress) {
    return (
      <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.card, style, pressed && s.pressed]}>
        {children}
      </Pressable>
    );
  }
  return <View style={[s.card, style]}>{children}</View>;
}

type TextKind = 'title' | 'heading' | 'body' | 'muted' | 'big';
export function T({ children, kind = 'body', color, style, lines }: { children: React.ReactNode; kind?: TextKind; color?: string; style?: object; lines?: number }) {
  return (
    <Text numberOfLines={lines} style={[s[kind], color ? { color } : null, style]}>
      {children}
    </Text>
  );
}

export function Row({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[s.row, style]}>{children}</View>;
}

export function Line({ label, value, bold, color }: { label: string; value: string; bold?: boolean; color?: string }) {
  return (
    <Row style={s.line}>
      <T kind={bold ? 'heading' : 'body'} color={color} style={s.fill}>
        {label}
      </T>
      <T kind={bold ? 'heading' : 'body'} color={color}>
        {value}
      </T>
    </Row>
  );
}

export function Button({
  title, onPress, kind = 'primary', icon, disabled, busy, style,
}: {
  title: string;
  onPress: () => void;
  kind?: 'primary' | 'secondary' | 'danger';
  icon?: IconName;
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const fg = kind === 'primary' ? '#fff' : kind === 'danger' ? colors.danger : colors.primary;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [s.button, s[`button_${kind}`], (disabled || busy) && s.disabled, pressed && s.pressed, style]}
    >
      {busy ? <ActivityIndicator color={fg} /> : icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
      <Text style={[s.buttonText, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

export function IconButton({ icon, label, onPress, color = colors.primary }: { icon: IconName; label: string; onPress: () => void; color?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={8} style={({ pressed }) => [s.iconButton, pressed && s.pressed]}>
      <Ionicons name={icon} size={22} color={color} />
    </Pressable>
  );
}

export function Field({ label, hint, style, ...props }: TextInputProps & { label?: string; hint?: string }) {
  return (
    <View style={s.field}>
      {label ? <Text style={s.label}>{label}</Text> : null}
      <TextInput
        accessibilityLabel={label ?? props.placeholder}
        placeholderTextColor="#96A09C"
        {...props}
        style={[s.input, props.multiline && s.multiline, style]}
      />
      {hint ? <T kind="muted">{hint}</T> : null}
    </View>
  );
}

/** Text box for an amount of money. Holds what was typed; use `money()` to read it. */
export function MoneyField(props: React.ComponentProps<typeof Field>) {
  return <Field keyboardType="decimal-pad" placeholder="0" {...props} />;
}

/** Read an amount typed by a person; blank counts as zero. */
export function money(text: string, label = 'Amount'): number {
  if (!text.trim()) return 0;
  const v = parseMoney(text);
  if (v === null) throw new Error(`${label} is not a valid amount`);
  return v;
}

export function whole(text: string, label = 'Quantity'): number {
  if (!text.trim()) return 0;
  const v = Number(text.trim());
  if (!Number.isInteger(v)) throw new Error(`${label} must be a whole number`);
  return v;
}

export const moneyText = toInputString;
export const fmt = formatMoney;

export function Chips<V extends string | number | null>({ options, value, onChange }: { options: { value: V; label: string }[]; value: V; onChange: (v: V) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={s.chipScroll} contentContainerStyle={s.chips} keyboardShouldPersistTaps="handled">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable key={String(o.value)} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => onChange(o.value)} style={[s.chip, on && s.chipOn]}>
            <Text style={[s.chipText, on && s.chipTextOn]}>{o.label}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function DateField({ label, value, onChange, future }: { label: string; value: string; onChange: (v: string) => void; future?: boolean }) {
  const today = todayDate();
  const picks = future
    ? [{ value: '', label: 'No date' }, { value: addDays(today, 7), label: '1 week' }, { value: addDays(today, 14), label: '2 weeks' }, { value: addDays(today, 30), label: '30 days' }]
    : [{ value: today, label: 'Today' }, { value: addDays(today, -1), label: 'Yesterday' }];
  return (
    <View>
      <Field label={label} value={value} onChangeText={onChange} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" hint={/^\d{4}-\d{2}-\d{2}$/.test(value) ? prettyDate(value) : undefined} />
      <Chips options={picks} value={value} onChange={onChange} />
    </View>
  );
}

export function Toggle({ label, value, onChange, hint }: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <Row style={s.toggle}>
      <View style={s.fill}>
        <T>{label}</T>
        {hint ? <T kind="muted">{hint}</T> : null}
      </View>
      <Switch accessibilityLabel={label} value={value} onValueChange={onChange} trackColor={{ true: colors.primary }} />
    </Row>
  );
}

export function Badge({ text, tone = 'ok' }: { text: string; tone?: 'ok' | 'warn' | 'danger' | 'muted' }) {
  const bg = { ok: colors.primarySoft, warn: colors.warnSoft, danger: colors.dangerSoft, muted: colors.border }[tone];
  const fg = { ok: colors.primaryDark, warn: colors.warn, danger: colors.danger, muted: colors.muted }[tone];
  return (
    <View style={[s.badge, { backgroundColor: bg }]}>
      <Text style={{ color: fg, fontSize: 12, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

export function ListItem({
  title, subtitle, right, rightSub, image, icon, onPress, badge,
}: {
  title: string;
  subtitle?: string | null;
  right?: string;
  rightSub?: string;
  image?: string | null;
  icon?: IconName;
  onPress?: () => void;
  badge?: React.ReactNode;
}) {
  return (
    <Card onPress={onPress} style={s.item}>
      {image ? (
        <Image source={{ uri: image }} style={s.thumb} />
      ) : icon ? (
        <View style={[s.thumb, s.thumbIcon]}>
          <Ionicons name={icon} size={20} color={colors.primary} />
        </View>
      ) : null}
      <View style={s.fill}>
        <T kind="heading" lines={2}>{title}</T>
        {subtitle ? <T kind="muted" lines={2}>{subtitle}</T> : null}
        {badge}
      </View>
      {right || rightSub ? (
        <View style={s.right}>
          {right ? <T kind="heading">{right}</T> : null}
          {rightSub ? <T kind="muted">{rightSub}</T> : null}
        </View>
      ) : null}
    </Card>
  );
}

export function Empty({ text }: { text: string }) {
  return <T kind="muted" style={s.empty}>{text}</T>;
}

export function Sheet({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView style={s.backdrop} behavior="padding">
        <Pressable style={s.fill} onPress={onClose} accessibilityLabel="Close" />
        <SafeAreaView edges={['bottom']} style={s.sheet}>
          <Row style={s.sheetHead}>
            <T kind="title" style={s.fill}>{title}</T>
            <IconButton icon="close" label="Close" onPress={onClose} />
          </Row>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.pad}>
            {children}
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** A tappable box that opens a searchable list to choose one thing. */
export function Picker<V extends string | number>({
  label, value, options, onChange, placeholder = 'Choose…', onAdd, addLabel,
}: {
  label: string;
  value: V | null;
  options: { value: V; label: string; sub?: string }[];
  onChange: (v: V | null) => void;
  placeholder?: string;
  onAdd?: () => void;
  addLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const current = options.find((o) => o.value === value);
  const found = options.filter((o) => `${o.label} ${o.sub ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={() => { setQ(''); setOpen(true); }} style={[s.input, s.select]}>
        <Text style={[s.fill, { color: current ? colors.text : '#96A09C', fontSize: 16 }]}>{current?.label ?? placeholder}</Text>
        <Ionicons name="chevron-down" size={18} color={colors.muted} />
      </Pressable>
      <Sheet visible={open} title={label} onClose={() => setOpen(false)}>
        {options.length > 8 ? <Field placeholder="Search" value={q} onChangeText={setQ} /> : null}
        {onAdd ? <Button kind="secondary" icon="add" title={addLabel ?? 'Add new'} onPress={() => { setOpen(false); onAdd(); }} /> : null}
        {value !== null ? <Button kind="secondary" title="Clear choice" onPress={() => { onChange(null); setOpen(false); }} /> : null}
        {found.slice(0, 100).map((o) => (
          <ListItem key={o.value} title={o.label} subtitle={o.sub} onPress={() => { onChange(o.value); setOpen(false); }} />
        ))}
        {found.length === 0 ? <Empty text="Nothing found" /> : null}
      </Sheet>
    </View>
  );
}

export function List<D>({ data, render, header, empty, keyOf }: { data: D[] | undefined; render: (d: D) => React.ReactElement; header?: React.ReactElement; empty: string; keyOf: (d: D) => string | number }) {
  return (
    <FlatList
      style={s.fill}
      contentContainerStyle={s.pad}
      keyboardShouldPersistTaps="handled"
      data={data ?? []}
      keyExtractor={(d) => String(keyOf(d))}
      renderItem={({ item }) => render(item)}
      ListHeaderComponent={header}
      ListEmptyComponent={data ? <Empty text={empty} /> : <ActivityIndicator color={colors.primary} />}
    />
  );
}

/** Simple bar chart drawn with plain views. */
export function Bars({ data, format }: { data: { label: string; value: number }[]; format: (v: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <View>
      {data.map((d, i) => (
        <View key={`${d.label}-${i}`} style={s.barBlock}>
          <Row>
            <T kind="muted" style={s.fill} lines={1}>{d.label}</T>
            <T kind="muted" color={colors.text}>{format(d.value)}</T>
          </Row>
          <View style={s.barTrack}>
            <View style={[s.barFill, { width: `${Math.max(0, (d.value / max) * 100)}%` }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

export const s = StyleSheet.create({
  fill: { flex: 1 },
  pad: { padding: 14, gap: 10, paddingBottom: 28 },
  footer: { backgroundColor: colors.card, borderTopWidth: 1, borderColor: colors.border, padding: 12, gap: 8 },
  card: { backgroundColor: colors.card, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.border, gap: 6 },
  pressed: { opacity: 0.65 },
  disabled: { opacity: 0.4 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  line: { paddingVertical: 2 },
  title: { fontSize: 20, fontWeight: '700', color: colors.text },
  heading: { fontSize: 16, fontWeight: '600', color: colors.text },
  body: { fontSize: 15, color: colors.text },
  muted: { fontSize: 13, color: colors.muted },
  big: { fontSize: 30, fontWeight: '800', color: colors.text },
  button: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', minHeight: 48, paddingHorizontal: 16, borderRadius: 12, borderWidth: 1 },
  button_primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  button_secondary: { backgroundColor: colors.card, borderColor: colors.primary },
  button_danger: { backgroundColor: colors.card, borderColor: colors.danger },
  buttonText: { fontSize: 16, fontWeight: '700' },
  iconButton: { padding: 6 },
  field: { gap: 4 },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted },
  input: { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, minHeight: 46, fontSize: 16, color: colors.text },
  multiline: { minHeight: 90, paddingTop: 10, textAlignVertical: 'top' },
  select: { flexDirection: 'row', alignItems: 'center' },
  chipScroll: { flexGrow: 0 },
  chips: { gap: 8, paddingVertical: 2 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { color: colors.text, fontWeight: '600' },
  chipTextOn: { color: '#fff' },
  toggle: { paddingVertical: 4 },
  badge: { alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 },
  thumb: { width: 48, height: 48, borderRadius: 8, backgroundColor: colors.primarySoft },
  thumbIcon: { alignItems: 'center', justifyContent: 'center' },
  right: { alignItems: 'flex-end' },
  empty: { textAlign: 'center', padding: 24 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { backgroundColor: colors.bg, borderTopLeftRadius: 20, borderTopRightRadius: 20, maxHeight: '85%' },
  sheetHead: { paddingHorizontal: 16, paddingTop: 14 },
  barBlock: { marginBottom: 6 },
  barTrack: { height: 8, borderRadius: 4, backgroundColor: colors.primarySoft, overflow: 'hidden' },
  barFill: { height: 8, borderRadius: 4, backgroundColor: colors.primary },
});
