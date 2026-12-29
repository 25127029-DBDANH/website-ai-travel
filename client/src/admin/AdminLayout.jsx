import { ArrowLeft, Menu, ShieldCheck, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import LanguageSelect from '../components/LanguageSelect.jsx';
import { cn } from '../lib/cn.js';
import { useAdminSession } from './AdminGuard.jsx';
import { useAdminI18n } from './hooks/useAdminI18n.js';
import { ADMIN_MODULES } from './modules.js';

function SidebarNav({ onNavigate = null }) {
  const { ta } = useAdminI18n();

  return (
    <nav aria-label={ta('admin.sidebarLabel')} className="flex-1 overflow-y-auto px-3 py-4">
      <ul className="m-0 list-none space-y-1 p-0">
        {ADMIN_MODULES.map((mod) => {
          const Icon = mod.icon;
          return (
            <li key={mod.id}>
              <NavLink
                to={mod.to}
                end={Boolean(mod.index)}
                onClick={onNavigate || undefined}
                className={({ isActive }) =>
                  cn(
                    'flex min-h-[44px] items-center gap-3 rounded-xl px-3 py-2 text-sm font-semibold transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer',
                    isActive
                      ? 'border border-vn-lacquer-soft bg-vn-lacquer/10 text-vn-lacquer-deep'
                      : 'border border-transparent text-vn-ink-2 hover:bg-vn-paper-2/70 hover:text-vn-ink'
                  )
                }
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{ta(mod.i18nKey)}</span>
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export default function AdminLayout({ children = null }) {
  const { ta } = useAdminI18n();
  const { email } = useAdminSession();
  const location = useLocation();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerId = useId();
  const drawerTitleId = useId();
  const drawerDialogRef = useRef(null);
  const drawerSheetRef = useRef(null);
  const menuBtnRef = useRef(null);
  const skipRestoreFocusRef = useRef(false);

  const openDrawer = useCallback(() => {
    const dialog = drawerDialogRef.current;
    if (!dialog) return;
    skipRestoreFocusRef.current = false;
    if (!dialog.open && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
    setDrawerOpen(true);
  }, []);

  const closeDrawer = useCallback(({ restoreFocus = true } = {}) => {
    skipRestoreFocusRef.current = !restoreFocus;
    const dialog = drawerDialogRef.current;
    if (dialog?.open && typeof dialog.close === 'function') {
      dialog.close();
    } else {
      setDrawerOpen(false);
    }
  }, []);

  const handleDialogClose = useCallback(() => {
    setDrawerOpen(false);
    const shouldRestore = !skipRestoreFocusRef.current;
    skipRestoreFocusRef.current = false;
    if (shouldRestore) {
      menuBtnRef.current?.focus();
    }
  }, []);

  useEffect(() => {
    if (drawerDialogRef.current?.open) {
      closeDrawer({ restoreFocus: false });
    }
  }, [location.pathname, closeDrawer]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(min-width: 64em)');
    const onChange = (event) => {
      if (event.matches && drawerDialogRef.current?.open) {
        closeDrawer({ restoreFocus: false });
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [closeDrawer]);

  const activeModule =
    ADMIN_MODULES.find((mod) =>
      mod.index ? location.pathname === '/admin' || location.pathname === '/admin/' : location.pathname.startsWith(mod.to)
    ) || ADMIN_MODULES[0];

  return (
    <div className="flex min-h-screen bg-vn-paper text-vn-ink">
      <a
        href="#admin-main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:inline-flex focus:min-h-[44px] focus:items-center focus:rounded-full focus:bg-vn-ink focus:px-4 focus:text-sm focus:font-semibold focus:text-vn-paper-hi"
      >
        {ta('admin.skipToContent')}
      </a>

      <aside className="sticky top-0 hidden h-[100dvh] w-64 shrink-0 flex-col border-r border-vn-rule bg-vn-paper-hi lg:flex">
        <div className="flex min-h-[64px] items-center gap-2.5 border-b border-vn-rule px-4">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-vn-lacquer text-white">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate font-display text-sm font-semibold text-vn-ink">
              {ta('admin.brand')}
            </p>
            <p className="truncate text-xs font-medium text-vn-muted">
              {ta('admin.subtitle')}
            </p>
          </div>
        </div>

        <SidebarNav />

        <div className="border-t border-vn-rule p-3">
          <Link
            to="/"
            className="flex min-h-[44px] items-center gap-2 rounded-xl border border-vn-rule bg-vn-paper px-3 text-sm font-semibold text-vn-ink-2 transition-colors duration-150 hover:border-vn-ink-2 hover:text-vn-ink"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{ta('admin.backToSite')}</span>
          </Link>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex min-h-[64px] items-center justify-between gap-3 border-b border-vn-rule bg-vn-paper-hi/95 px-4 backdrop-blur-sm max-[19em]:flex-wrap max-[19em]:py-1 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              ref={menuBtnRef}
              type="button"
              onClick={openDrawer}
              aria-expanded={drawerOpen}
              aria-controls={drawerId}
              aria-label={ta('admin.openMenu')}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-vn-rule bg-vn-paper text-vn-ink transition-colors duration-150 hover:border-vn-ink-2 lg:hidden"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <p className="truncate font-display text-base font-bold text-vn-ink">
                {ta(activeModule.i18nKey)}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <LanguageSelect variant="header" />
            {email ? (
              <span
                title={email}
                className="hidden max-w-[220px] truncate rounded-full border border-vn-rule bg-vn-paper px-3 py-1.5 text-xs font-semibold text-vn-ink-2 sm:inline-block"
              >
                {email}
              </span>
            ) : null}
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-vn-rule bg-vn-paper px-3 text-xs font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2 lg:hidden"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden min-[26.25em]:inline">{ta('admin.backToSite')}</span>
            </Link>
          </div>
        </header>

        <main
          id="admin-main-content"
          className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8"
        >
          {children || <Outlet />}
        </main>
      </div>

      <dialog
        ref={drawerDialogRef}
        id={drawerId}
        aria-labelledby={drawerTitleId}
        data-lenis-prevent
        className="header-mobile-drawer"
        onClose={handleDialogClose}
        onClick={(event) => {
          if (!drawerSheetRef.current?.contains(event.target)) {
            closeDrawer();
          }
        }}
      >
        <div
          ref={drawerSheetRef}
          data-lenis-prevent
          className="flex h-full w-[min(19rem,84vw)] flex-col border-r border-vn-rule bg-vn-paper-hi text-vn-ink shadow-2xl"
        >
          <div className="flex min-h-[64px] shrink-0 items-center justify-between border-b border-vn-rule px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-vn-lacquer text-white">
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              </span>
              <h2 id={drawerTitleId} className="truncate font-display text-sm font-semibold text-vn-ink">
                {ta('admin.brand')}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => closeDrawer()}
              aria-label={ta('admin.closeMenu')}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-vn-rule bg-vn-paper text-vn-ink"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <SidebarNav onNavigate={() => closeDrawer({ restoreFocus: false })} />

          {email ? (
            <div className="border-t border-vn-rule px-4 py-3 text-xs text-vn-muted">
              <p className="truncate font-medium text-vn-ink-2">{email}</p>
            </div>
          ) : null}

          <div className="border-t border-vn-rule p-3">
            <Link
              to="/"
              onClick={() => closeDrawer({ restoreFocus: false })}
              className="flex min-h-[44px] items-center gap-2 rounded-xl border border-vn-rule bg-vn-paper px-3 text-sm font-semibold text-vn-ink"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{ta('admin.backToSite')}</span>
            </Link>
          </div>
        </div>
      </dialog>
    </div>
  );
}
