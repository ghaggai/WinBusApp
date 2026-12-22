import React, { useEffect, useRef, useState } from 'react';
import { Image, Modal } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as LocalAuthentication from 'expo-local-authentication';
import { useAction, useApp } from '../app/store';
import { Button, Card, Chips, Field, Screen, Sheet, T } from '../app/ui';
import { colors } from '../app/theme';
import { exclusive } from '../app/lock';
import { kvGet } from '../app/kv';
import { cloudConfigured, cloudSession, verifyPassword } from '../app/cloud';
import { createUser, isLocked, listUsers, LockoutState, registerFailure, setPin, User, verifyPin } from '../domain/users';
import { saveBusinessProfile } from '../domain/settings';
import { CloudPanel, FileRestoreButton } from './settings';

function BrandLogo() {
  return <Image source={require('../../assets/logo-zunkuft-long.png')} style={{ width: '80%', height: 110, alignSelf: 'center' }} resizeMode="contain" accessibilityLabel="Zunkuft Enterprises" />;
}

export function SetupScreen() {
  const { db, setUser, finishSetup, reload } = useApp();
  const { busy, run } = useAction();
  const [business, setBusiness] = useState('Zunkuft Enterprises');
  const [name, setName] = useState('');
  const [pin, setPinText] = useState('');
  const [restoring, setRestoring] = useState(false);
  const restored = async () => {
    await finishSetup();
    await reload();
  };
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <Screen>
        <BrandLogo />
        <T kind="big">Welcome to ZKE Manager</T>
        <T>Set up your business. You can change all of this later.</T>
        <Field label="Business name" value={business} onChangeText={setBusiness} />
        <Field label="Your name" value={name} onChangeText={setName} />
        <Field label="PIN to lock the app (4 to 8 digits)" value={pin} onChangeText={setPinText} keyboardType="number-pad" secureTextEntry maxLength={8} hint="Write it down somewhere safe." />
        <Button title="Start" busy={busy} onPress={() => run(async () => {
          if (business.trim()) await exclusive(() => saveBusinessProfile(db, { name: business.trim() }));
          if (pin) {
            const id = await exclusive(() => createUser(db, { name: name || 'Owner', role: 'owner', pin }));
            setUser({ id, name: name.trim() || 'Owner', role: 'owner', active: true });
          }
          await finishSetup();
        })} />
        <Button kind="secondary" title="I have a backup to restore" onPress={() => setRestoring(true)} />
        <Sheet visible={restoring} title="Restore" onClose={() => setRestoring(false)}>
          <FileRestoreButton onRestored={restored} />
          <CloudPanel restoreOnly onRestored={restored} />
        </Sheet>
      </Screen>
    </SafeAreaView>
  );
}

const attempts = new Map<string, LockoutState>();

export function LockScreen() {
  const { db, shop, setUser, setLocked, user: current, setCart } = useApp();
  const { busy, run } = useAction();
  const [users, setUsers] = useState<User[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [pin, setPinText] = useState('');
  const [error, setError] = useState('');
  const [bioUser, setBioUser] = useState<User | null>(null);
  const [canReset, setCanReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [password, setPassword] = useState('');
  const [newPin, setNewPin] = useState('');
  const asked = useRef(false);

  const enter = (u: User) => {
    if (current && current.id !== u.id) setCart([]);
    setUser(u);
    setLocked(false);
  };
  const fingerprint = async (u: User) => {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: `Unlock as ${u.name}` });
    if (r.success) enter(u);
  };

  useEffect(() => {
    (async () => {
      const list = await exclusive(() => listUsers(db));
      setUsers(list);
      setSelected((current && list.find((u) => u.id === current.id)?.id) ?? list[0]?.id ?? null);
      setCanReset(cloudConfigured() && !!(await cloudSession()));
      const saved = await kvGet('bio_user');
      const u = list.find((x) => String(x.id) === saved) ?? null;
      setBioUser(u);
      if (u && !asked.current) {
        asked.current = true;
        await fingerprint(u);
      }
    })().catch((e) => setError(String(e?.message ?? e)));
  }, [db]);

  const unlock = (value: string) =>
    run(async () => {
      if (!selected) return;
      const key = `${shop.id}:${selected}`;
      const state = attempts.get(key) ?? { failures: 0, lockedUntil: 0 };
      if (isLocked(state, Date.now())) return setError('Too many tries. Wait 30 seconds.');
      const u = await exclusive(() => verifyPin(db, selected, value));
      setPinText('');
      if (u) {
        attempts.delete(key);
        return enter(u);
      }
      attempts.set(key, registerFailure(state, Date.now()));
      setError('Wrong PIN');
    });

  return (
    <Modal visible animationType="fade" onRequestClose={() => undefined}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <Screen>
          <BrandLogo />
          <T kind="big">ZKE Manager is locked</T>
          <Chips options={users.map((u) => ({ value: u.id as number | null, label: u.name }))} value={selected} onChange={(v) => { setSelected(v); setError(''); }} />
          <Field label="PIN" value={pin} onChangeText={(v) => { setPinText(v); setError(''); }} keyboardType="number-pad" secureTextEntry autoFocus maxLength={8} onSubmitEditing={() => unlock(pin)} />
          {error ? <T color={colors.danger}>{error}</T> : null}
          <Button title="Unlock" busy={busy} disabled={pin.length < 4} onPress={() => unlock(pin)} />
          {bioUser ? <Button kind="secondary" title={`Use fingerprint (${bioUser.name})`} icon="finger-print-outline" onPress={() => run(() => fingerprint(bioUser))} /> : null}
          {canReset && users.find((u) => u.id === selected)?.role === 'owner' ? <Button kind="secondary" title="Forgot PIN" onPress={() => setResetting(!resetting)} /> : null}
          {resetting ? (
            <Card>
              <Field label="Cloud backup password" value={password} onChangeText={setPassword} secureTextEntry />
              <Field label="New PIN" value={newPin} onChangeText={setNewPin} keyboardType="number-pad" secureTextEntry maxLength={8} />
              <Button title="Reset PIN" busy={busy} onPress={() => run(async () => {
                await verifyPassword(password);
                await exclusive(() => setPin(db, selected!, newPin));
                enter(users.find((u) => u.id === selected)!);
              })} />
            </Card>
          ) : null}
        </Screen>
      </SafeAreaView>
    </Modal>
  );
}
