import {
  CalendarDays,
  Copy,
  EllipsisVertical,
  Link2,
  Loader2,
  Luggage,
  Pencil,
  Plus,
  Share2,
  Trash2,
  Wallet,
  X
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import Modal from '../components/Modal.jsx';
import OfflineSavedBanner from '../components/OfflineSavedBanner.jsx';
import { useStopPhoto } from '../components/itinerary/useStopPhoto.js';
import PlacePhotoFallback from '../components/place/PlacePhotoFallback.jsx';
import ShareDialog from '../components/ShareDialog.jsx';
import SiteHeader from '../components/SiteHeader.jsx';
import Toast from '../components/Toast.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { DEMO, Black } from '../demo.jsx';
import { api } from '../lib/api.js';
import { isPlanLimitError } from '../lib/billing.js';
import { translateApiError } from '../lib/errors.js';
import { formatRelativeTime, formatVnd } from '../lib/format.js';
import { hasSessionHint } from '../lib/auth.js';
import { OFFLINE_PURGE_SIGNAL_KEY } from '../lib/offlineScope.js';
import { isSkipped, skipForNow } from '../lib/skip.js';

const BANNER_KEY = 'trips-guest-banner';

function TripCard({ trip, lang, t, menuOpen, onToggleMenu, onRename, onDuplicate, onShare, onDelete, busy }) {
  const created = formatRelativeTime(lang, trip.created_at);
  // Google photo links expire: a dead saved cover is replaced by the place's current catalog photo.
  const cover = useStopPhoto(
    useMemo(
      () => ({ place_name: trip.cover_place_name, photo_url: trip.cover_photo }),
      [trip.cover_place_name, trip.cover_photo]
    )
  );
  const menuButtonRef = useRef(null);
  const menuRef = useRef(null);
  const menuTabCloseRef = useRef(false);
  const [menuPosition, setMenuPosition] = useState(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    menuTabCloseRef.current = false;
    menuRef.current?.querySelector('[role="menuitem"]:not([disabled])')?.focus();
    return () => {
      if (!menuTabCloseRef.current) menuButtonRef.current?.focus();
    };
  }, [menuOpen]);

  useLayoutEffect(() => {
    if (!menuOpen) {
      setMenuPosition(null);
      return undefined;
    }

    const updatePosition = () => {
      const button = menuButtonRef.current;
      if (!button) return;
      const rect = button.getBoundingClientRect();
      const menuHeight = menuRef.current?.getBoundingClientRect().height || 176;
      const menuWidth = 176;
      const openAbove = window.innerHeight - rect.bottom < menuHeight + 8 && rect.top > menuHeight + 8;
      setMenuPosition({
        top: openAbove ? rect.top - menuHeight - 8 : rect.bottom + 8,
        left: Math.max(8, Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8))
      });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [menuOpen]);

  const handleMenuKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onToggleMenu();
      return;
    }
    if (event.key === 'Tab') {
      menuTabCloseRef.current = true;
      menuButtonRef.current?.focus();
      onToggleMenu();
      return;
    }

    const items = Array.from(menuRef.current?.querySelectorAll('[role="menuitem"]:not([disabled])') || []);
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement);
    let nextIndex;
    if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % items.length;
    else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + items.length) % items.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    else return;

    event.preventDefault();
    items[nextIndex].focus();
  };

  return (
    <article className="group relative flex h-full flex-col rounded-2xl border border-vn-rule bg-vn-paper-hi transition-[border-color,box-shadow] duration-200 ease-out-strong hover:border-vn-ink-2/60 hover:shadow-lift">
      <div className="relative h-32 shrink-0 overflow-hidden rounded-t-2xl bg-vn-paper-2 sm:h-36">
        {cover.src ? (
          <img
            src={cover.src}
            srcSet={cover.srcSet || undefined}
            sizes={cover.srcSet ? '(min-width: 640px) 400px, 100vw' : undefined}
            alt={trip.cover_place_name || ''}
            width="360"
            height="144"
            loading="lazy"
            decoding="async"
            onError={cover.onError}
            className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 ease-out-strong group-hover:scale-[1.03]"
          />
        ) : trip.cover_place_name ? (
          <PlacePhotoFallback
            place={{ place_name: trip.cover_place_name }}
            variant="card"
            className="h-full w-full"
          />
        ) : (
          <div className="grid h-full w-full place-items-center bg-vn-lacquer/10 text-vn-lacquer">
            <Luggage className="h-8 w-8" />
          </div>
        )}

        {trip.is_shared ? (
          <span className="absolute bottom-2.5 left-3 inline-flex items-center gap-1 rounded-full bg-vn-ink/85 px-2.5 py-0.5 text-xs font-semibold text-vn-paper-hi">
            <Link2 className="h-3 w-3" />
            {t('myTrips.shared')}
          </span>
        ) : null}

      </div>

      <div className="absolute right-2.5 top-2.5 z-20">
          <button
            ref={menuButtonRef}
            type="button"
            aria-label={t('myTrips.menu')}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={onToggleMenu}
            className="touch-target grid place-items-center rounded-full border border-vn-rule bg-vn-paper-hi p-1.5 text-vn-ink-2 shadow-sm transition-[transform,color,background-color] duration-200 ease-out-strong hover:text-vn-ink active:scale-90"
          >
            <EllipsisVertical className="h-4 w-4" />
          </button>

      </div>

      {menuOpen && menuPosition ? createPortal(
        <>
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={onToggleMenu}
            className="fixed inset-0 z-[1000] cursor-default"
          />
          <div
            ref={menuRef}
            role="menu"
            onKeyDown={handleMenuKeyDown}
            style={{ top: menuPosition.top, left: menuPosition.left }}
            className="fixed z-[1001] w-44 overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-hi py-1 shadow-soft"
          >
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={onRename}
                  className="touch-target flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-vn-ink-2 transition-colors duration-150 ease-out-strong hover:bg-vn-paper hover:text-vn-ink"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {t('myTrips.menu.rename')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={onDuplicate}
                  disabled={busy}
                  className="touch-target flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-vn-ink-2 transition-colors duration-150 ease-out-strong hover:bg-vn-paper hover:text-vn-ink disabled:opacity-50"
                >
                  {busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {t('myTrips.menu.duplicate')}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={onShare}
                  className="touch-target flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-vn-ink-2 transition-colors duration-150 ease-out-strong hover:bg-vn-paper hover:text-vn-ink"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  {t('myTrips.menu.share')}
                </button>
                <div className="my-1 h-px bg-vn-rule/70" />
                <button
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  onClick={onDelete}
                  className="touch-target flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-semibold text-rose-700 transition-colors duration-150 ease-out-strong hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {t('myTrips.menu.delete')}
                </button>
          </div>
        </>,
        document.body
      ) : null}

      <div className="flex flex-1 flex-col gap-3 p-4 sm:p-5">
        <Link
          to={`/trip/${trip.id}`}
          className="line-clamp-2 rounded font-display text-base font-bold text-vn-ink transition-colors duration-200 ease-out-strong after:absolute after:inset-0 after:z-10 after:content-[''] hover:text-vn-lacquer-deep"
        >
          {trip.title || t('trip.custom')}
        </Link>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-vn-muted">
          <span className="inline-flex items-center gap-1">
            <Wallet className="h-3.5 w-3.5 text-vn-dot-food" />
            {formatVnd(trip.total_estimated, lang)} / {formatVnd(trip.budget, lang)}
          </span>
          <span className="inline-flex items-center gap-1">
            <CalendarDays className="h-3.5 w-3.5 text-vn-lacquer" />
            {t('itinerary.stops', { count: trip.place_count })}
          </span>
        </div>

        <div className="mt-auto flex items-center justify-between gap-2 border-t border-dashed border-vn-rule pt-3">
          <span className="text-xs font-medium text-vn-muted">
            {t('myTrips.created', { when: created })}
          </span>
        </div>
      </div>
    </article>
  );
}

export default function MyTripsPage() {
  const { lang, t } = useI18n();
  const { user, openAuth } = useAuth();
  const { refreshEntitlements } = useEntitlements();

  const [trips, setTrips] = useState([]);
  const [offlineMeta, setOfflineMeta] = useState(null);
  const [refreshingOffline, setRefreshingOffline] = useState(false);
  const offlineMetaRef = useRef(null);
  offlineMetaRef.current = offlineMeta;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState(null);
  const [menuId, setMenuId] = useState(null);
  const [bannerVisible, setBannerVisible] = useState(false);
  const [shareTarget, setShareTarget] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const [renameTarget, setRenameTarget] = useState(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const loadTrips = useCallback(
    async ({ quiet = false, background = false } = {}) => {
      if (background) {
        setRefreshingOffline(true);
      } else if (!quiet) {
        setLoading(true);
      }
      if (!background) setError('');
      try {
        const data = await api.listTrips();
        const wasOffline = Boolean(offlineMetaRef.current?.fromCache);
        const nextOffline = data.offlineMeta || null;
        setTrips(data.trips || []);
        setOfflineMeta(nextOffline);
        setError('');
        if (background && wasOffline && !nextOffline?.fromCache) {
          setToast({ message: t('offline.refreshedToast'), tone: 'success' });
        }
      } catch (requestError) {
        if (background && offlineMetaRef.current?.fromCache) {
          return;
        }
        setOfflineMeta(null);
        setError(translateApiError(t, requestError));
      } finally {
        if (background) setRefreshingOffline(false);
        else if (!quiet) setLoading(false);
      }
    },
    [t]
  );

  useEffect(() => {
    loadTrips();
  }, [loadTrips, user?.id]);

  useEffect(() => {
    if (!offlineMeta?.fromCache) return undefined;
    const refresh = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      loadTrips({ quiet: true, background: true });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    let retryTimer = null;
    if (offlineMeta.reason === 'server_error' || offlineMeta.reason === 'timeout') {
      retryTimer = window.setInterval(() => {
        if (document.visibilityState === 'visible') refresh();
      }, 15_000);
    }
    return () => {
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
      if (retryTimer !== null) window.clearInterval(retryTimer);
    };
  }, [offlineMeta, loadTrips]);

  useEffect(() => {
    const onStorage = (event) => {
      if (event.key === OFFLINE_PURGE_SIGNAL_KEY && offlineMetaRef.current?.fromCache) {
        setTrips([]);
        setOfflineMeta(null);
        loadTrips();
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [loadTrips]);

  useEffect(() => {
    setBannerVisible(!user && !offlineMeta?.fromCache && !hasSessionHint() && !isSkipped(BANNER_KEY));
  }, [user, offlineMeta]);

  const dismissBanner = () => {
    skipForNow(BANNER_KEY, 7);
    setBannerVisible(false);
  };

  const openRename = (trip) => {
    setMenuId(null);
    setRenameTarget(trip);
    setRenameValue(trip.title || t('trip.custom'));
  };

  const handleRename = async (event) => {
    event.preventDefault();
    const title = renameValue.trim();
    if (!renameTarget || !title || renaming) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: t('offline.needNetworkAction'), tone: 'error' });
      return;
    }

    setRenaming(true);
    try {
      const updated = await api.updateTrip(renameTarget.id, { title });
      setTrips((current) =>
        current.map((trip) =>
          trip.id === renameTarget.id ? { ...trip, title: updated.title } : trip
        )
      );
      setToast({ message: t('myTrips.rename.success'), tone: 'success' });
      setRenameTarget(null);
    } catch (requestError) {
      setToast({ message: translateApiError(t, requestError), tone: 'error' });
    } finally {
      setRenaming(false);
    }
  };

  const handleDuplicate = async (trip) => {
    setMenuId(null);
    if (busyId) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: t('offline.needNetworkAction'), tone: 'error' });
      return;
    }
    setBusyId(trip.id);
    try {
      await api.duplicateTrip(trip.id);
      await loadTrips({ quiet: true });
      refreshEntitlements();
      setToast({ message: t('myTrips.duplicate.success'), tone: 'success' });
    } catch (requestError) {
      if (!isPlanLimitError(requestError)) {
        setToast({ message: translateApiError(t, requestError), tone: 'error' });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget || deleting) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setToast({ message: t('offline.needNetworkAction'), tone: 'error' });
      return;
    }
    setDeleting(true);
    try {
      await api.deleteTrip(deleteTarget.id);
      setTrips((current) => current.filter((trip) => trip.id !== deleteTarget.id));
      refreshEntitlements();
      setToast({ message: t('myTrips.delete.success'), tone: 'success' });
      setDeleteTarget(null);
    } catch (requestError) {
      setToast({ message: translateApiError(t, requestError), tone: 'error' });
    } finally {
      setDeleting(false);
    }
  };

  const handleSharedChange = (shared) => {
    if (!shareTarget) return;
    setTrips((current) =>
      current.map((trip) =>
        trip.id === shareTarget.id ? { ...trip, is_shared: shared } : trip
      )
    );
  };

  if (DEMO) {
    return (
      <div className="min-h-screen bg-vn-paper">
        <SiteHeader />
        <main className="mx-auto w-full max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8">
          <div className="page-hero">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-vn-paper-hi sm:text-headline">
                  {t('myTrips.title')}
                </h1>
                <p className="mt-1 text-sm font-medium text-[#D8CFC0]">{t('myTrips.subtitle')}</p>
              </div>
              <Link
                to="/plan"
                className="btn-lacquer !min-h-[44px] !px-5 !py-2.5 !text-xs"
              >
                <Plus className="h-4 w-4" />
                {t('nav.newTrip')}
              </Link>
            </div>
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((index) => (
              <Black key={index} className="h-64 w-full rounded-2xl" />
            ))}
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-vn-paper">
      <SiteHeader />
      <main className="mx-auto w-full max-w-6xl px-4 pb-16 pt-6 sm:px-6 lg:px-8">
        <div className="page-hero">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-vn-paper-hi sm:text-headline">
                {t('myTrips.title')}
              </h1>
              <p className="mt-1 text-sm font-medium text-[#D8CFC0]">{t('myTrips.subtitle')}</p>
            </div>
            <Link
              to="/plan"
              className="btn-lacquer !min-h-[44px] !px-5 !py-2.5 !text-xs"
            >
              <Plus className="h-4 w-4" />
              {t('nav.newTrip')}
            </Link>
          </div>
        </div>

        {offlineMeta?.fromCache ? (
          <OfflineSavedBanner
            offlineMeta={offlineMeta}
            refreshing={refreshingOffline}
            onRefresh={() => loadTrips({ quiet: true, background: true })}
            className="mt-4"
          />
        ) : null}

        {loading ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((index) => (
              <div
                key={index}
                className="h-40 animate-pulse rounded-2xl border border-vn-rule bg-vn-paper-2"
              />
            ))}
          </div>
        ) : error ? (
          <div className="mt-6 rounded-2xl border border-rose-200 bg-vn-paper-hi p-8 text-center">
            <p className="text-sm font-medium text-rose-700">{error}</p>
            <button type="button" onClick={() => loadTrips()} className="btn-primary mt-4 text-xs">
              {t('common.retry')}
            </button>
          </div>
        ) : trips.length === 0 ? (
          <div className="mt-10 flex flex-col items-center rounded-2xl border border-dashed border-vn-rule bg-vn-paper-hi p-10 text-center sm:mt-14">
            <span className="grid h-14 w-14 place-items-center rounded-2xl bg-vn-lacquer/10 text-vn-lacquer-deep">
              <Luggage className="h-7 w-7" />
            </span>
            <h2 className="mt-5 text-xl font-bold text-vn-ink">
              {t('myTrips.empty.title')}
            </h2>
            <p className="mt-2 max-w-sm text-sm leading-relaxed text-vn-ink-2">
              {t('myTrips.empty.body')}
            </p>
            <Link to="/plan" className="btn-lacquer mt-6 !min-h-[44px] !px-6 !text-sm">
              {t('myTrips.empty.cta')}
            </Link>
          </div>
        ) : (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {trips.map((trip, index) => (
              <motion.div
                key={trip.id}
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: '-40px' }}
                transition={{
                  duration: 0.45,
                  delay: Math.min(index, 5) * 0.06,
                  ease: [0.23, 1, 0.32, 1]
                }}
                className="h-full"
              >
                <TripCard
                  trip={trip}
                  lang={lang}
                  t={t}
                  menuOpen={menuId === trip.id}
                  onToggleMenu={() => setMenuId((current) => (current === trip.id ? null : trip.id))}
                  onRename={() => openRename(trip)}
                  onDuplicate={() => handleDuplicate(trip)}
                  onShare={() => {
                    setMenuId(null);
                    setShareTarget(trip);
                  }}
                  onDelete={() => {
                    setMenuId(null);
                    setDeleteTarget(trip);
                  }}
                  busy={busyId === trip.id}
                />
              </motion.div>
            ))}
          </div>
        )}

        {bannerVisible ? (
          <section className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-vn-lacquer-soft bg-vn-paper-hi px-4 py-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-vn-lacquer/10 text-vn-lacquer-deep">
                <Luggage className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-vn-ink">{t('myTrips.banner.title')}</p>
                <p className="mt-0.5 text-sm font-medium leading-relaxed text-vn-ink-2">
                  {t('myTrips.banner.body')}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => openAuth('register')}
                className="rounded-full bg-vn-lacquer px-3 py-1.5 text-xs font-semibold text-white transition-[transform,background-color] duration-200 ease-out-strong hover:bg-vn-lacquer-hover active:scale-[0.97]"
              >
                {t('auth.signIn')}
              </button>
              <button
                type="button"
                onClick={dismissBanner}
                aria-label={t('skip.close')}
                className="rounded-full p-1.5 text-vn-muted transition-[transform,background-color,color] duration-200 ease-out-strong hover:bg-vn-paper-2 hover:text-vn-ink active:scale-90"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </section>
        ) : null}
      </main>

      <Modal
        open={Boolean(renameTarget)}
        onClose={() => (renaming ? null : setRenameTarget(null))}
        title={t('myTrips.rename.title')}
        footer={
          <>
            <button
              type="button"
              onClick={() => setRenameTarget(null)}
              disabled={renaming}
              className="control-pill !px-4 !py-2"
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              form="rename-trip-form"
              disabled={renaming || !renameValue.trim()}
              className="btn-primary text-xs"
            >
              {renaming ? t('myTrips.rename.saving') : t('myTrips.rename.save')}
            </button>
          </>
        }
      >
        <form id="rename-trip-form" onSubmit={handleRename}>
          <label htmlFor="trip-title" className="text-xs font-semibold text-vn-ink-2">
            {t('myTrips.rename.label')}
          </label>
          <input
            id="trip-title"
            value={renameValue}
            onChange={(event) => setRenameValue(event.target.value)}
            maxLength={120}
            autoFocus
            className="input mt-2 !py-2.5 font-semibold"
          />
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => (deleting ? null : setDeleteTarget(null))}
        title={t('myTrips.delete.title')}
        footer={
          <>
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              disabled={deleting}
              className="control-pill !px-4 !py-2"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={handleDelete}
              disabled={deleting}
              className="inline-flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition-[transform,background-color] duration-200 ease-out-strong hover:bg-rose-700 active:scale-[0.97] disabled:opacity-60"
            >
              {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
              {deleting ? t('myTrips.delete.deleting') : t('myTrips.delete.confirm')}
            </button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-vn-ink-2">
          {t('myTrips.delete.body', { title: deleteTarget?.title || t('trip.custom') })}
        </p>
      </Modal>

      <ShareDialog
        open={Boolean(shareTarget)}
        tripId={shareTarget?.id}
        onClose={() => setShareTarget(null)}
        onToast={setToast}
        onSharedChange={handleSharedChange}
      />

      <Toast
        message={toast?.message}
        tone={toast?.tone}
        onClose={() => setToast(null)}
      />
    </div>
  );
}
