export function sanitizeVerifyCode(raw) {
  return String(raw || '')
    .replace(/\D/g, '')
    .slice(0, 6);
}

export function validateRecoveryEmailSubmission({
  email,
  currentEmail,
  emailVerified,
  hasPassword,
  currentPassword
}) {
  const cleanEmail = String(email || '').trim();
  if (!cleanEmail || !cleanEmail.includes('@') || cleanEmail.length > 254) {
    return { ok: false, field: 'email', code: 'AUTH_EMAIL_INVALID' };
  }
  const normalizedCurrent = String(currentEmail || '')
    .trim()
    .toLowerCase();
  if (emailVerified && normalizedCurrent && cleanEmail.toLowerCase() === normalizedCurrent) {
    return { ok: false, field: 'email', code: 'AUTH_EMAIL_UNCHANGED' };
  }
  if (hasPassword && !currentPassword) {
    return { ok: false, field: 'password', code: 'AUTH_PASSWORD_REQUIRED' };
  }
  return {
    ok: true,
    email: cleanEmail,
    requiresGoogleReauth: !hasPassword
  };
}

export function buildAddEmailPayload({ email, hasPassword, currentPassword, idToken }) {
  const cleanEmail = String(email || '').trim();
  if (hasPassword) {
    return { email: cleanEmail, current_password: currentPassword };
  }
  return { email: cleanEmail, id_token: String(idToken || '').trim() };
}

export function buildPendingUserPatch(pendingEmail) {
  const cleanPending = String(pendingEmail || '').trim();
  return { pending_email: cleanPending || null };
}

export function buildVerifiedUserPatch({ pendingEmail, currentEmail }) {
  const nextEmail = String(pendingEmail || currentEmail || '').trim();
  return {
    ...(nextEmail ? { email: nextEmail } : {}),
    pending_email: null,
    email_verified: true
  };
}

export function resolveEmailErrorFocusField(errorCode, hasPassword) {
  if (
    hasPassword &&
    (errorCode === 'AUTH_PASSWORD_INVALID' ||
      errorCode === 'AUTH_PASSWORD_REQUIRED' ||
      errorCode === 'AUTH_REAUTH_REQUIRED')
  ) {
    return 'password';
  }
  return 'email';
}
