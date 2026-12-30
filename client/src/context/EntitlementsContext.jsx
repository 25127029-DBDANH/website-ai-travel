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
import {
  PLAN_LIMIT_EVENT,
  createEntitlementsStore,
  defaultFreeEntitlements,
  setCheckoutEnabledFlag
} from '../lib/billing.js';
import { useAuth } from './AuthContext.jsx';

const EntitlementsContext = createContext(null);

const FALLBACK_CONTEXT = {
  ...defaultFreeEntitlements(),
  checkoutEnabled: false,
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

  const [holder, setHolder] = useState(() => ({
    owner: ownerKey,
    store: createEntitlementsStore(api, { enabled: backend })
  }));

  if (holder.owner !== ownerKey) {
    setHolder({
      owner: ownerKey,
      store: createEntitlementsStore(api, { enabled: backend })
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
    if (typeof window === 'undefined') return undefined;
    const onPlanLimit = (event) => store.openPaywall(event?.detail);
    window.addEventListener(PLAN_LIMIT_EVENT, onPlanLimit);
    return () => {
      window.removeEventListener(PLAN_LIMIT_EVENT, onPlanLimit);
    };
  }, [store]);

  useEffect(() => {
    if (authLoading) return;
    store.refresh();
  }, [authLoading, store]);

  const checkoutEnabled = snapshot.checkout_enabled === true;

  useEffect(() => {
    setCheckoutEnabledFlag(checkoutEnabled);
    return () => {
      setCheckoutEnabledFlag(false);
    };
  }, [checkoutEnabled]);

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
      checkoutEnabled,
      loading: authLoading || snapshot.loading,
      error: snapshot.error,
      paywall: snapshot.paywall,
      refreshEntitlements,
      openPaywall,
      closePaywall
    }),
    [snapshot, checkoutEnabled, authLoading, refreshEntitlements, openPaywall, closePaywall]
  );

  return <EntitlementsContext.Provider value={value}>{children}</EntitlementsContext.Provider>;
}

export function useEntitlements() {
  return useContext(EntitlementsContext) || FALLBACK_CONTEXT;
}
