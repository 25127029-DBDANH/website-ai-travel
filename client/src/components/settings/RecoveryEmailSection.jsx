import { CheckCircle2, Eye, EyeOff, Loader2, Mail } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import GoogleSignInButton from '../GoogleSignInButton.jsx';
import { useI18n } from '../../i18n/I18nContext.jsx';
import { api } from '../../lib/api.js';
import { cn } from '../../lib/cn.js';
import { translateApiError } from '../../lib/errors.js';
import { hasGoogleSignIn } from '../../lib/google.js';
import { blockImeEnter } from '../../lib/recoveryCode.js';
import {
  buildAddEmailPayload,
  buildPendingUserPatch,
  buildVerifiedUserPatch,
  resolveEmailErrorFocusField,
  sanitizeVerifyCode,
  validateRecoveryEmailSubmission
} from './recoveryEmailHelpers.js';

export default function RecoveryEmailSection({ user, updateUser, onVerified }) {
  const { t } = useI18n();
  const [emailInput, setEmailInput] = useState(() => user?.pending_email || user?.email || '');
  const [emailPassword, setEmailPassword] = useState('');
  const [showEmailPassword, setShowEmailPassword] = useState(false);
  const [googleReauthEmail, setGoogleReauthEmail] = useState('');
  const [pendingEmail, setPendingEmail] = useState(() => user?.pending_email || '');
  const [emailSending, setEmailSending] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [emailNotice, setEmailNotice] = useState('');
  const [emailCodeSent, setEmailCodeSent] = useState(() => Boolean(user?.pending_email));
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyingEmail, setVerifyingEmail] = useState(false);
  const [verifyError, setVerifyError] = useState('');

  const recoveryEmailRef = useRef(null);
  const emailPasswordRef = useRef(null);
  const verifyCodeRef = useRef(null);
  const focusRafRef = useRef(null);

  const scheduleFocus = (ref) => {
    if (focusRafRef.current !== null) cancelAnimationFrame(focusRafRef.current);
    focusRafRef.current = requestAnimationFrame(() => {
      focusRafRef.current = null;
      ref.current?.focus();
    });
  };

  useEffect(() => {
    return () => {
      if (focusRafRef.current !== null) cancelAnimationFrame(focusRafRef.current);
    };
  }, []);

  useEffect(() => {
    if (user?.email) {
      setEmailInput((current) => current || user.email);
    }
  }, [user?.email]);

  useEffect(() => {
    if (user?.pending_email) {
      setPendingEmail((current) => current || user.pending_email);
      setEmailCodeSent(true);
    }
  }, [user?.pending_email]);

  const activePendingEmail = pendingEmail || user?.pending_email || '';
  const showVerifyForm =
    emailCodeSent || Boolean(activePendingEmail) || Boolean(user?.email && !user?.email_verified);

  const submitAddEmail = async (cleanEmail, { currentPassword, idToken } = {}) => {
    if (emailSending) return;
    setEmailSending(true);
    setEmailError('');
    setVerifyError('');
    setEmailNotice('');
    try {
      const payload = buildAddEmailPayload({
        email: cleanEmail,
        hasPassword: Boolean(user?.has_password),
        currentPassword,
        idToken
      });
      await api.addEmail(payload);
      // Keep user.email untouched until the 6-digit verification code succeeds.
      updateUser(buildPendingUserPatch(cleanEmail));
      setPendingEmail(cleanEmail);
      setEmailPassword('');
      setShowEmailPassword(false);
      setGoogleReauthEmail('');
      setEmailCodeSent(true);
      setVerifyCode('');
      setEmailNotice(t('settings.security.email.codeSent', { email: cleanEmail }));
      scheduleFocus(verifyCodeRef);
    } catch (error) {
      setEmailError(translateApiError(t, error));
      const focusTarget = resolveEmailErrorFocusField(error?.code, Boolean(user?.has_password));
      scheduleFocus(focusTarget === 'password' ? emailPasswordRef : recoveryEmailRef);
    } finally {
      setEmailSending(false);
    }
  };

  const handleAddEmail = async (event) => {
    event.preventDefault();
    if (emailSending) return;
    const validation = validateRecoveryEmailSubmission({
      email: emailInput,
      currentEmail: user?.email,
      emailVerified: Boolean(user?.email_verified),
      hasPassword: Boolean(user?.has_password),
      currentPassword: emailPassword
    });
    if (!validation.ok) {
      setEmailError(t(`error.${validation.code}`));
      scheduleFocus(validation.field === 'password' ? emailPasswordRef : recoveryEmailRef);
      return;
    }

    if (validation.requiresGoogleReauth) {
      setEmailError('');
      setVerifyError('');
      setEmailNotice('');
      setGoogleReauthEmail(validation.email);
      return;
    }

    await submitAddEmail(validation.email, { currentPassword: emailPassword });
  };

  const handleVerifyEmail = async (event) => {
    event.preventDefault();
    if (verifyingEmail) return;
    const cleanCode = sanitizeVerifyCode(verifyCode);
    if (cleanCode.length !== 6) {
      setVerifyError(t('error.AUTH_EMAIL_CODE_INVALID'));
      scheduleFocus(verifyCodeRef);
      return;
    }

    setVerifyingEmail(true);
    setVerifyError('');
    try {
      await api.verifyEmail({ code: cleanCode });
      const patch = buildVerifiedUserPatch({
        pendingEmail: activePendingEmail,
        currentEmail: user?.email
      });
      updateUser(patch);
      if (patch.email) setEmailInput(patch.email);
      setPendingEmail('');
      setEmailCodeSent(false);
      setVerifyCode('');
      setEmailNotice('');
      setGoogleReauthEmail('');
      onVerified?.();
    } catch (error) {
      setVerifyError(translateApiError(t, error));
      scheduleFocus(verifyCodeRef);
    } finally {
      setVerifyingEmail(false);
    }
  };

  return (
    <div className="min-w-0 rounded-xl border border-vn-rule bg-vn-paper p-4 max-[12em]:px-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Mail className="h-4 w-4 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />
          <h3 id="settings-email-heading" className="text-sm font-semibold text-vn-ink">
            {t('settings.security.email.title')}
          </h3>
        </div>
        {user.email ? (
          <span
            className={cn(
              'inline-flex items-center gap-1 rounded-xl px-2.5 py-0.5 text-xs font-semibold',
              user.email_verified ? 'bg-vn-lacquer/15 text-vn-ink-2' : 'bg-amber-100 text-amber-800'
            )}
          >
            {user.email_verified ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : null}
            {user.email_verified
              ? t('settings.security.email.verified')
              : t('settings.security.email.unverified')}
          </span>
        ) : null}
      </div>

      <div className="mt-2.5 grid min-w-0 gap-3">
        <p className="text-sm text-vn-ink-2 [overflow-wrap:anywhere]">
          {user.email ? user.email : t('settings.security.email.none')}
        </p>

        {activePendingEmail ? (
          <p
            role="status"
            aria-live="polite"
            className="rounded-xl border border-amber-300/80 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900 [overflow-wrap:anywhere]"
          >
            {t('settings.security.email.pending', { email: activePendingEmail })}
          </p>
        ) : null}

        <p id="settings-email-hint" className="text-sm leading-relaxed text-vn-ink-2">
          {user.has_password
            ? t('settings.security.email.passwordPrompt')
            : t('settings.security.email.googleHint')}
        </p>

        <form
          aria-labelledby="settings-email-heading"
          onSubmit={handleAddEmail}
          onKeyDown={blockImeEnter}
          className="grid gap-3"
        >
          <div className="grid min-w-0 gap-1.5">
            <label htmlFor="settings-recovery-email" className="label !mb-0">
              {t('settings.security.email.label')}
            </label>
            <input
              id="settings-recovery-email"
              name="email"
              ref={recoveryEmailRef}
              type="email"
              className="input bg-vn-paper-hi"
              value={emailInput}
              onChange={(event) => {
                setEmailInput(event.target.value);
                if (emailError) setEmailError('');
                if (googleReauthEmail) setGoogleReauthEmail('');
              }}
              placeholder={t('settings.security.email.placeholder')}
              autoComplete="email"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint={user.has_password ? 'next' : 'done'}
              maxLength={254}
              aria-invalid={Boolean(emailError) || undefined}
              aria-describedby={
                emailError ? 'settings-email-hint settings-email-error' : 'settings-email-hint'
              }
              required
            />
          </div>

          {user.has_password ? (
            <div className="grid min-w-0 gap-1.5">
              <label htmlFor="settings-email-password" className="label !mb-0">
                {t('settings.password.current')}
              </label>
              <div className="relative">
                <input
                  id="settings-email-password"
                  name="current_password"
                  ref={emailPasswordRef}
                  type={showEmailPassword ? 'text' : 'password'}
                  className="input bg-vn-paper-hi pr-11"
                  value={emailPassword}
                  onChange={(event) => {
                    setEmailPassword(event.target.value);
                    if (emailError) setEmailError('');
                  }}
                  autoComplete="current-password"
                  enterKeyHint="done"
                  maxLength={72}
                  aria-invalid={Boolean(emailError) || undefined}
                  aria-describedby={
                    emailError ? 'settings-email-hint settings-email-error' : 'settings-email-hint'
                  }
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowEmailPassword((prev) => !prev)}
                  aria-label={
                    showEmailPassword ? t('auth.hidePassword') : t('auth.showPassword')
                  }
                  aria-pressed={showEmailPassword}
                  className="touch-target absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-vn-muted transition-colors hover:bg-vn-paper-2 hover:text-vn-ink-2"
                >
                  {showEmailPassword ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="submit"
              disabled={emailSending}
              className="btn-primary !min-h-[44px] !px-4 !py-2.5 text-xs"
            >
              {emailSending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {emailSending
                ? t('settings.security.email.sending')
                : emailCodeSent || activePendingEmail
                  ? t('settings.security.email.resendCode')
                  : t('settings.security.email.sendCode')}
            </button>
          </div>
        </form>

        {!user.has_password && googleReauthEmail ? (
          <div className="grid gap-2.5 rounded-xl border border-vn-rule bg-vn-paper-hi p-3.5 max-[12em]:px-2">
            <p className="text-sm font-medium text-vn-ink-2 [overflow-wrap:anywhere]">
              {t('settings.security.email.googlePrompt', { email: googleReauthEmail })}
            </p>
            {hasGoogleSignIn ? (
              <GoogleSignInButton
                text="signin_with"
                disabled={emailSending}
                onCredential={(credential) =>
                  submitAddEmail(googleReauthEmail, { idToken: credential })
                }
              />
            ) : (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700"
              >
                {t('auth.googleUnavailable')}
              </p>
            )}
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setGoogleReauthEmail('');
                  setEmailError('');
                  scheduleFocus(recoveryEmailRef);
                }}
                disabled={emailSending}
                className="control-pill !min-h-[44px] !px-3.5 !py-1.5 text-xs"
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : null}

        {emailError ? (
          <p
            id="settings-email-error"
            role="alert"
            className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700"
          >
            {emailError}
          </p>
        ) : null}

        {emailNotice ? (
          <p
            role="status"
            aria-live="polite"
            className="rounded-xl bg-vn-lacquer/10 px-3 py-2 text-sm font-medium text-vn-ink [overflow-wrap:anywhere]"
          >
            {emailNotice}
          </p>
        ) : null}

        {showVerifyForm ? (
          <form
            aria-labelledby="settings-email-heading"
            onSubmit={handleVerifyEmail}
            onKeyDown={blockImeEnter}
            className="grid gap-2.5 rounded-xl border border-vn-rule bg-vn-paper-hi p-3.5 max-[12em]:px-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end"
          >
            <div className="grid min-w-0 gap-1.5">
              <label htmlFor="settings-verify-code" className="label !mb-0">
                {t('settings.security.email.codeLabel')}
              </label>
              <input
                id="settings-verify-code"
                name="code"
                ref={verifyCodeRef}
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={12}
                autoComplete="one-time-code"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="done"
                className="input font-semibold tabular-nums tracking-caps"
                value={verifyCode}
                onChange={(event) => {
                  setVerifyCode(sanitizeVerifyCode(event.target.value));
                  if (verifyError) setVerifyError('');
                }}
                aria-invalid={Boolean(verifyError) || undefined}
                aria-describedby={verifyError ? 'settings-verify-error' : undefined}
                placeholder={t('settings.security.email.codePlaceholder')}
                required
              />
            </div>
            <button
              type="submit"
              disabled={verifyingEmail}
              className="btn-primary !min-h-[44px] !px-4 !py-2.5 text-xs"
            >
              {verifyingEmail ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {verifyingEmail
                ? t('settings.security.email.verifying')
                : t('settings.security.email.verify')}
            </button>

            {verifyError ? (
              <p
                id="settings-verify-error"
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700 sm:col-span-2"
              >
                {verifyError}
              </p>
            ) : null}
          </form>
        ) : null}
      </div>
    </div>
  );
}
