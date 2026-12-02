import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import { api, isBackendEnabled } from '../lib/api.js';
import { createEntitlementsStore, defaultFreeEntitlements } from '../lib/billing.js';
import { useAuth } from './AuthContext.jsx';

const EntitlementsContext = createContext(null);

const FALLBACK_CONTEXT = {
  ...defaultFreeEntitlements(),
  loading: false,
  error: null,
  paywall: null,
  refreshEntitlements: async () => defaultFreeEntitlements(),
  openPaywall: () => {},
  closePaywall: () => {}
};

export function EntitlementsProvider({ children }) {
  const { user, loading: authLoading } = useAuth();
  const ownerKey = user?.id != null ? String(user.id) : 'guest';
  const backend = isBackendEnabled();
  const target = typeof window !== 'undefined' ? window : null;

  const [holder, setHolder] = useState(() => ({
    owner: ownerKey,
    store: createEntitlementsStore(api, { enabled: backend, eventTarget: target })
  }));

  if (holder.owner !== ownerKey) {
    setHolder({
      owner: ownerKey,
      store: createEntitlementsStore(api, { enabled: backend, eventTarget: target })
    });
  }

  const store = holder.store;
  const snapshot = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const previousStoreRef = useRef(store);

  useEffect(() => {
    if (previousStoreRef.current !== store) {
      previousStoreRef.current.close();
      previousStoreRef.current = store;
    }
  }, [store]);

  useEffect(() => {
    return () => {
      previousStoreRef.current?.close();
    };
  }, []);

  useEffect(() => {
    if (authLoading) return;
    store.refresh();
  }, [authLoading, store]);

  const refreshEntitlements = useCallback(() => store.refresh(), [store]);
  const openPaywall = useCallback((detail) => store.openPaywall(detail), [store]);
  const closePaywall = useCallback(() => store.closePaywall(), [store]);

  const value = useMemo(
    () => ({
      plan: snapshot.plan,
      plan_name_vi: snapshot.plan_name_vi,
      plan_name_en: snapshot.plan_name_en,
      subscription: snapshot.subscription,
      limits: snapshot.limits,
      features: snapshot.features,
      usage: snapshot.usage,
      loading: snapshot.loading,
      error: snapshot.error,
      paywall: snapshot.paywall,
      refreshEntitlements,
      openPaywall,
      closePaywall
    }),
    [snapshot, refreshEntitlements, openPaywall, closePaywall]
  );

  return <EntitlementsContext.Provider value={value}>{children}</EntitlementsContext.Provider>;
}

export function useEntitlements() {
  return useContext(EntitlementsContext) || FALLBACK_CONTEXT;
}
