import { requireOptionalNativeModule } from 'expo';

export interface PendingMessage {
  id: string;
  source: 'sms' | 'app';
  title: string;
  text: string;
  /** Epoch milliseconds. */
  postedAt: number;
}

export interface MpesaListenerNative {
  isAccessGranted(): boolean;
  reconnect(): void;
  openAccessSettings(): void;
  openAppSettings(): void;
  isBatteryUnrestricted(): boolean;
  requestUnrestrictedBattery(): void;
  getPending(): Promise<PendingMessage[]>;
  remove(ids: string[]): Promise<void>;
  addListener(event: 'onMessage', listener: () => void): { remove(): void };
}

/** Null on iOS, web and in Expo Go, where Android notifications cannot be read. */
export default requireOptionalNativeModule<MpesaListenerNative>('MpesaListener');
