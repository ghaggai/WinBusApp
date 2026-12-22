import React, { useState } from 'react';
import { Button, Card, Chips, Field, fmt, Row, s, T } from '../app/ui';
import { colors } from '../app/theme';
import { useAction, useApp } from '../app/store';
import { exclusive } from '../app/lock';
import { addPastedMessage, dismissReceipt, isFresh, MpesaReceipt } from '../domain/mpesaReceipts';
import { prettyDateTime } from '../utils/time';

/** The detected Till payments, with a paste box for anything that was missed. */
export function MpesaReceipts({ receipts, selected, onSelect }: {
  receipts: MpesaReceipt[];
  selected: MpesaReceipt | null;
  onSelect: (r: MpesaReceipt | null) => void;
}) {
  const { db, profile } = useApp();
  const { busy, run } = useAction();
  const [paste, setPaste] = useState<string | null>(null);
  const c = profile.currency;

  return (
    <Card style={selected ? { backgroundColor: colors.primarySoft } : undefined}>
      <T kind="heading">{selected ? `M-Pesa received: ${fmt(selected.amount, c)}` : receipts.length ? 'M-Pesa payments not yet recorded' : 'No new M-Pesa payment detected'}</T>
      {selected ? (
        <>
          <T>{selected.customer || 'Customer not named'}</T>
          <T kind="muted">{selected.transactionCode} · {prettyDateTime(selected.occurredAt)}{isFresh(selected) ? '' : ' · older than 10 minutes'}</T>
        </>
      ) : null}
      {receipts.length > (selected ? 1 : 0) ? (
        <Chips
          options={receipts.slice(0, 8).map((r) => ({ value: r.transactionCode, label: `${fmt(r.amount, c)} · ${r.customer || r.transactionCode}` }))}
          value={selected?.transactionCode ?? ''}
          onChange={(code) => onSelect(receipts.find((r) => r.transactionCode === code) ?? null)}
        />
      ) : null}
      {selected ? (
        <Row>
          <Button style={s.fill} kind="secondary" title="Not this sale" onPress={() => onSelect(null)} />
          <Button style={s.fill} kind="secondary" title="Remove from list" onPress={() => run(async () => {
            await exclusive(() => dismissReceipt(db, selected.id));
            onSelect(null);
          })} />
        </Row>
      ) : null}
      {paste === null ? (
        <Button kind="secondary" title="Paste an M-Pesa message" icon="clipboard-outline" onPress={() => setPaste('')} />
      ) : (
        <>
          <Field label="M-Pesa message" value={paste} onChangeText={setPaste} multiline autoFocus />
          <Button title="Use this message" busy={busy} disabled={!paste.trim()} onPress={() => run(async () => {
            const r = await exclusive(() => addPastedMessage(db, paste));
            setPaste(null);
            onSelect(r);
          })} />
        </>
      )}
    </Card>
  );
}
