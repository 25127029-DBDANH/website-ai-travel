import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, isBackendEnabled } from '../lib/api.js';
import {
  POLL_INTERVAL_MS,
  findNewUnread,
  markAllReadInList,
  markReadInList,
  mergeNotifications,
  normalizeAiStatus,
  normalizeNotificationList,
  pushLocalNotification,
  readLocalNotifications,
  totalUnread,
  writeLocalNotifications
} from '../lib/notifications.js';
import { useAuth } from './AuthContext.jsx';

const NotificationContext = createContext(null);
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
  const ownerKey = user?.id ?? 'guest';
  const backend = isBackendEnabled();

  const [serverItems, setServerItems] = useState([]);
  const [serverUnread, setServerUnread] = useState(0);
  const [localItems, setLocalItems] = useState(() => readLocalNotifications(sessionStore()));
  const [aiStatus, setAiStatus] = useState(null);
  const [status, setStatus] = useState(backend ? 'loading' : 'ready');
  const [error, setError] = useState(null);
  const [announcement, setAnnouncement] = useState(null);

  const inFlight = useRef(false);
  const lastFetchAt = useRef(0);
  const ownerRef = useRef(ownerKey);
  const seenIds = useRef(null);

  const refresh = useCallback(async () => {
    const owner = ownerRef.current;
    // One request per owner at a time; a sign-in mid-request may start a new one.
    if (!backend || authLoading || inFlight.current === owner) return;
    inFlight.current = owner;
    lastFetchAt.current = Date.now();
    const [list, system] = await Promise.allSettled([
      api.listNotifications({ limit: 30 }),
      api.getSystemStatus()
    ]);
    if (inFlight.current === owner) inFlight.current = null;
    if (owner !== ownerRef.current) return; // signed in/out while the request was running
    if (system.status === 'fulfilled') setAiStatus(normalizeAiStatus(system.value));
    if (list.status === 'fulfilled') {
      const { items, unreadCount } = normalizeNotificationList(list.value);
      setServerItems(items);
      setServerUnread(unreadCount);
      setError(null);
      setStatus('ready');
    } else {
      setError(list.reason);
      setStatus('error');
    }
  }, [backend, authLoading]);

  // A new owner means a different inbox: drop the old list before fetching.
  useEffect(() => {
    ownerRef.current = ownerKey;
    seenIds.current = null;
    setServerItems([]);
    setServerUnread(0);
    if (backend) setStatus('loading');
  }, [ownerKey, backend]);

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
  }, [backend, authLoading, ownerKey, refresh]);

  useEffect(() => {
    writeLocalNotifications(sessionStore(), localItems);
  }, [localItems]);

  const items = useMemo(() => mergeNotifications(serverItems, localItems), [serverItems, localItems]);
  const unreadCount = totalUnread(serverUnread, localItems);

  // Announce only items that are new since the last render, never on every poll.
  useEffect(() => {
    if (status === 'loading' || (status === 'error' && seenIds.current === null)) return;
    const fresh = findNewUnread(seenIds.current, items);
    seenIds.current = new Set(items.map((item) => item.id));
    if (fresh.length > 0) {
      setAnnouncement({ id: fresh[0].id, title: fresh[0].title, count: fresh.length });
    }
  }, [items, status]);

  const pushLocal = useCallback((notification) => {
    setLocalItems((current) => pushLocalNotification(current, notification));
  }, []);

  const markRead = useCallback(
    async (id) => {
      const target = items.find((item) => item.id === id);
      if (!target || target.read) return;
      if (target.local) {
        setLocalItems((current) => markReadInList(current, id));
        return;
      }
      setServerItems((current) => markReadInList(current, id));
      setServerUnread((count) => Math.max(0, count - 1));
      try {
        const result = await api.markNotificationRead(id);
        if (Number.isFinite(result?.unread_count)) setServerUnread(result.unread_count);
      } catch {
        refresh();
      }
    },
    [items, refresh]
  );

  const markAllRead = useCallback(async () => {
    setLocalItems((current) => markAllReadInList(current));
    if (!backend) return;
    setServerItems((current) => markAllReadInList(current));
    setServerUnread(0);
    try {
      const result = await api.markAllNotificationsRead();
      if (Number.isFinite(result?.unread_count)) setServerUnread(result.unread_count);
    } catch {
      refresh();
    }
  }, [backend, refresh]);

  const value = useMemo(
    () => ({
      items,
      unreadCount,
      aiStatus,
      status,
      error,
      announcement,
      offline: !backend,
      refresh,
      markRead,
      markAllRead,
      pushLocal
    }),
    [items, unreadCount, aiStatus, status, error, announcement, backend, refresh, markRead, markAllRead, pushLocal]
  );

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
}

export function useNotifications() {
  const context = useContext(NotificationContext);
  if (!context) throw new Error('useNotifications must be used inside NotificationProvider');
  return context;
}
