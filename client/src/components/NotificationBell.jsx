import {
  AlertCircle,
  AlertTriangle,
  Bell,
  BellOff,
  Briefcase,
  CalendarClock,
  CheckCheck,
  CheckCircle2,
  CloudRain,
  Copy,
  KeyRound,
  MapPin,
  Megaphone,
  Navigation,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useNotifications } from '../context/NotificationContext.jsx';
import { useFocusTrap } from '../hooks/useFocusTrap.js';
import { useI18n } from '../i18n/I18nContext.jsx';
import { cn } from '../lib/cn.js';
import { translateApiError } from '../lib/errors.js';
import {
  PAGE_SIZE,
  formatBadge,
  formatRelativeTime,
  groupNotifications,
  localizeNotificationItem
} from '../lib/notifications.js';

const MOBILE_QUERY = '(max-width: 640px)';
const PANEL_WIDTH = 380;
const EDGE_GAP = 12;

const TYPE_ICONS = {
  trip_created: Sparkles,
  trip_fallback: AlertTriangle,
  trip_warning: AlertTriangle,
  trip_upcoming: CalendarClock,
  trip_cloned: Copy,
  trip_claimed: Briefcase,
  trip_reminder: Navigation,
  rain_suggest: CloudRain,
  arrival: MapPin,
  security_password_changed: KeyRound,
  security_password_reset: KeyRound,
  security_google_first_login: ShieldCheck,
  security_recovery_code_missing: ShieldAlert,
  system_broadcast: Megaphone
};

const GROUP_ICONS = { trip: Sparkles, reminder: Navigation, account: ShieldCheck, system: Megaphone };

const AI_TONES = {
  ok: { Icon: CheckCircle2, box: 'border-emerald-200 bg-emerald-50', icon: 'text-emerald-600' },
  degraded: { Icon: AlertTriangle, box: 'border-amber-200 bg-amber-50', icon: 'text-amber-600' },
  quota: { Icon: AlertCircle, box: 'border-rose-200 bg-rose-50', icon: 'text-rose-600' }
};

function useIsMobile() {
  const [mobile, setMobile] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(MOBILE_QUERY).matches : false
  );
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = () => setMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return mobile;
}

function useMinuteClock(active) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function AiStatusRow({ aiStatus, now, lang, t }) {
  const tone = AI_TONES[aiStatus.state];
  const model = aiStatus.modelLabel ?? t('ai.defaultName');
  const since =
    aiStatus.state !== 'ok' && aiStatus.since
      ? formatRelativeTime(aiStatus.since, now, lang, t('notifications.justNow'))
      : '';
  return (
    <div className={cn('mx-3 mt-3 flex items-start gap-3 rounded-2xl border p-3', tone.box)}>
      <tone.Icon aria-hidden="true" className={cn('mt-0.5 h-4 w-4 shrink-0', tone.icon)} />
      <div className="min-w-0 break-words text-sm">
        <p className="text-xs font-bold uppercase tracking-[0.12em] text-vn-muted">
          {t('notifications.ai.label', { model })}
        </p>
        <p className="mt-0.5 font-semibold text-vn-ink">{t(`notifications.ai.${aiStatus.state}`, { model })}</p>
        {since ? (
          <p className="mt-0.5 text-xs text-vn-ink-2">{t('notifications.ai.since', { time: since })}</p>
        ) : null}
      </div>
    </div>
  );
}

function NotificationItem({ item, now, lang, t, onSelect }) {
  const Icon = TYPE_ICONS[item.type] || Bell;
  const time = formatRelativeTime(item.createdAt, now, lang, t('notifications.justNow'));
  const { title, body } = localizeNotificationItem(item, lang);
  const isWarning = item.type === 'trip_fallback' || item.type === 'trip_warning';
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(item)}
        className={cn(
          'flex min-h-[2.75rem] w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors duration-150 ease-out-strong hover:bg-vn-paper focus-visible:bg-vn-paper',
          !item.read && 'bg-vn-lacquer/[0.08]'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full',
            isWarning ? 'bg-amber-100 text-amber-800' : 'bg-vn-paper-2 text-vn-ink-2'
          )}
        >
          <Icon className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn('block break-words text-sm text-vn-ink', item.read ? 'font-medium' : 'font-bold')}>
            {title}
          </span>
          {body ? (
            <span
              className={cn(
                'mt-0.5 block break-words text-sm text-vn-ink-2',
                item.type === 'trip_warning' ? 'whitespace-pre-line' : 'line-clamp-2'
              )}
            >
              {body}
            </span>
          ) : null}
          {time ? (
            <time dateTime={item.createdAt || undefined} className="mt-1 block text-xs text-vn-muted">
              {time}
            </time>
          ) : null}
        </span>
        {!item.read ? (
          <span className="mt-2 flex shrink-0 items-center">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-vn-lacquer" />
            <span className="sr-only">{t('notifications.unread')}</span>
          </span>
        ) : null}
      </button>
    </li>
  );
}

function PanelBody({ notifications, now, lang, t, onSelect }) {
  const { items, status, error, aiStatus, offline, refresh, hasMore } = notifications;
  const groups = groupNotifications(items);
  const headingPrefix = useId();
  return (
    <>
      {aiStatus ? <AiStatusRow aiStatus={aiStatus} now={now} lang={lang} t={t} /> : null}
      {status === 'error' ? (
        <div role="alert" className="mx-3 mt-3 flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
          <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">
            {t('notifications.error')} {translateApiError(t, error)}
          </span>
          <button type="button" onClick={refresh} className="control-pill shrink-0">
            <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" />
            {t('notifications.retry')}
          </button>
        </div>
      ) : null}
      {status === 'loading' && items.length === 0 ? (
        <div role="status" className="space-y-2 p-3">
          <span className="sr-only">{t('notifications.loading')}</span>
          {[0, 1, 2].map((key) => (
            <div key={key} aria-hidden="true" className="flex items-start gap-3 rounded-xl px-3 py-2.5">
              <span className="h-8 w-8 shrink-0 animate-pulse rounded-full bg-vn-paper-2 motion-reduce:animate-none" />
              <span className="flex-1 space-y-2">
                <span className="block h-3 w-2/3 animate-pulse rounded bg-vn-paper-2 motion-reduce:animate-none" />
                <span className="block h-3 w-full animate-pulse rounded bg-vn-paper-2 motion-reduce:animate-none" />
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {status !== 'loading' && items.length === 0 && status !== 'error' ? (
        <div className="flex flex-col items-center px-6 py-10 text-center">
          <BellOff aria-hidden="true" className="h-8 w-8 text-vn-rule" />
          <p className="mt-3 text-sm font-bold text-vn-ink">{t('notifications.empty.title')}</p>
          <p className="mt-1 text-sm text-vn-muted">{t('notifications.empty.body')}</p>
        </div>
      ) : null}
      {groups.map(({ group, items: groupItems }) => {
        const GroupIcon = GROUP_ICONS[group];
        const headingId = `${headingPrefix}-group-${group}`;
        return (
          <section key={group} aria-labelledby={headingId} className="px-1 pt-3">
            <h3
              id={headingId}
              className="flex items-center gap-1.5 px-3 pb-1 text-xs font-bold uppercase tracking-[0.12em] text-vn-muted"
            >
              <GroupIcon aria-hidden="true" className="h-3.5 w-3.5" />
              {t(`notifications.group.${group}`)}
            </h3>
            <ul className="space-y-0.5 px-2">
              {groupItems.map((item) => (
                <NotificationItem key={item.id} item={item} now={now} lang={lang} t={t} onSelect={onSelect} />
              ))}
            </ul>
          </section>
        );
      })}
      {hasMore && items.length > 0 ? (
        <p className="px-4 pb-1 pt-4 text-xs text-vn-muted">{t('notifications.latestOnly', { count: PAGE_SIZE })}</p>
      ) : null}
      {offline ? <p className="px-4 pb-1 pt-4 text-xs text-vn-muted">{t('notifications.offline')}</p> : null}
      <div className="h-3" aria-hidden="true" />
    </>
  );
}

export default function NotificationBell() {
  const { t, lang } = useI18n();
  const notifications = useNotifications();
  const { unreadCount, announcement, markRead, markAllRead } = notifications;
  const navigate = useNavigate();
  const reduced = useReducedMotion();
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState(null);
  const bellRef = useRef(null);
  const panelRef = useRef(null);
  const markAllRef = useRef(null);
  const panelId = useId();
  const titleId = useId();
  const now = useMinuteClock(open);

  const close = useCallback(() => setOpen(false), []);
  const closeAndFocus = useCallback(() => {
    setOpen(false);
    bellRef.current?.focus();
  }, []);

  // Mobile: full-screen dialog with focus trap; it restores focus to the bell on close.
  useFocusTrap({ active: open && isMobile, containerRef: panelRef, onClose: close });

  useEffect(() => {
    if (!open || !isMobile) return undefined;
    const root = document.getElementById('root');
    if (!root || root.inert) return undefined;
    root.inert = true;
    return () => {
      root.inert = false;
      if (document.activeElement === document.body || panelRef.current?.contains(document.activeElement)) {
        bellRef.current?.focus();
      }
    };
  }, [open, isMobile]);

  const positioned = Boolean(anchor);
  useLayoutEffect(() => {
    if (open && !isMobile && positioned) markAllRef.current?.focus();
  }, [open, isMobile, positioned]);

  // Desktop: anchor under the bell and keep the 380px panel inside the viewport.
  useLayoutEffect(() => {
    if (!open || isMobile) return undefined;
    const place = () => {
      const rect = bellRef.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.min(PANEL_WIDTH, window.innerWidth - EDGE_GAP * 2);
      const maxRight = window.innerWidth - width - EDGE_GAP;
      const right = Math.min(Math.max(EDGE_GAP, window.innerWidth - rect.right), maxRight);
      setAnchor({ top: rect.bottom + 8, right, width });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, isMobile]);

  useEffect(() => {
    if (!open || isMobile) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') closeAndFocus();
    };
    const onPointerDown = (event) => {
      if (panelRef.current?.contains(event.target) || bellRef.current?.contains(event.target)) return;
      close();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, isMobile, close, closeAndFocus]);

  const onSelect = useCallback(
    (item) => {
      markRead(item.id);
      if (!item.link) return;
      setOpen(false);
      navigate(item.link);
    },
    [markRead, navigate]
  );

  const badge = formatBadge(unreadCount);
  const bellLabel = unreadCount > 0
    ? t('notifications.bellLabelUnread', { count: badge })
    : t('notifications.bellLabel');
  const liveText = announcement
    ? announcement.count > 1
      ? t('notifications.newMany', { count: announcement.count })
      : t('notifications.newOne', { title: announcement.title })
    : '';

  const motionProps = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.12 } }
    : isMobile
      ? {
          initial: { opacity: 0, y: 24 },
          animate: { opacity: 1, y: 0 },
          exit: { opacity: 0, y: 16 },
          transition: { type: 'spring', stiffness: 420, damping: 36 }
        }
      : {
          initial: { opacity: 0, y: -6, scale: 0.98 },
          animate: { opacity: 1, y: 0, scale: 1 },
          exit: { opacity: 0, y: -4, scale: 0.98 },
          transition: { duration: 0.16, ease: 'easeOut' }
        };

  const header = (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-vn-rule/80 px-4 py-2">
      <div className="min-w-0">
        <h2 id={titleId} className="font-display text-base font-extrabold text-vn-ink">
          {t('notifications.title')}
        </h2>
        <p className="text-xs text-vn-muted">
          {unreadCount > 0
            ? t('notifications.unreadSummary', { count: badge })
            : t('notifications.allRead')}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          ref={markAllRef}
          onClick={unreadCount > 0 ? markAllRead : undefined}
          aria-disabled={unreadCount === 0}
          className="inline-flex min-h-[2.75rem] items-center gap-1.5 rounded-full px-3 text-xs font-bold text-vn-lacquer-deep transition-colors duration-150 ease-out-strong hover:bg-vn-lacquer/10 aria-disabled:cursor-not-allowed aria-disabled:text-vn-muted/60 aria-disabled:hover:bg-transparent"
        >
          <CheckCheck aria-hidden="true" className="h-4 w-4" />
          {t('notifications.markAllRead')}
        </button>
        <button
          type="button"
          onClick={isMobile ? close : closeAndFocus}
          aria-label={t('common.close')}
          className="grid h-11 w-11 place-items-center rounded-full text-vn-muted transition-colors duration-150 ease-out-strong hover:bg-vn-paper-2 hover:text-vn-ink"
        >
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </div>
    </div>
  );

  const panel = (
    <motion.div
      ref={panelRef}
      id={panelId}
      role="dialog"
      aria-modal={isMobile ? 'true' : undefined}
      aria-labelledby={titleId}
      tabIndex={-1}
      onBlur={
        isMobile
          ? undefined
          : (event) => {
              // Desktop disclosure: Tab past the last item closes the panel.
              const next = event.relatedTarget;
              if (!event.currentTarget.contains(next)) close();
            }
      }
      {...motionProps}
      className={cn(
        'flex flex-col overflow-hidden bg-vn-paper-hi outline-none',
        isMobile
          ? 'fixed inset-0 z-[70]'
          : 'fixed z-[60] max-h-[min(70vh,560px)] origin-top-right rounded-2xl border border-vn-rule shadow-soft'
      )}
      style={
        isMobile
          ? {
              paddingTop: 'env(safe-area-inset-top)',
              paddingBottom: 'env(safe-area-inset-bottom)',
              paddingLeft: 'env(safe-area-inset-left)',
              paddingRight: 'env(safe-area-inset-right)'
            }
          : anchor
            ? { top: anchor.top, right: anchor.right, width: anchor.width }
            : { visibility: 'hidden' }
      }
    >
      {header}
      <div data-lenis-prevent className="scrollbar-thin min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <PanelBody notifications={notifications} now={now} lang={lang} t={t} onSelect={onSelect} />
      </div>
    </motion.div>
  );

  return (
    <>
      <button
        ref={bellRef}
        type="button"
        onMouseDown={(event) => { if (open && !isMobile) event.preventDefault(); }}
        onClick={() => setOpen((value) => !value)}
        aria-label={bellLabel}
        title={t('notifications.title')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={cn(
          'relative inline-flex min-h-[44px] min-w-[44px] touch-manipulation select-none items-center justify-center rounded-full border border-vn-rule bg-vn-paper-hi text-vn-ink transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:border-vn-ink-2 active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-vn-lacquer',
          open && 'border-vn-lacquer text-vn-lacquer-deep'
        )}
      >
        <Bell aria-hidden="true" className="h-4 w-4" />
        {badge ? (
          <span
            aria-hidden="true"
            className="absolute -right-1 -top-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-vn-lacquer px-1 text-[10px] font-bold leading-none text-white ring-2 ring-vn-paper-hi"
          >
            {badge}
          </span>
        ) : null}
      </button>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {liveText}
      </p>
      {/* Desktop stays next to the bell in DOM order so Tab moves straight into it;
          mobile is portaled to <body> so the full-screen layer sits above page overlays. */}
      {isMobile && typeof document !== 'undefined'
        ? createPortal(<AnimatePresence>{open ? panel : null}</AnimatePresence>, document.body)
        : <AnimatePresence>{open ? panel : null}</AnimatePresence>}
    </>
  );
}
