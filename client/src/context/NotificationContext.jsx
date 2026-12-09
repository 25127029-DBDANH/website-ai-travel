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
  POLL_INTERVAL_MS,
  clearLocalNotifications,
  createServerInbox,
  findNewUnread,
  markAllReadInList,
  markReadInList,
  mergeNotifications,
  pushLocalNotification,
  readLocalNotifications,
  totalUnread,
  writeLocalNotifications
} from '../lib/notifications.js';
import { useI18n } from '../i18n/I18nContext.jsx';
import { useAuth } from './AuthContext.jsx';

const NotificationContext = createContext(null);
// Separate primitive context so consumers that only display the active AI model
// name do not re-render when notifications or unread counts change.
const AiModelContext = createContext(null);
// visibilitychange and focus usually fire together; skip the second refresh.
const REFRESH_DEBOUNCE_MS = 5_000;

function sessionStore() {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function NotificationProvider({ children }) {
  const { user, loading: authLoading } = useAuth();
  const ownerKey = user?.id != null ? String(user.id) : 'guest';
  const backend = isBackendEnabled();

  // One server inbox and one local list per owner. Switching owner swaps both during
  // render (no frame shows the previous person's items); old responses are dropped.
  const [inbox, setInbox] = useState(() => ({
    owner: ownerKey,
    store: createServerInbox(api, { enabled: backend })
  }));
  const [local, setLocal] = useState(() => ({
    owner: ownerKey,
    items: readLocalNotifications(sessionStore(), ownerKey)
  }));
  if (inbox.owner !== ownerKey) {
    setInbox({ owner: ownerKey, store: createServerInbox(api, { enabled: backend }) });
  }
  if (local.owner !== ownerKey) {
    setLocal({ owner: ownerKey, items: readLocalNotifications(sessionStore(), ownerKey) });
  }
  const store = inbox.store;
  const server = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [announcement, setAnnouncement] = useState(null);

  const lastFetchAt = useRef(0);
  const seenIds = useRef(null);
  const previousOwner = useRef(ownerKey);
  const previousStore = useRef(store);

  // Owner changed (sign-out, sign-in, session expired): close the old inbox and wipe the
  // previous owner's local items so the next person on this device never sees them.
  useEffect(() => {
    if (previousStore.current !== store) previousStore.current.close();
    previousStore.current = store;
    if (previousOwner.current !== ownerKey) {
      clearLocalNotifications(sessionStore(), previousOwner.current);
      previousOwner.current = ownerKey;
      seenIds.current = null;
    }
  }, [store, ownerKey]);

  const refresh = useCallback(() => {
    if (!backend || authLoading) return;
    lastFetchAt.current = Date.now();
    store.refresh();
  }, [backend, authLoading, store]);

  // Poll every 60s while the tab is visible; refresh at once when it comes back.
  useEffect(() => {
    if (!backend || authLoading) return undefined;
    let timer = null;
    const stop = () => {
      if (timer) window.clearInterval(timer);
      timer = null;
    };
    const start = () => {
      stop();
      timer = window.setInterval(refresh, POLL_INTERVAL_MS);
    };
    const resume = () => {
      if (document.hidden) return;
      if (Date.now() - lastFetchAt.current > REFRESH_DEBOUNCE_MS) refresh();
      start();
    };
    const onVisibility = () => (document.hidden ? stop() : resume());

    if (!document.hidden) {
      refresh();
      start();
    }
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', resume);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', resume);
    };
  }, [backend, authLoading, refresh]);

  useEffect(() => {
    writeLocalNotifications(sessionStore(), local.items, local.owner);
  }, [local]);

  const items = useMemo(() => mergeNotifications(server.items, local.items), [server.items, local.items]);
  const unreadCount = totalUnread(server.unread, local.items);
  const { status, error, aiStatus, aiModelLabel, hasMore } = server;

  // Announce only items that are new since the last render, never on every poll.
  useEffect(() => {
    if (status === 'loading' || (status === 'error' && seenIds.current === null)) return;
    const fresh = findNewUnread(seenIds.current, items);
    seenIds.current = new Set(items.map((item) => item.id));
    if (fresh.length > 0) {
      setAnnouncement({ id: fresh[0].id, title: fresh[0].title, count: fresh.length });
    }
  }, [items, status]);

  // Keeps the same state object when a helper returns the same list (no re-render, no write).
  const updateLocal = useCallback((change) => {
    setLocal((current) => {
      const next = change(current.items);
      return next === current.items ? current : { ...current, items: next };
    });
  }, []);

  const pushLocal = useCallback(
    (notification) => updateLocal((list) => pushLocalNotification(list, notification)),
    [updateLocal]
  );

  const markRead = useCallback(
    (id) => {
      if (local.items.some((item) => item.id === id)) {
        updateLocal((list) => markReadInList(list, id));
        return Promise.resolve();
      }
      return store.markRead(id);
    },
    [local.items, store, updateLocal]
  );

  const markAllRead = useCallback(() => {
    updateLocal(markAllReadInList);
    return store.markAllRead();
  }, [store, updateLocal]);

  const value = useMemo(
    () => ({
      items,
      unreadCount,
      aiStatus,
      aiModelLabel,
      status,
      error,
      hasMore,
      announcement,
      offline: !backend,
      refresh,
      markRead,
      markAllRead,
      pushLocal
    }),
    [
      items,
      unreadCount,
      aiStatus,
      aiModelLabel,
      status,
      error,
      hasMore,
      announcement,
      backend,
      refresh,
      markRead,
      markAllRead,
      pushLocal
    ]
  );

  return (
    <AiModelContext.Provider value={aiModelLabel}>
      <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>
    </AiModelContext.Provider>
  );
}

export function useNotifications() {
  const context = useContext(NotificationContext);
  if (!context) throw new Error('useNotifications must be used inside NotificationProvider');
  return context;
}

export function useAiModelLabel() {
  return useContext(AiModelContext);
}

export function useAiModelName() {
  const modelLabel = useContext(AiModelContext);
  const { t } = useI18n();
  return modelLabel ?? t('ai.defaultName');
}
