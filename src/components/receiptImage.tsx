import React, { useRef } from 'react';
import { Image, Platform, StyleSheet, Text, View } from 'react-native';
import { captureRef } from 'react-native-view-shot';
import { Button } from '../app/ui';
import { colors } from '../app/theme';
import { useAction, useApp } from '../app/store';
import { shareImage } from '../app/output';
import { receiptText } from '../domain/documents';
import { SaleDetail } from '../domain/sales';

/** The receipt drawn off screen with the long logo, then shared as a PNG. */
export function ReceiptImageButton({ sale }: { sale: SaleDetail }) {
  const { profile } = useApp();
  const { busy, run } = useAction();
  const view = useRef<React.ComponentRef<typeof View>>(null);
  if (Platform.OS === 'web') return null;
  return (
    <>
      <Button title="Share receipt picture" icon="image-outline" busy={busy} onPress={() => run(async () => {
        const uri = await captureRef(view, { format: 'png', quality: 1, result: 'tmpfile' });
        await shareImage(uri, 'image/png');
      })} />
      <View style={styles.offscreen} pointerEvents="none">
        <View ref={view} collapsable={false} style={styles.paper}>
          <Image source={profile.logoUri ? { uri: profile.logoUri } : require('../../assets/logo-zunkuft-long.png')} style={styles.logo} resizeMode="contain" fadeDuration={0} />
          <View style={styles.rule} />
          <Text style={styles.text} allowFontScaling={false}>{receiptText(sale, profile)}</Text>
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  offscreen: { position: 'absolute', left: -10000, top: 0 },
  paper: { width: 340, backgroundColor: '#FFFFFF', padding: 20 },
  logo: { width: 300, height: 130 },
  rule: { height: 3, backgroundColor: colors.accent, marginVertical: 10 },
  text: { fontFamily: 'monospace', fontSize: 13, lineHeight: 18, color: '#000000' },
});
