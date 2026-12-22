import React, { useEffect, useState } from 'react';
import { AppState, Share } from 'react-native';
import { Button, Card, Empty, fmt, ListItem, Screen, T } from '../app/ui';
import { colors } from '../app/theme';
import { useAction, useApp, useQuery } from '../app/store';
import { exclusive } from '../app/lock';
import { mpesaCapture, syncMpesa } from '../app/mpesa';
import { dismissReceipt, listUnclaimed } from '../domain/mpesaReceipts';
import { prettyDateTime } from '../utils/time';

export function MpesaScreen() {
  const { db, profile } = useApp();
  const { run } = useAction();
  const [granted, setGranted] = useState(() => mpesaCapture?.isAccessGranted() ?? false);
  const [unrestricted, setUnrestricted] = useState(() => mpesaCapture?.isBatteryUnrestricted() ?? false);
  const receipts = useQuery((d) => listUnclaimed(d), []);
  const unread = useQuery((d) => d.all<{ id: number; raw_message: string }>('SELECT id, raw_message FROM mpesa_unrecognized ORDER BY id DESC'), []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      setGranted(mpesaCapture?.isAccessGranted() ?? false);
      setUnrestricted(mpesaCapture?.isBatteryUnrestricted() ?? false);
    });
    return () => sub.remove();
  }, []);

  return (
    <Screen>
      {mpesaCapture ? (
        <Card>
          <T kind="heading" color={granted ? colors.primary : colors.danger}>{granted ? 'Automatic capture is on' : 'Automatic capture is off'}</T>
          <T kind="muted">ZKE Manager keeps only payment messages from MPESA and the M-Pesa apps. They stay in your records on this phone and its backups.</T>
          <Button title="Turn on Notification Access" icon="notifications-outline" onPress={() => mpesaCapture?.openAccessSettings()} />
          <Button kind="secondary" title="Open App Info" icon="information-circle-outline" onPress={() => mpesaCapture?.openAppSettings()} />
          <T kind="muted">If Notification Access is greyed out (Restricted setting): tap Open App Info → tap the 3 dots (⋮) top-right → Allow restricted settings → return and turn ON ZKE Manager.</T>
          {unrestricted ? (
            <T kind="muted">Battery: unrestricted, so Android should not stop the listener.</T>
          ) : (
            <Button kind="secondary" title="Stop battery saver closing it" icon="battery-charging-outline" onPress={() => mpesaCapture?.requestUnrestrictedBattery()} />
          )}
          {granted ? <Button kind="secondary" title="Check for payments now" icon="refresh" onPress={() => run(() => syncMpesa(db))} /> : null}
        </Card>
      ) : (
        <Card><T>Automatic capture needs the installed Android app. You can still paste messages at checkout.</T></Card>
      )}

      <T kind="heading">Waiting to be recorded</T>
      {receipts?.length === 0 ? <Empty text="Nothing waiting." /> : null}
      {receipts?.map((r) => (
        <Card key={r.id}>
          <T kind="heading">{fmt(r.amount, profile.currency)} · {r.customer || 'Customer not named'}</T>
          <T kind="muted">{r.transactionCode} · {prettyDateTime(r.occurredAt)}</T>
          <Button kind="secondary" title="Remove from list" onPress={() => run(() => exclusive(() => dismissReceipt(db, r.id)))} />
        </Card>
      ))}

      {unread?.length ? (
        <>
          <T kind="heading">Messages not understood</T>
          <T kind="muted">If a real Till payment is here, tap to share it with your developer so the format can be added. Hide the names and numbers first.</T>
          {unread.map((m) => (
            <ListItem key={m.id} title={m.raw_message} icon="share-outline" onPress={() => Share.share({ message: m.raw_message })} />
          ))}
        </>
      ) : null}
    </Screen>
  );
}
