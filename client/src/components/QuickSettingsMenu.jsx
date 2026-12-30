import {
  Bell,
  ChevronDown,
  Crown,
  ExternalLink,
  Image as ImageIcon,
  Languages,
  LogIn,
  LogOut,
  Map as MapIcon,
  MessageSquareText,
  RotateCcw,
  Settings,
  ShieldCheck,
  UserRound,
  X
} from 'lucide-react';
import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useEntitlements } from '../context/EntitlementsContext.jsx';
import { usePreferences } from '../context/PreferencesContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import {
  calcUsagePercent,
  formatBillingDate,
  formatUsageText,
  getPlanBadgeLabel,
  getPlanDisplayName,
  hasActivePaidSubscription,
  normalizePlanCode
} from '../lib/billing.js';
import { cn } from '../lib/cn.js';
import { openFeedback } from '../lib/feedbackEntry.js';
import {
  formatClockTime,
  MAP_TILE_PROVIDER_OPTIONS,
  PREFERENCE_GROUP_DEFAULTS,
  REMINDER_LEAD_OPTIONS,
  TIME_FORMAT_OPTIONS
} from '../lib/preferences.js';
import LanguageSelect from './LanguageSelect.jsx';

const SETTINGS_GROUPS = [
  { id: 'general', icon: Languages, resettable: true },
  { id: 'homepage', icon: ImageIcon, resettable: true },
  { id: 'notifications', icon: Bell, resettable: true },
  { id: 'map', icon: MapIcon, resettable: true },
  { id: 'billing', icon: Crown, resettable: false },
  { id: 'privacy', icon: ShieldCheck, resettable: false }
];

function SegmentedChoices({ label, hint, options, value, onChange, disabled = false, columns = null }) {
  return (
    <fieldset className="quick-field" disabled={disabled}>
      <legend className="quick-field-label">{label}</legend>
      {hint ? <p className="quick-field-hint">{hint}</p> : null}
      <div
        className={cn(
          'quick-choices',
          columns === 2 && 'quick-choices--cols-2',
          columns === 3 && 'quick-choices--cols-3',
          columns === 4 && 'quick-choices--cols-4'
        )}
      >
        {options.map(([optValue, optLabel]) => (
          <button
            key={String(optValue)}
            type="button"
            disabled={disabled}
            aria-pressed={optValue === value}
            className="quick-choice-btn"
            onClick={() => onChange(optValue)}
          >
            {optLabel}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function SwitchRow({ label, hint, checked, onChange, onLabel, offLabel }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="quick-switch"
      onClick={() => onChange(!checked)}
    >
      <span className="quick-switch-copy">
        <span className="quick-switch-label">{label}</span>
        {hint ? <span className="quick-switch-hint">{hint}</span> : null}
      </span>
      <span className="quick-switch-control" aria-hidden="true">
        <span className="quick-switch-state">{checked ? onLabel : offLabel}</span>
        <span className={cn('quick-switch-track', checked && 'is-on')}>
          <span className="quick-switch-thumb" />
        </span>
      </span>
    </button>
  );
}

function RangeRow({ id, label, value, min, max, step, unit, onChange }) {
  return (
    <div className="quick-range">
      <div className="quick-range-head">
        <label htmlFor={id} className="quick-field-label">
          {label}
        </label>
        <output htmlFor={id} className="quick-range-value">
          {value}
          {unit}
        </output>
      </div>
      <input
        id={id}
        type="range"
        aria-label={label}
        aria-valuetext={`${value}${unit}`}
        value={value}
        min={min}
        max={max}
        step={step}
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
    </div>
  );
}

function isOutsideRect(event, element) {
  if (!element) return false;
  const r = element.getBoundingClientRect();
  return (
    event.clientX < r.left ||
    event.clientX > r.right ||
    event.clientY < r.top ||
    event.clientY > r.bottom
  );
}

const QuickSettingsMenu = forwardRef(function QuickSettingsMenu({ triggerClassName = '' }, ref) {
  const { prefs, update, resetGroup, clear } = usePreferences();
  const { t, lang } = useI18n();
  const { user, loading: authLoading, openAuth, logout } = useAuth();
  const {
    plan,
    plan_name_vi,
    plan_name_en,
    subscription,
    limits,
    usage,
    loading: billingLoading,
    checkoutEnabled
  } = useEntitlements();

  const q = (key, vars) => t('quick.' + key, vars);
  const id = useId();
  const dialog = useRef(null);
  const trigger = useRef(null);
  const returnFocus = useRef(null);
  const pressedOutsideRef = useRef(false);
  const suppressDialogCancelRef = useRef(0);
  const tabRefs = useRef([]);

  const [open, setOpen] = useState(false);
  const [activeGroup, setActiveGroup] = useState('general');
  const [expandedGroups, setExpandedGroups] = useState(() => ({ general: true }));
  const [status, setStatus] = useState('');
  const [resetNotice, setResetNotice] = useState('');
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(max-width: 40em)').matches : false
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia('(max-width: 40em)');
    const onChange = (event) => setIsMobile(event.matches);
    setIsMobile(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const close = () => {
    if (dialog.current?.open) {
      dialog.current.close();
    } else {
      setOpen(false);
    }
  };

  function show(focusBackEl = null) {
    returnFocus.current = focusBackEl || trigger.current;
    setStatus('');
    setResetNotice('');
    if (dialog.current && !dialog.current.open) {
      dialog.current.showModal();
    }
    setOpen(true);
  }

  useImperativeHandle(ref, () => ({ open: show, close }));

  const handleResetGroup = (groupId) => {
    if (!PREFERENCE_GROUP_DEFAULTS[groupId]) return;
    resetGroup(groupId);
    setResetNotice(q('resetDone', { group: q(`group.${groupId}`) }));
  };

  const toggleAccordion = (groupId) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const handleTabKeyDown = (event, index) => {
    let nextIndex = null;
    if (event.key === 'ArrowDown') nextIndex = (index + 1) % SETTINGS_GROUPS.length;
    else if (event.key === 'ArrowUp') nextIndex = (index - 1 + SETTINGS_GROUPS.length) % SETTINGS_GROUPS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = SETTINGS_GROUPS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextGroup = SETTINGS_GROUPS[nextIndex];
    setActiveGroup(nextGroup.id);
    setResetNotice('');
    tabRefs.current[nextIndex]?.focus();
  };

  const isPlusPlan = normalizePlanCode(plan) === 'plus';
  const hasActivePaidPlan = hasActivePaidSubscription({ plan, subscription });
  const showPlanIdentity = checkoutEnabled || hasActivePaidPlan;
  const planBadge = getPlanBadgeLabel(plan, lang);
  const planName = getPlanDisplayName(plan, lang, { plan_name_vi, plan_name_en });
  const aiUsed = usage?.ai_trips_per_month ?? 0;
  const aiLimit = limits?.ai_trips_per_month ?? null;
  const aiQuotaText = formatUsageText(aiUsed, aiLimit, t('billing.unlimited'));
  const aiUsagePercent = calcUsagePercent(aiUsed, aiLimit);

  const getGroupLabel = (groupId) =>
    groupId === 'billing' && !showPlanIdentity ? q('group.account') : q(`group.${groupId}`);
  const getGroupDesc = (groupId) =>
    groupId === 'billing' && !showPlanIdentity ? q('group.accountDesc') : q(`group.${groupId}Desc`);
  const getGroupIcon = (group) =>
    group.id === 'billing' && !showPlanIdentity ? UserRound : group.icon;

  const renderGroupContent = (groupId) => {
    switch (groupId) {
      case 'general':
        return (
          <div className="quick-group-fields">
            <div className="quick-field">
              <span id={`${id}-lang-label`} className="quick-field-label">
                {q('language')}
              </span>
              <LanguageSelect
                variant="field"
                labelId={`${id}-lang-label`}
                onEscapeClose={() => {
                  suppressDialogCancelRef.current = performance.now();
                }}
              />
            </div>
            <SegmentedChoices
              label={q('timeFormat')}
              hint={q('timeFormatHint', { sample: formatClockTime('08:30 - 14:30', prefs.timeFormat) })}
              value={prefs.timeFormat}
              columns={2}
              options={TIME_FORMAT_OPTIONS.map((key) => [key, q(`timeFormat.${key}`)])}
              onChange={(timeFormat) => update({ timeFormat })}
            />
          </div>
        );

      case 'homepage':
        return (
          <div className="quick-group-fields">
            <RangeRow
              id={`${id}-bg-opacity`}
              label={q('opacity')}
              value={prefs.landingBgOpacity}
              min={40}
              max={100}
              step={5}
              unit="%"
              onChange={(landingBgOpacity) => update({ landingBgOpacity })}
            />
            <RangeRow
              id={`${id}-bg-blur`}
              label={q('blur')}
              value={prefs.landingBgBlur}
              min={0}
              max={12}
              step={1}
              unit="px"
              onChange={(landingBgBlur) => update({ landingBgBlur })}
            />
            <SwitchRow
              label={q('marquee')}
              hint={q('marqueeHint')}
              checked={prefs.landingMarquee}
              onLabel={q('on')}
              offLabel={q('off')}
              onChange={(landingMarquee) => update({ landingMarquee })}
            />
            <SwitchRow
              label={q('heroAutoRotate')}
              hint={q('heroAutoRotateHint')}
              checked={prefs.landingHeroAutoRotate}
              onLabel={q('on')}
              offLabel={q('off')}
              onChange={(landingHeroAutoRotate) => update({ landingHeroAutoRotate })}
            />
          </div>
        );

      case 'notifications':
        return (
          <div className="quick-group-fields">
            <SwitchRow
              label={q('reminders')}
              hint={q('remindersHint')}
              checked={prefs.tripReminders}
              onLabel={q('on')}
              offLabel={q('off')}
              onChange={(tripReminders) => update({ tripReminders })}
            />
            <SegmentedChoices
              label={q('reminderLead')}
              hint={!prefs.tripReminders ? q('reminderLeadDisabledHint') : undefined}
              value={prefs.reminderLeadMinutes}
              disabled={!prefs.tripReminders}
              columns={3}
              options={REMINDER_LEAD_OPTIONS.map((mins) => [mins, q(`reminderLead.${mins}`)])}
              onChange={(reminderLeadMinutes) => update({ reminderLeadMinutes })}
            />
            <SwitchRow
              label={q('arrival')}
              hint={q('arrivalHint')}
              checked={prefs.arrivalCheckDefault}
              onLabel={q('on')}
              offLabel={q('off')}
              onChange={(arrivalCheckDefault) => update({ arrivalCheckDefault })}
            />
          </div>
        );

      case 'map':
        return (
          <div className="quick-group-fields">
            <fieldset className="quick-field">
              <legend className="quick-field-label">{q('mapProvider')}</legend>
              <div className="quick-provider-grid">
                {MAP_TILE_PROVIDER_OPTIONS.map((providerId) => {
                  const selected = prefs.mapTileProvider === providerId;
                  return (
                    <button
                      key={providerId}
                      type="button"
                      aria-pressed={selected}
                      className="quick-provider-btn"
                      onClick={() => update({ mapTileProvider: providerId })}
                    >
                      <span className="quick-provider-name">{q(`mapProvider.${providerId}`)}</span>
                      <span className="quick-provider-desc">{q(`mapProvider.${providerId}Desc`)}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>
          </div>
        );

      case 'billing':
        return (
          <div className="quick-group-fields">
            <div className="quick-billing-card">
              <div className="quick-billing-top">
                <div className="quick-billing-identity">
                  <span className="quick-billing-avatar" aria-hidden="true">
                    <UserRound size={18} />
                  </span>
                  <div className="quick-billing-user">
                    <p className="quick-billing-name">
                      {!authLoading && user ? user.display_name || user.username : q('guestAccount')}
                    </p>
                    <p className="quick-billing-sub">
                      {!authLoading && user
                        ? user.email || `@${user.username}`
                        : showPlanIdentity
                          ? q('guestHint')
                          : q('guestHintFree')}
                    </p>
                  </div>
                </div>
                {showPlanIdentity ? (
                  <span className={cn('quick-plan-badge', isPlusPlan && 'is-plus')}>
                    {planBadge}
                  </span>
                ) : null}
              </div>

              <div className="quick-billing-quota">
                <div className="quick-billing-quota-row">
                  {showPlanIdentity ? (
                    <>
                      <span className="quick-billing-quota-label">
                        {q('planLabel')}: <strong>{planName}</strong>
                      </span>
                      <span className="quick-billing-quota-num">
                        {billingLoading ? q('quotaLoading') : `${q('aiQuotaLabel')}: ${aiQuotaText}`}
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="quick-billing-quota-label">{q('aiQuotaLabel')}</span>
                      <span className="quick-billing-quota-num">
                        {billingLoading ? q('quotaLoading') : aiQuotaText}
                      </span>
                    </>
                  )}
                </div>
                {hasActivePaidPlan && subscription?.expires_at ? (
                  <p className="quick-billing-sub">
                    {t('billing.settings.expiresAt', {
                      date: formatBillingDate(subscription.expires_at, lang)
                    })}
                  </p>
                ) : null}
                {aiLimit !== null ? (
                  <div className="quick-meter-track" aria-hidden="true">
                    <div
                      className="quick-meter-fill"
                      style={{ transform: `scaleX(${aiUsagePercent / 100})` }}
                    />
                  </div>
                ) : null}
              </div>
            </div>

            <div className="quick-action-list">
              {checkoutEnabled ? (
                <Link to="/pricing" onClick={close} className="quick-action-link">
                  <span>{q('viewPlans')}</span>
                  <ExternalLink size={16} aria-hidden="true" />
                </Link>
              ) : null}
              <Link to="/settings" onClick={close} className="quick-action-link">
                <span>{q('account')}</span>
                <ExternalLink size={16} aria-hidden="true" />
              </Link>
              {!authLoading && user?.is_admin ? (
                <Link to="/admin" onClick={close} className="quick-action-link">
                  <span>{t('nav.admin')}</span>
                  <ExternalLink size={16} aria-hidden="true" />
                </Link>
              ) : null}
              {!authLoading && user ? (
                <button
                  type="button"
                  className="quick-action-btn"
                  onClick={() => {
                    logout();
                    close();
                  }}
                >
                  <LogOut size={16} aria-hidden="true" />
                  <span>{t('auth.signOut')}</span>
                </button>
              ) : !authLoading ? (
                <button
                  type="button"
                  className="quick-action-btn quick-action-btn--primary"
                  onClick={() => {
                    close();
                    openAuth('login');
                  }}
                >
                  <LogIn size={16} aria-hidden="true" />
                  <span>{t('auth.signIn')}</span>
                </button>
              ) : null}
            </div>
          </div>
        );

      case 'privacy':
        return (
          <div className="quick-group-fields">
            <p className="quick-privacy-note">{q('privacyNote')}</p>
            <p className="quick-privacy-note">{q('privacyCookies')}</p>
            <div className="quick-privacy-actions">
              {status === 'confirm' ? (
                <div className="quick-choices quick-choices--cols-2">
                  <button
                    type="button"
                    className="quick-choice-btn"
                    onClick={() => setStatus('')}
                  >
                    {q('cancel')}
                  </button>
                  <button
                    type="button"
                    className="quick-danger-btn"
                    onClick={() => setStatus(clear() ? 'cleared' : 'failed')}
                  >
                    {q('confirm')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="quick-danger-outline-btn"
                  onClick={() => setStatus('confirm')}
                >
                  {q('clear')}
                </button>
              )}
            </div>
            <p role="status" aria-live="polite" className="quick-status">
              {['cleared', 'failed'].includes(status) ? q(status) : ''}
            </p>
          </div>
        );

      default:
        return null;
    }
  };

  const activeGroupMeta = SETTINGS_GROUPS.find((item) => item.id === activeGroup) || SETTINGS_GROUPS[0];
  const ActiveIcon = getGroupIcon(activeGroupMeta);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={cn('quick-trigger', triggerClassName)}
        aria-label={q('title')}
        title={q('title')}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => show()}
      >
        <Settings size={18} aria-hidden="true" />
      </button>

      <dialog
        id={id}
        ref={dialog}
        aria-labelledby={id + '-title'}
        className="quick-dialog"
        data-lenis-prevent
        {...{ closedby: 'any' }}
        onCancel={(event) => {
          if (performance.now() - suppressDialogCancelRef.current < 120) {
            event.preventDefault();
            suppressDialogCancelRef.current = 0;
          }
        }}
        onClose={() => {
          setOpen(false);
          const target = returnFocus.current || trigger.current;
          returnFocus.current = null;
          target?.focus();
        }}
        onPointerDown={(event) => {
          pressedOutsideRef.current = event.target === dialog.current && isOutsideRect(event, dialog.current);
        }}
        onClick={(event) => {
          if (typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype) return;
          if (event.target !== dialog.current) return;
          if (pressedOutsideRef.current && isOutsideRect(event, dialog.current)) {
            close();
          }
          pressedOutsideRef.current = false;
        }}
      >
        <div className="quick-dialog-handle" aria-hidden="true" />

        <header className="quick-dialog-header">
          <div className="quick-dialog-heading">
            <h2 id={id + '-title'}>{q('title')}</h2>
          </div>
          <button
            type="button"
            className="quick-close-btn"
            aria-label={q('close')}
            onClick={close}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        {isMobile ? (
          <div className="quick-mobile-body" data-lenis-prevent>
            {SETTINGS_GROUPS.map((group) => {
              const Icon = getGroupIcon(group);
              const isExpanded = Boolean(expandedGroups[group.id]);
              const triggerId = `${id}-acc-${group.id}`;
              const panelId = `${id}-acc-panel-${group.id}`;
              return (
                <section key={group.id} className="quick-accordion-item">
                  <h3 className="quick-accordion-heading">
                    <button
                      type="button"
                      id={triggerId}
                      aria-expanded={isExpanded}
                      aria-controls={panelId}
                      className={cn('quick-accordion-trigger', isExpanded && 'is-open')}
                      onClick={() => toggleAccordion(group.id)}
                    >
                      <span className="quick-accordion-title-wrap">
                        <Icon size={17} className="quick-nav-icon" aria-hidden="true" />
                        <span className="quick-accordion-title">{getGroupLabel(group.id)}</span>
                      </span>
                      <ChevronDown
                        size={17}
                        aria-hidden="true"
                        className={cn('quick-accordion-chevron', isExpanded && 'is-open')}
                      />
                    </button>
                  </h3>

                  <div id={panelId} role="region" aria-labelledby={triggerId} hidden={!isExpanded} className="quick-accordion-panel">
                    <p className="quick-panel-desc">{getGroupDesc(group.id)}</p>
                    {renderGroupContent(group.id)}
                    {group.resettable ? (
                      <div className="quick-mobile-reset-row">
                        <button
                          type="button"
                          className="quick-reset-btn"
                          onClick={() => handleResetGroup(group.id)}
                        >
                          <RotateCcw size={14} aria-hidden="true" />
                          <span>{q('reset')}</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                </section>
              );
            })}
            <p role="status" aria-live="polite" className="quick-status quick-reset-status">
              {resetNotice}
            </p>
          </div>
        ) : (
          <div className="quick-desktop-body">
            <div
              role="tablist"
              aria-orientation="vertical"
              aria-label={q('groupsLabel')}
              className="quick-sidebar"
              data-lenis-prevent
            >
              {SETTINGS_GROUPS.map((group, index) => {
                const Icon = getGroupIcon(group);
                const isSelected = activeGroup === group.id;
                return (
                  <button
                    key={group.id}
                    ref={(el) => {
                      tabRefs.current[index] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`${id}-tab-${group.id}`}
                    aria-selected={isSelected}
                    aria-controls={`${id}-panel-${group.id}`}
                    tabIndex={isSelected ? 0 : -1}
                    className={cn('quick-tab-btn', isSelected && 'is-active')}
                    onClick={() => {
                      setActiveGroup(group.id);
                      setResetNotice('');
                    }}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                  >
                    <Icon size={17} className="quick-nav-icon" aria-hidden="true" />
                    <span className="quick-tab-label">{getGroupLabel(group.id)}</span>
                  </button>
                );
              })}
            </div>

            <div
              role="tabpanel"
              id={`${id}-panel-${activeGroupMeta.id}`}
              aria-labelledby={`${id}-tab-${activeGroupMeta.id}`}
              className="quick-panel"
              data-lenis-prevent
            >
              <div className="quick-panel-header">
                <div className="quick-panel-title-group">
                  <h3 className="quick-panel-title">
                    <ActiveIcon size={18} className="quick-panel-icon" aria-hidden="true" />
                    <span>{getGroupLabel(activeGroupMeta.id)}</span>
                  </h3>
                  <p className="quick-panel-desc">{getGroupDesc(activeGroupMeta.id)}</p>
                </div>
                {activeGroupMeta.resettable ? (
                  <button
                    type="button"
                    className="quick-reset-btn"
                    onClick={() => handleResetGroup(activeGroupMeta.id)}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    <span>{q('reset')}</span>
                  </button>
                ) : null}
              </div>

              {renderGroupContent(activeGroupMeta.id)}

              {activeGroupMeta.resettable ? (
                <p role="status" aria-live="polite" className="quick-status quick-reset-status">
                  {resetNotice}
                </p>
              ) : null}
            </div>
          </div>
        )}
        <div className="quick-dialog-footer">
          <button
            type="button"
            className="quick-action-btn"
            aria-haspopup="dialog"
            onClick={() => {
              const target = returnFocus.current || trigger.current;
              close();
              openFeedback(target);
            }}
          >
            <MessageSquareText size={16} aria-hidden="true" />
            <span>{t('feedback.open')}</span>
          </button>
        </div>
      </dialog>
    </>
  );
});

export default QuickSettingsMenu;
