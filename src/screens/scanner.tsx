import React, { useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useNavigation } from '@react-navigation/native';
import { Button, Field, Screen, T } from '../app/ui';
import { allowAway } from '../app/lock';

let onCode: ((code: string) => void) | null = null;

/** Open the scanner; `callback` receives the barcode once, then the scanner closes. */
export function scan(nav: { navigate: (name: string) => void }, callback: (code: string) => void): void {
  onCode = callback;
  nav.navigate('Scanner');
}

export function ScannerScreen() {
  const nav = useNavigation<any>();
  const [permission, request] = useCameraPermissions();
  const [typed, setTyped] = useState('');
  const done = useRef(false);

  const finish = (code: string) => {
    if (done.current || !code.trim()) return;
    done.current = true;
    nav.goBack();
    onCode?.(code.trim());
    onCode = null;
  };

  return (
    <Screen scroll={false}>
      {permission?.granted && Platform.OS !== 'web' ? (
        <View style={styles.frame}>
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e', 'code128', 'code39', 'qr', 'itf14'] }}
            onBarcodeScanned={(r) => finish(r.data)}
          />
          <View style={styles.guide} />
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          <T>The camera is needed to scan barcodes.</T>
          <Button title="Allow camera" icon="camera-outline" onPress={() => { allowAway(); request(); }} />
        </View>
      )}
      <Field label="Or type the code" value={typed} onChangeText={setTyped} onSubmitEditing={() => finish(typed)} autoCapitalize="characters" />
      <Button title="Use this code" kind="secondary" onPress={() => finish(typed)} disabled={!typed.trim()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, borderRadius: 16, overflow: 'hidden', backgroundColor: '#000', justifyContent: 'center' },
  guide: { height: 3, marginHorizontal: 40, backgroundColor: '#ff5252', opacity: 0.8 },
});
