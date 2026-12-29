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
  adoptPersistedNotifications,
  buildTripWarningNotification,
  clearLocalNotifications,
  createServerInbox,
  findNewUnread,
  localStorageKey,
  localizeNotificationItem,
  markAllReadInList,
  markReadInList,
  markTripWarningSeen,
  mergeNotifications,
  persistentLocalNotifications,
  pushLocalNotification,
  readLocalNotifications,
  readSeenTripWarnings,
  totalUnread,
  writeLocalNotifications
} from '../lib/notifications.js';
import { extractTripWarnings } from '../lib/tripWarnings.js';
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

function localStore() {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

// The persisted copy goes first: it has the latest read state from every tab.
function readCombinedLocalNotifications(ownerKey) {
  return mergeNotifications(
    readLocalNotifications(localStore(), ownerKey),
    readLocalNotifications(sessionStore(), ownerKey)
  );
}

export function NotificationProvider({ children }) {
  const { user, loading: authLoading } = useAuth();
  const { lang } = useI18n();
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
    items: readCombinedLocalNotifications(ownerKey)
  }));
  if (inbox.owner !== ownerKey) {
    setInbox({ owner: ownerKey, store: createServerInbox(api, { enabled: backend }) });
  }
  if (local.owner !== ownerKey) {
    setLocal({ owner: ownerKey, items: readCombinedLocalNotifications(ownerKey) });
  }
  const store = inbox.store;
  const server = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const [announcement, setAnnouncement] = useState(null);

  const lastFetchAt = useRef(0);
  const seenIds = useRef(null);
  const notedTrips = useRef(new Set());
  const previousOwner = useRef(ownerKey);
  const previousStore = useRef(store);

  // Owner changed (sign-out, sign-in, session expired): close the old inbox and wipe the
  // previous owner's local items so the next person on this device never sees them.
  useEffect(() => {
    if (previousStore.current !== store) previousStore.current.close();
    previousStore.current = store;
    if (previousOwner.current !== ownerKey) {
      clearLocalNotifications(localStore(), previousOwner.current);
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
    writeLocalNotifications(localStore(), persistentLocalNotifications(local.items), local.owner);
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
      const localized = localizeNotificationItem(fresh[0], lang);
      setAnnouncement({ id: fresh[0].id, title: localized.title, count: fresh.length });
    }
  }, [items, status, lang]);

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

  // Reading a trip note in one tab marks it read in the others, so none of them can write
  // the unread copy back.
  useEffect(() => {
    const onStorage = (event) => {
      if (event.key !== localStorageKey(ownerKey) || !event.newValue) return;
      const persisted = readLocalNotifications(localStore(), ownerKey);
      updateLocal((list) => adoptPersistedNotifications(list, persisted));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [ownerKey, updateLocal]);

  const notifyTripWarnings = useCallback(
    (trip) => {
      // Until the session is known the owner is still "guest": wait, or the note would be
      // filed under the wrong person.
      if (authLoading) return;
      const tripId = trip?.id != null ? String(trip.id).trim() : '';
      if (!tripId || tripId === 'demo' || trip?.source === 'demo') return;
      if (!extractTripWarnings(trip)) return;
      const memoryKey = `${ownerKey}:${tripId}`;
      if (notedTrips.current.has(memoryKey)) return;
      notedTrips.current.add(memoryKey);
      const item = buildTripWarningNotification(trip, lang);
      if (!item) return;
      const storage = localStore() || sessionStore();
      const alreadyTold = readSeenTripWarnings(storage).has(tripId);
      markTripWarningSeen(storage, tripId);
      // Already told, but no longer in this person's bell (signed in since, or pushed out by
      // newer items): the note comes back as read, so it can be found without a new alert.
      updateLocal((list) => pushLocalNotification(list, alreadyTold ? { ...item, read: true } : item));
    },
    [authLoading, ownerKey, lang, updateLocal]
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
      pushLocal,
      notifyTripWarnings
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
      pushLocal,
      notifyTripWarnings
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

export function useOptionalNotifications() {
  return useContext(NotificationContext);
}

export function useAiModelLabel() {
  return useContext(AiModelContext);
}

export function useAiModelName() {
  const modelLabel = useContext(AiModelContext);
  const { t } = useI18n();
  return modelLabel ?? t('ai.defaultName');
}
