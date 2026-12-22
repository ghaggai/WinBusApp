/** App-wide state: the open database, who is signed in, the cart and the current shop. */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { openAppDb } from '../db/expoDb';
import { Db } from '../db/types';
import { BusinessProfile, getBusinessProfile, getSetting, setSetting } from '../domain/settings';
import { can, hasUsers, Permission, User } from '../domain/users';
import { kvGet, kvSet } from './kv';
import { exclusive } from './lock';
import { alert } from './ui';

export interface Shop {
  id: string;
  name: string;
  db: string;
}

const MAIN_SHOP: Shop = { id: 'main', name: 'Main shop', db: 'winbus.db' };

export interface CartLine {
  variantId: number;
  name: string;
  qty: number;
  unitPrice: number;
  listPrice: number;
  stockQty: number;
}

/** Tell listeners when data changes, so screens refresh and backups know there is new data. */
function tracked(db: Db, onChange: () => void): Db {
  return {
    ...db,
    run: async (sql, params) => {
      const r = await db.run(sql, params);
      onChange();
      return r;
    },
    transaction: async (fn) => {
      try {
        return await db.transaction(fn);
      } finally {
        onChange();
      }
    },
  };
}

interface AppState {
  db: Db;
  version: number;
  profile: BusinessProfile;
  user: User | null;
  setUser(u: User | null): void;
  locked: boolean;
  setLocked(v: boolean): void;
  setupDone: boolean;
  finishSetup(): Promise<void>;
  can(p: Permission): boolean;
  shop: Shop;
  shops: Shop[];
  addShop(name: string): Promise<void>;
  switchShop(id: string): Promise<void>;
  /** Re-read everything, e.g. after restoring a backup. */
  reload(): Promise<void>;
  cart: CartLine[];
  setCart: React.Dispatch<React.SetStateAction<CartLine[]>>;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('App is not ready');
  return v;
}

const dbs = new Map<string, Promise<Db>>();

export function AppProvider({ children, fallback }: { children: React.ReactNode; fallback: (error: string | null) => React.ReactNode }) {
  const [db, setDb] = useState<Db | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [profile, setProfile] = useState<BusinessProfile | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [locked, setLocked] = useState(false);
  const [setupDone, setSetupDone] = useState(false);
  const [shops, setShops] = useState<Shop[]>([MAIN_SHOP]);
  const [shop, setShop] = useState<Shop>(MAIN_SHOP);
  const [cart, setCart] = useState<CartLine[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const bump = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setVersion((v) => v + 1), 50);
  }, []);

  const open = useCallback(
    async (s: Shop) => {
      let p = dbs.get(s.db);
      if (!p) {
        p = openAppDb(s.db).then((raw) => tracked(raw, bump));
        dbs.set(s.db, p);
      }
      const d = await p;
      const done = (await getSetting(d, 'setup_done')) === '1';
      setProfile(await getBusinessProfile(d));
      setSetupDone(done);
      setUser(null);
      setLocked(await hasUsers(d));
      setCart([]);
      setShop(s);
      setDb(d);
    },
    [bump],
  );

  useEffect(() => {
    (async () => {
      try {
        const saved = await kvGet('shops');
        const list: Shop[] = saved ? JSON.parse(saved) : [MAIN_SHOP];
        const current = await kvGet('shop');
        setShops(list);
        await open(list.find((s) => s.id === current) ?? list[0]);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [open]);

  useEffect(() => {
    if (db && version > 0) getBusinessProfile(db).then(setProfile).catch(() => undefined);
  }, [db, version]);

  const value = useMemo<AppState | null>(() => {
    if (!db || !profile) return null;
    return {
      db,
      version,
      profile,
      user,
      setUser,
      locked,
      setLocked,
      setupDone,
      finishSetup: async () => {
        await exclusive(() => setSetting(db, 'setup_done', '1'));
        setSetupDone(true);
      },
      // Before any PIN is set up, the person holding the phone is the owner.
      can: (p) => (user ? can(user.role, p) : true),
      shop,
      shops,
      addShop: async (name) => {
        const n = name.trim();
        if (!n) throw new Error('Enter a name for the shop');
        const id = `s${Date.now().toString(36)}`;
        const next = [...shops, { id, name: n, db: `winbus-${id}.db` }];
        await kvSet('shops', JSON.stringify(next));
        setShops(next);
      },
      switchShop: async (id) => {
        const s = shops.find((x) => x.id === id);
        if (!s) return;
        await kvSet('shop', id);
        await open(s);
      },
      reload: async () => {
        await open(shop);
        bump();
      },
      cart,
      setCart,
    };
  }, [db, version, profile, user, locked, setupDone, shop, shops, cart, open, bump]);

  if (!value) return <>{fallback(error)}</>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Run a read query; re-runs when the data changes, the screen is focused, or `deps` change. */
export function useQuery<T>(query: (db: Db) => Promise<T>, deps: unknown[] = []): T | undefined {
  const { db, version } = useApp();
  const [data, setData] = useState<T>();
  const seq = useRef(0);
  useFocusEffect(
    useCallback(() => {
      const mine = ++seq.current;
      exclusive(() => query(db)).then(
        (d) => mine === seq.current && setData(() => d),
        (e) => alert('Something went wrong', e instanceof Error ? e.message : String(e)),
      );
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [db, version, ...deps]),
  );
  return data;
}

/** Run a button action once at a time and show any problem in plain words. */
export function useAction(): { busy: boolean; run: (fn: () => Promise<unknown>) => Promise<boolean> } {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (e) {
      alert('Please check', e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
