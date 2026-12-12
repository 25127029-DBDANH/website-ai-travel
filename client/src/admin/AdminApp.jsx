import { Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import NotFoundPage from '../pages/NotFoundPage.jsx';
import AdminGuard from './AdminGuard.jsx';
import AdminLayout from './AdminLayout.jsx';
import { useAdminI18n } from './hooks/useAdminI18n.js';
import { ADMIN_MODULES } from './modules.js';

function AdminPageFallback() {
  const { ta } = useAdminI18n();
  return (
    <div
      className="space-y-4 py-6"
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <p className="text-sm font-medium text-vn-muted">{ta('admin.loading')}</p>
      <div className="h-24 w-full rounded-2xl border border-vn-rule bg-vn-paper-hi motion-safe:animate-pulse" aria-hidden="true" />
      <div className="h-64 w-full rounded-2xl border border-vn-rule bg-vn-paper-hi motion-safe:animate-pulse" aria-hidden="true" />
    </div>
  );
}

export default function AdminApp() {
  return (
    <AdminGuard>
      <AdminLayout>
        <Suspense fallback={<AdminPageFallback />}>
          <Routes>
            {ADMIN_MODULES.map((mod) => {
              const Page = mod.component;
              return (
                <Route
                  key={mod.id}
                  index={Boolean(mod.index)}
                  path={mod.index ? undefined : mod.path}
                  element={<Page />}
                />
              );
            })}
            {ADMIN_MODULES.flatMap((mod) =>
              (mod.childRoutes || []).map((child) => {
                const ChildPage = child.component;
                return (
                  <Route
                    key={`${mod.id}:${child.id}`}
                    path={child.path}
                    element={<ChildPage />}
                  />
                );
              })
            )}
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </AdminLayout>
    </AdminGuard>
  );
}
