import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import Toast from '../components/Toast.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { ACCOUNT_BANNED_EVENT, ACCOUNT_BANNED_KEY, api } from '../lib/api.js';
import { clearLegacyAuthToken, hasSessionHint, readLegacyAuthToken, setSessionHint } from '../lib/auth.js';
import { syncOfflineAuthUser, wipeOfflineUserSession } from '../lib/offlineScope.js';
import { restoreSession } from '../lib/session.js';

const AuthContext = createContext(null);

// T-227: the session is an httpOnly cookie, so who is signed in comes from the server
// (GET /auth/me), never from a token in storage. The non-secret session hint only decides
// whether to show a loading state instead of the guest UI while that request runs.
export function AuthProvider({ children }) {
  const { t } = useI18n();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => hasSessionHint() || Boolean(readLegacyAuthToken()));
  const [isAuthOpen, setAuthOpen] = useState(false);
  const [authVariant, setAuthVariant] = useState('default');
  const [authMode, setAuthMode] = useState('login');
  const [banReason, setBanReason] = useState(null);
  const [notice, setNotice] = useState(null);
  // Bumped by every sign-in/sign-out so a slow start-up check cannot overwrite it.
  const authVersion = useRef(0);
  const signedIn = useRef(false);
  signedIn.current = Boolean(user);

  useEffect(() => {
    let active = true;
    const startVersion = authVersion.current;
    restoreSession(api)
      .then((restored) => {
        if (!active || authVersion.current !== startVersion) return;
        setSessionHint(Boolean(restored));
        setUser(restored);
        syncOfflineAuthUser(restored).catch(() => {});
      })
      .catch(() => {
        // Offline or server error: keep the hint so the next visit retries.
      })
      .finally(() => {
        if (active && authVersion.current === startVersion) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onExpired = () => {
      authVersion.current += 1;
      wipeOfflineUserSession().catch(() => {});
      setUser(null);
      setLoading(false);
      setAuthVariant('default');
      setAuthMode('login');
      setAuthOpen(true);
      setNotice({ message: t('error.AUTH_TOKEN_EXPIRED'), tone: 'success' });
    };
    window.addEventListener('hcmc-auth-expired', onExpired);
    return () => window.removeEventListener('hcmc-auth-expired', onExpired);
  }, [t]);

  // T-263: an admin banned this account. api.js clears the cookie; here the person becomes a
  // guest and the sign-in dialog explains why, with a way to carry on without an account.
  useEffect(() => {
    const showBan = (reason) => {
      authVersion.current += 1;
      clearLegacyAuthToken();
      wipeOfflineUserSession().catch(() => {});
      setUser(null);
      setLoading(false);
      setBanReason(reason || null);
      setAuthVariant('banned');
      setAuthMode('login');
      setAuthOpen(true);
    };
    const onBanned = (event) => showBan(event.detail?.reason);
    const onOtherTab = (event) => {
      if (event.key !== ACCOUNT_BANNED_KEY || !event.newValue || !signedIn.current) return;
      let reason = null;
      try {
        reason = JSON.parse(event.newValue)?.reason;
      } catch {
        // The ban still counts without its reason.
      }
      showBan(reason);
    };
    window.addEventListener(ACCOUNT_BANNED_EVENT, onBanned);
    window.addEventListener('storage', onOtherTab);
    return () => {
      window.removeEventListener(ACCOUNT_BANNED_EVENT, onBanned);
      window.removeEventListener('storage', onOtherTab);
    };
  }, []);

  const openAuth = useCallback((mode = 'login', { variant = 'default' } = {}) => {
    setAuthVariant(variant);
    setAuthMode(mode);
    setAuthOpen(true);
  }, []);
  const closeAuth = useCallback(() => setAuthOpen(false), []);

  // The backend already set the cookie on this response; only the UI state changes here.
  const applyAuth = useCallback(
    (data) => {
      authVersion.current += 1;
      clearLegacyAuthToken();
      setSessionHint(true);
      syncOfflineAuthUser(data.user, { claimedTrips: data.claimed_trips }).catch(() => {});
      setUser(data.user);
      setLoading(false);
      if (data.claimed_trips > 0) {
        setNotice({ message: t('auth.claimed', { count: data.claimed_trips }), tone: 'success' });
      }
      return data;
    },
    [t]
  );

  const login = useCallback(
    async (credentials) => applyAuth(await api.login(credentials)),
    [applyAuth]
  );
  const register = useCallback(
    async (payload) => applyAuth(await api.register(payload)),
    [applyAuth]
  );
  const loginWithGoogle = useCallback(
    async (credential) => applyAuth(await api.loginWithGoogle(credential)),
    [applyAuth]
  );
  const clearSession = useCallback(() => {
    authVersion.current += 1;
    clearLegacyAuthToken();
    setSessionHint(false);
    setUser(null);
    setLoading(false);
    return wipeOfflineUserSession().catch(() => {});
  }, []);
  // Only the server can clear an httpOnly cookie. If that request fails the visitor stays
  // signed in and is told so, instead of seeing a sign-out that a reload would undo.
  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch (err) {
      if (err?.status !== 401) {
        await wipeOfflineUserSession().catch(() => {});
        setNotice({ message: t('auth.logoutFailed'), tone: 'error' });
        return false;
      }
    }
    await clearSession();
    return true;
  }, [clearSession, t]);
  const updateUser = useCallback((patch) => {
    setUser((current) => (current ? { ...current, ...patch } : current));
  }, []);
  const refreshUser = useCallback(async () => {
    if (!hasSessionHint()) return null;
    const data = await api.getMe();
    if (data?.user) {
      setUser(data.user);
      syncOfflineAuthUser(data.user).catch(() => {});
    }
    return data?.user || null;
  }, []);
  const deleteAccount = useCallback(
    async (payload) => {
      const data = await api.deleteAccount(payload);
      await clearSession();
      return data;
    },
    [clearSession]
  );
  const closeNotice = useCallback(() => setNotice(null), []);

  const value = useMemo(
    () => ({
      user,
      loading,
      isAuthOpen,
      authMode,
      authVariant,
      banReason,
      openAuth,
      closeAuth,
      login,
      register,
      loginWithGoogle,
      logout,
      updateUser,
      refreshUser,
      deleteAccount
    }),
    [
      user,
      loading,
      isAuthOpen,
      authMode,
      authVariant,
      banReason,
      openAuth,
      closeAuth,
      login,
      register,
      loginWithGoogle,
      logout,
      updateUser,
      refreshUser,
      deleteAccount
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {notice ? <Toast message={notice.message} tone={notice.tone} onClose={closeNotice} /> : null}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
