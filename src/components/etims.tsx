import React, { useState } from 'react';
import { Share } from 'react-native';
import { Button, Card, Field, T } from '../app/ui';
import { useAction, useApp } from '../app/store';
import { exclusive } from '../app/lock';
import { sharePdf } from '../app/output';
import { dataUri } from '../app/media';
import { etimsDetails, etimsSummaryHtml, setEtimsNumber } from '../domain/etims';
import { SaleDetail } from '../domain/sales';

export function EtimsCard({ sale }: { sale: SaleDetail }) {
  const { db, profile } = useApp();
  const { busy, run } = useAction();
  const [number, setNumber] = useState<string | null>(null);
  const value = number ?? sale.etimsNo ?? '';
  return (
    <Card>
      <T kind="heading">KRA eTIMS</T>
      <T kind="muted">{sale.etimsNo ? 'Invoice number recorded.' : 'Not yet invoiced. Issue it in eTIMS, then type the invoice number here.'}</T>
      {!sale.etimsNo ? <Button kind="secondary" title="Copy or share sale details" icon="share-outline" onPress={() => Share.share({ message: etimsDetails(sale) })} /> : null}
      <Button kind="secondary" title="eTIMS summary (PDF)" icon="document-outline" onPress={() => run(async () => sharePdf(etimsSummaryHtml(sale, { ...profile, logoUri: await dataUri(profile.logoUri) }), `eTIMS ${sale.receiptNo}`))} />
      <Field label="eTIMS invoice number" value={value} onChangeText={setNumber} autoCapitalize="characters" />
      {value !== (sale.etimsNo ?? '') ? (
        <Button title="Save number" busy={busy} onPress={() => run(async () => {
          await exclusive(() => setEtimsNumber(db, sale.id, value));
          setNumber(null);
        })} />
      ) : null}
    </Card>
  );
}
