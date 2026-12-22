/** Moves payments captured by the Android listener into the open shop's database. */
import { useEffect } from 'react';
import { AppState } from 'react-native';
import native from '../../modules/mpesa-listener';
import { Db } from '../db/types';
import { ingestMessage } from '../domain/mpesaReceipts';
import { exclusive } from './lock';

export const mpesaCapture = native;

export async function syncMpesa(db: Db): Promise<void> {
  const listener = native;
  if (!listener) return;
  await exclusive(async () => {
    const pending = await listener.getPending();
    for (const m of pending.sort((a, b) => a.postedAt - b.postedAt)) {
      await ingestMessage(db, m);
      // Removed one at a time, so a failure never loses a payment.
      await listener.remove([m.id]);
    }
  });
}

/** Sync on start, on returning to the app, and the moment a message arrives. */
export function useMpesaSync(db: Db): void {
  useEffect(() => {
    const listener = native;
    if (!listener) return;
    const run = () => {
      syncMpesa(db).catch((e) => console.warn('M-Pesa capture failed', e));
    };
    const reconnect = () => {
      try {
        listener.reconnect();
      } catch { /* the next app switch tries again */ }
    };
    reconnect();
    run();
    const message = listener.addListener('onMessage', run);
    const state = AppState.addEventListener('change', (s) => {
      if (s === 'active') {
        reconnect();
        run();
      }
    });
    return () => {
      message.remove();
      state.remove();
    };
  }, [db]);
}
