import { AlertCircle, RefreshCw } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useAuth } from '../context/AuthContext.jsx';
import { adminApi } from '../lib/adminApi.js';
import { isAbortError } from '../lib/api.js';
import NotFoundPage from '../pages/NotFoundPage.jsx';
import { useAdminI18n } from './hooks/useAdminI18n.js';
import { resolveAdminGuardState } from './lib/adminFormat.js';

const AdminSessionContext = createContext({ email: '' });

export function useAdminSession() {
  return useContext(AdminSessionContext);
}

function AdminGuardSkeleton() {
  const { ta } = useAdminI18n();
  return (
    <div
      className="flex min-h-screen bg-vn-paper"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div
        className="hidden w-64 shrink-0 border-r border-vn-rule bg-vn-paper-hi p-5 lg:block"
        aria-hidden="true"
      >
        <div className="h-7 w-36 rounded-lg bg-vn-paper-2 motion-safe:animate-pulse" />
        <div className="mt-8 space-y-2.5">
          {Array.from({ length: 7 }, (_, idx) => (
            <div
              key={idx}
              className="h-10 w-full rounded-xl bg-vn-paper-2 motion-safe:animate-pulse"
            />
          ))}
        </div>
      </div>
      <div className="flex flex-1 flex-col">
        <div className="h-16 border-b border-vn-rule bg-vn-paper-hi px-6" aria-hidden="true" />
        <div className="mx-auto w-full max-w-6xl space-y-6 p-6">
          <p className="text-sm font-medium text-vn-muted">{ta('admin.checkingAccess')}</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
            {Array.from({ length: 4 }, (_, idx) => (
              <div
                key={idx}
                className="h-28 rounded-2xl border border-vn-rule bg-vn-paper-hi p-5"
              >
                <div className="h-3.5 w-24 rounded bg-vn-paper-2 motion-safe:animate-pulse" />
                <div className="mt-4 h-7 w-20 rounded bg-vn-paper-2 motion-safe:animate-pulse" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AdminGuard({ children, apiClient = adminApi, initialState = null }) {
  const { ta } = useAdminI18n();
  const { user } = useAuth();
  const [guardState, setGuardState] = useState(
    () => initialState || { status: 'loading', email: null }
  );
  const [attempt, setAttempt] = useState(0);

  const userId = user?.id ?? null;

  useEffect(() => {
    if (initialState) return undefined;
    const controller = new AbortController();
    let active = true;
    setGuardState({ status: 'loading', email: null });

    apiClient
      .getMe({ signal: controller.signal })
      .then((data) => {
        if (!active) return;
        setGuardState(resolveAdminGuardState(data, null));
      })
      .catch((err) => {
        if (!active || isAbortError(err)) return;
        setGuardState(resolveAdminGuardState(null, err));
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [apiClient, initialState, userId, attempt]);

  const handleRetry = useCallback(() => {
    setAttempt((prev) => prev + 1);
  }, []);

  if (guardState.status === 'loading') {
    return <AdminGuardSkeleton />;
  }

  if (guardState.status === 'not_found') {
    return <NotFoundPage />;
  }

  if (guardState.status === 'error') {
    return (
      <div className="grid min-h-screen place-items-center bg-vn-paper px-4">
        <div
          role="alert"
          className="w-full max-w-md rounded-2xl border border-vn-rule bg-vn-paper-hi p-8 text-center"
        >
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-vn-lacquer/10 text-vn-lacquer-deep">
            <AlertCircle className="h-6 w-6" aria-hidden="true" />
          </span>
          <p className="mt-4 text-sm font-semibold text-vn-ink">{ta('admin.loadError')}</p>
          <button
            type="button"
            onClick={handleRetry}
            className="btn-secondary mt-5 !min-h-[44px] text-sm"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{ta('admin.retry')}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <AdminSessionContext.Provider value={{ email: guardState.email || '' }}>
      {children}
    </AdminSessionContext.Provider>
  );
}
