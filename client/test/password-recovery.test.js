import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

globalThis.localStorage = createMemoryStorage();

const {
  normalizeRecoveryCode,
  formatRecoveryCode,
  isValidRecoveryCode,
  generateMockRecoveryCode,
  passwordsMatch,
  validatePasswordResetForm,
  isImeComposing,
  blockImeEnter,
  buildRecoveryCodeFileContent,
  buildRecoveryCodeFilename,
} = await import('../src/lib/recoveryCode.js');
const { api, ApiError, setUseBackend } = await import('../src/lib/api.js');
const { translateApiError } = await import('../src/lib/errors.js');
const { interpolateTranslation, loadLocaleDictionary } = await import('../src/i18n/localeTag.js');
const { translations } = await import('../src/i18n/translations.js');
const {
  buildAddEmailPayload,
  buildPendingUserPatch,
  buildVerifiedUserPatch,
  resolveEmailErrorFocusField,
  sanitizeVerifyCode,
  validateRecoveryEmailSubmission,
} = await import('../src/components/settings/recoveryEmailHelpers.js');

function withMockEnv(run) {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  const storage = createMemoryStorage();
  const events = [];

  globalThis.localStorage = storage;
  globalThis.window = {
    localStorage: storage,
    dispatchEvent: (event) => {
      events.push(event.type);
      return true;
    },
  };

  return Promise.resolve()
    .then(() => run({ storage, events }))
    .finally(() => {
      globalThis.fetch = originalFetch;
      if (originalWindow === undefined) {
        delete globalThis.window;
      } else {
        globalThis.window = originalWindow;
      }
      setUseBackend(null);
    });
}

test('recoveryCode: normalize, format while typing, and Crockford Base32 validation', () => {
  assert.equal(normalizeRecoveryCode(' abcd-1234-efgh '), 'ABCD1234EFGH');
  assert.equal(normalizeRecoveryCode('a1b2 - c3d4 - e5f6'), 'A1B2C3D4E5F6');

  assert.equal(formatRecoveryCode('abcd'), 'ABCD');
  assert.equal(formatRecoveryCode('abcd1'), 'ABCD-1');
  assert.equal(formatRecoveryCode('abcd1234efgh'), 'ABCD-1234-EFGH');
  assert.equal(formatRecoveryCode('ab-cd 1234 efgh999'), 'ABCD-1234-EFGH');

  // Valid Crockford Base32 (no I, L, O, U)
  assert.equal(isValidRecoveryCode('ABCD-2345-EFGH'), true);
  assert.equal(isValidRecoveryCode('abcd2345efgh'), true);

  // Invalid length or excluded letters I, L, O, U
  assert.equal(isValidRecoveryCode('ABCD-2345-EFG'), false);
  assert.equal(isValidRecoveryCode('IBCD-2345-EFGH'), false);
  assert.equal(isValidRecoveryCode('LBCD-2345-EFGH'), false);
  assert.equal(isValidRecoveryCode('OBCD-2345-EFGH'), false);
  assert.equal(isValidRecoveryCode('UBCD-2345-EFGH'), false);

  const mockCode = generateMockRecoveryCode();
  assert.match(mockCode, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(isValidRecoveryCode(mockCode), true);

  const txt = buildRecoveryCodeFileContent(mockCode, 'traveler_1');
  assert.ok(txt.includes(mockCode));
  assert.ok(txt.includes('traveler_1'));

  assert.equal(buildRecoveryCodeFilename('traveler_1'), 'saigon-guide-recovery-code-traveler_1.txt');
  assert.equal(buildRecoveryCodeFilename(''), 'saigon-guide-recovery-code.txt');
  assert.equal(buildRecoveryCodeFilename('Nguyễn @#!'), 'saigon-guide-recovery-code-Nguyn.txt');
  assert.equal(buildRecoveryCodeFilename('🎉✨'), 'saigon-guide-recovery-code.txt');

  // Pasted codes with extra whitespace/newlines still normalize & format cleanly
  assert.equal(formatRecoveryCode('  abcd - 2345 - efgh \n'), 'ABCD-2345-EFGH');
});

test('recoveryCode: IME Enter guard ignores composing events and keyCode 229', () => {
  let prevented = 0;
  const preventDefault = () => {
    prevented += 1;
  };

  assert.equal(isImeComposing({ isComposing: true }), true);
  assert.equal(isImeComposing({ keyCode: 229 }), true);
  assert.equal(isImeComposing({ nativeEvent: { isComposing: true } }), true);
  assert.equal(isImeComposing({ isComposing: false, keyCode: 13 }), false);

  blockImeEnter({ key: 'Enter', isComposing: true, preventDefault });
  blockImeEnter({ key: 'Enter', keyCode: 229, preventDefault });
  assert.equal(prevented, 2);

  blockImeEnter({ key: 'Enter', isComposing: false, keyCode: 13, preventDefault });
  assert.equal(prevented, 2);
});

test('validatePasswordResetForm & passwordsMatch check equality and password policy', () => {
  assert.equal(passwordsMatch('saigon2026', 'saigon2026'), true);
  assert.equal(passwordsMatch('saigon2026', 'saigon2027'), false);
  assert.equal(passwordsMatch('', ''), false);

  assert.deepEqual(
    validatePasswordResetForm({ newPassword: 'saigon2026', confirmPassword: 'saigon2026', username: 'hung_qa' }),
    { valid: true, field: null, code: null }
  );

  assert.deepEqual(
    validatePasswordResetForm({ newPassword: 'saigon2026', confirmPassword: 'different1', username: 'hung_qa' }),
    { valid: false, field: 'confirmPassword', code: 'PASSWORD_MISMATCH' }
  );

  assert.deepEqual(
    validatePasswordResetForm({ newPassword: 'short1', confirmPassword: 'short1' }),
    { valid: false, field: 'newPassword', code: 'AUTH_PASSWORD_TOO_SHORT' }
  );

  assert.deepEqual(
    validatePasswordResetForm({ newPassword: 'my_hung_qa123', confirmPassword: 'my_hung_qa123', username: 'hung_qa' }),
    { valid: false, field: 'newPassword', code: 'AUTH_PASSWORD_CONTAINS_USERNAME' }
  );
});

test('api password recovery endpoints call exact contract URLs and bodies', async () => {
  await withMockEnv(async ({ storage }) => {
    setUseBackend(true);
    storage.setItem('hcmc_session_hint', '1');

    const calls = [];
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/api/v1/auth/config')) {
        return { ok: true, status: 200, json: async () => ({ email_recovery_enabled: true }) };
      }
      if (url.endsWith('/api/v1/auth/reset-password/recovery-code')) {
        return { ok: true, status: 200, json: async () => ({ success: true, recovery_code: 'ABCD-2345-EFGH' }) };
      }
      if (url.endsWith('/api/v1/auth/recovery-code')) {
        return { ok: true, status: 200, json: async () => ({ recovery_code: 'WXYZ-6789-ABCD' }) };
      }
      if (url.endsWith('/api/v1/auth/email')) {
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      if (url.endsWith('/api/v1/auth/email/verify')) {
        return { ok: true, status: 200, json: async () => ({ email_verified: true }) };
      }
      if (url.endsWith('/api/v1/auth/forgot-password')) {
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      if (url.endsWith('/api/v1/auth/reset-password')) {
        return { ok: true, status: 200, json: async () => ({ success: true }) };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const cfg = await api.getAuthConfig();
    assert.deepEqual(cfg, { email_recovery_enabled: true });

    const resetCodeRes = await api.resetWithRecoveryCode({
      username: 'hung_qa',
      recovery_code: 'AAAA-BBBB-CCCC',
      new_password: 'newPassword1',
    });
    assert.equal(resetCodeRes.success, true);
    assert.equal(resetCodeRes.recovery_code, 'ABCD-2345-EFGH');

    const regenRes = await api.regenerateRecoveryCode({ current_password: 'oldPassword1' });
    assert.equal(regenRes.recovery_code, 'WXYZ-6789-ABCD');

    const addEmailRes = await api.addEmail({ email: 'u@example.com', current_password: 'oldPassword1' });
    assert.equal(addEmailRes.success, true);

    const verifyRes = await api.verifyEmail({ code: '123456' });
    assert.equal(verifyRes.email_verified, true);

    const forgotRes = await api.forgotPassword({ email: 'u@example.com' });
    assert.equal(forgotRes.success, true);

    const resetPwRes = await api.resetPassword({ token: 'tok-xyz', new_password: 'newPassword1' });
    assert.equal(resetPwRes.success, true);

    assert.equal(calls.length, 7);

    assert.ok(calls[0].url.endsWith('/api/v1/auth/config'));
    assert.equal(calls[0].options.method, 'GET');

    assert.ok(calls[1].url.endsWith('/api/v1/auth/reset-password/recovery-code'));
    assert.equal(calls[1].options.method, 'POST');
    assert.deepEqual(JSON.parse(calls[1].options.body), {
      username: 'hung_qa',
      recovery_code: 'AAAA-BBBB-CCCC',
      new_password: 'newPassword1',
    });

    assert.ok(calls[2].url.endsWith('/api/v1/auth/recovery-code'));
    assert.equal(calls[2].options.method, 'POST');
    assert.equal(calls[2].options.headers['X-Requested-With'], 'saigonguide');
    assert.deepEqual(JSON.parse(calls[2].options.body), { current_password: 'oldPassword1' });

    assert.ok(calls[3].url.endsWith('/api/v1/auth/email'));
    assert.equal(calls[3].options.method, 'POST');
    assert.equal(calls[3].options.headers['X-Requested-With'], 'saigonguide');
    assert.deepEqual(JSON.parse(calls[3].options.body), {
      email: 'u@example.com',
      current_password: 'oldPassword1',
    });

    assert.ok(calls[4].url.endsWith('/api/v1/auth/email/verify'));
    assert.equal(calls[4].options.method, 'POST');
    assert.equal(calls[4].options.headers['X-Requested-With'], 'saigonguide');
    // T-227: no request carries the JWT; the browser sends the httpOnly cookie.
    for (const call of calls) {
      assert.equal('Authorization' in (call.options.headers || {}), false, call.url);
    }
    assert.equal(calls[0].options.headers['X-Requested-With'], undefined, 'reads stay header-free');
    assert.deepEqual(JSON.parse(calls[4].options.body), { code: '123456' });

    assert.ok(calls[5].url.endsWith('/api/v1/auth/forgot-password'));
    assert.equal(calls[5].options.method, 'POST');
    assert.deepEqual(JSON.parse(calls[5].options.body), { email: 'u@example.com' });

    assert.ok(calls[6].url.endsWith('/api/v1/auth/reset-password'));
    assert.equal(calls[6].options.method, 'POST');
    assert.deepEqual(JSON.parse(calls[6].options.body), {
      token: 'tok-xyz',
      new_password: 'newPassword1',
    });
  });
});

test('api handles 404 gracefully when backend endpoints are not deployed yet', async () => {
  await withMockEnv(async () => {
    setUseBackend(true);
    globalThis.fetch = async () => ({
      ok: false,
      status: 404,
      json: async () => ({ detail: 'Not Found' }),
    });

    const cfg = await api.getAuthConfig();
    assert.deepEqual(cfg, { email_recovery_enabled: false });

    await assert.rejects(
      () => api.forgotPassword({ email: 'a@b.com' }),
      (err) => err instanceof ApiError && err.code === 'RECOVERY_UNAVAILABLE' && err.status === 404
    );

    await assert.rejects(
      () => api.resetWithRecoveryCode({ username: 'u', recovery_code: 'ABCD-2345-EFGH', new_password: 'newPassword1' }),
      (err) => err instanceof ApiError && err.code === 'RECOVERY_UNAVAILABLE' && err.status === 404
    );
  });
});

test('api.changePassword never stores the rotated JWT: the backend rotates the cookie (T-227)', async () => {
  await withMockEnv(async ({ storage }) => {
    setUseBackend(true);
    storage.setItem('hcmc_session_hint', '1');

    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true, token: 'rotated-jwt-token' }),
    });

    const res = await api.changePassword({
      current_password: 'oldPassword1',
      new_password: 'newPassword1',
    });

    assert.equal(res.token, 'rotated-jwt-token');
    assert.equal(storage.getItem('hcmc_auth_token'), null);
    assert.equal(storage.getItem('hcmc_session_hint'), '1');
  });
});

test('api mock mode returns sensible recovery defaults when backend is disabled', async () => {
  await withMockEnv(async () => {
    setUseBackend(false);
    const cfg = await api.getAuthConfig();
    assert.deepEqual(cfg, { email_recovery_enabled: false });

    const reg = await api.register({ username: 'mock_user', password: 'Password123' });
    assert.equal(isValidRecoveryCode(reg.recovery_code), true);

    const regen = await api.regenerateRecoveryCode({ current_password: 'Password123' });
    assert.equal(isValidRecoveryCode(regen.recovery_code), true);
  });
});

test('api.addEmail forwards current_password or id_token cleanly and omits empty proof fields', async () => {
  await withMockEnv(async ({ storage }) => {
    setUseBackend(true);
    storage.setItem('hcmc_session_hint', '1');

    const sentBodies = [];
    globalThis.fetch = async (url, options = {}) => {
      assert.ok(url.endsWith('/api/v1/auth/email'));
      sentBodies.push(JSON.parse(options.body));
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };

    // Preserves leading/trailing spaces in passwords per NIST 800-63B
    await api.addEmail({ email: 'u@example.com', current_password: ' pass word ' });
    assert.deepEqual(sentBodies[0], { email: 'u@example.com', current_password: ' pass word ' });
    assert.equal('id_token' in sentBodies[0], false);

    // Trims Google ID token and omits current_password
    await api.addEmail({ email: 'u@example.com', id_token: '  google-jwt-123  ' });
    assert.deepEqual(sentBodies[1], { email: 'u@example.com', id_token: 'google-jwt-123' });
    assert.equal('current_password' in sentBodies[1], false);

    // Empty/whitespace proof fields are omitted rather than sent
    await api.addEmail({ email: 'u@example.com' });
    await api.addEmail({ email: 'u@example.com', current_password: '' });
    await api.addEmail({ email: 'u@example.com', id_token: '   ' });
    assert.deepEqual(sentBodies[2], { email: 'u@example.com' });
    assert.deepEqual(sentBodies[3], { email: 'u@example.com' });
    assert.deepEqual(sentBodies[4], { email: 'u@example.com' });

    // Providing both proofs rejects locally before calling fetch
    let fetchCountBefore = sentBodies.length;
    await assert.rejects(
      () => api.addEmail({ email: 'u@example.com', current_password: 'pw', id_token: 'tok' }),
      (err) => err instanceof ApiError && err.code === 'AUTH_REAUTH_REQUIRED' && err.status === 401
    );
    assert.equal(sentBodies.length, fetchCountBefore);
  });
});

test('request keeps the session on 401 AUTH_REAUTH_REQUIRED but ends it on 401 AUTH_TOKEN_EXPIRED', async () => {
  await withMockEnv(async ({ storage, events }) => {
    setUseBackend(true);
    storage.setItem('hcmc_session_hint', '1');

    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'AUTH_REAUTH_REQUIRED' }),
    });

    await assert.rejects(
      () => api.addEmail({ email: 'u@example.com' }),
      (err) => err instanceof ApiError && err.code === 'AUTH_REAUTH_REQUIRED' && err.status === 401
    );
    assert.equal(storage.getItem('hcmc_session_hint'), '1');
    assert.deepEqual(events, []);

    globalThis.fetch = async () => ({
      ok: false,
      status: 401,
      json: async () => ({ detail: 'AUTH_TOKEN_EXPIRED' }),
    });

    await assert.rejects(
      () => api.getMe(),
      (err) => err instanceof ApiError && err.code === 'AUTH_TOKEN_EXPIRED' && err.status === 401
    );
    assert.equal(storage.getItem('hcmc_session_hint'), null);
    assert.deepEqual(events, ['hcmc-auth-expired']);
  });
});

test('api.addEmail and api.verifyEmail keep old email active until verification in mock mode', async () => {
  await withMockEnv(async () => {
    setUseBackend(false);
    await api.register({ username: 'mock_email_user', password: 'Password123' });

    await assert.rejects(
      () => api.addEmail({ email: 'first@example.com' }),
      (err) => err instanceof ApiError && err.code === 'AUTH_REAUTH_REQUIRED' && err.status === 401
    );

    const pendingRes = await api.addEmail({
      email: 'first@example.com',
      current_password: 'Password123',
    });
    assert.deepEqual(pendingRes, { success: true, pending_email: 'first@example.com' });

    let me = await api.getMe();
    assert.equal(me.user.pending_email, 'first@example.com');
    assert.equal(me.user.email ?? null, null);
    assert.equal(me.user.email_verified, false);

    const verifiedFirst = await api.verifyEmail({ code: '123456' });
    assert.equal(verifiedFirst.email_verified, true);

    me = await api.getMe();
    assert.equal(me.user.email, 'first@example.com');
    assert.equal(me.user.pending_email, null);
    assert.equal(me.user.email_verified, true);

    // Changing to a second email keeps first@example.com active until verifyEmail succeeds
    await api.addEmail({
      email: 'second@example.com',
      id_token: 'google-id-token-demo',
    });
    me = await api.getMe();
    assert.equal(me.user.email, 'first@example.com');
    assert.equal(me.user.pending_email, 'second@example.com');

    await api.verifyEmail({ code: '654321' });
    me = await api.getMe();
    assert.equal(me.user.email, 'second@example.com');
    assert.equal(me.user.pending_email, null);
    assert.equal(me.user.email_verified, true);
  });
});

test('i18n: all password recovery error codes translate in both vi and en', () => {
  const codes = [
    'AUTH_RECOVERY_INVALID',
    'AUTH_RESET_TOKEN_INVALID',
    'AUTH_EMAIL_CODE_INVALID',
    'AUTH_EMAIL_INVALID',
    'EMAIL_DISABLED',
    'AUTH_RATE_LIMITED',
    'RECOVERY_UNAVAILABLE',
    'PASSWORD_MISMATCH',
  ];

  for (const lang of ['vi', 'en']) {
    const t = (key) => translations[lang][key] ?? key;
    for (const code of codes) {
      const msg = translateApiError(t, new ApiError(code, code, 400));
      assert.equal(msg, translations[lang][`error.${code}`], `Missing ${lang} translation for ${code}`);
      assert.notEqual(msg, translations[lang]['error.default']);
    }
  }
});

test('App.jsx declares /forgot-password and /reset-password routes', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const appSource = fs.readFileSync(path.resolve(__dirname, '../src/App.jsx'), 'utf8');

  assert.match(appSource, /path=["']\/forgot-password["']/);
  assert.match(appSource, /path=["']\/reset-password["']/);
  assert.match(appSource, /ForgotPasswordPage/);
  assert.match(appSource, /ResetPasswordPage/);
});

test('FE review gate regressions: paste-safe maxLength, ARIA tabpanel, copy timer cleanup', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const forgotSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/ForgotPasswordPage.jsx'), 'utf8');
  const settingsSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/SettingsPage.jsx'), 'utf8');
  const panelSrc = fs.readFileSync(path.resolve(__dirname, '../src/components/RecoveryCodePanel.jsx'), 'utf8');

  // Recovery code and 6-digit OTP inputs must not truncate pasted whitespace before onChange cleans it
  assert.doesNotMatch(forgotSrc, /maxLength=\{14\}/);
  assert.doesNotMatch(settingsSrc, /maxLength=\{6\}/);

  // ForgotPasswordPage tablist exposes ARIA tabpanel + aria-controls + arrow navigation
  assert.match(forgotSrc, /role=\{emailRecoveryEnabled \? 'tabpanel' : undefined\}/);
  assert.match(forgotSrc, /aria-controls="forgot-panel-recovery"/);
  assert.match(forgotSrc, /ArrowLeft/);

  // RecoveryCodePanel cleans up copy timeout and rAF on repeat clicks / unmount
  assert.match(panelSrc, /clearTimeout\(copyTimerRef\.current\)/);
  assert.match(panelSrc, /cancelAnimationFrame\(rafId\)/);
  assert.match(panelSrc, /role="status"/);
});

test('recoveryEmailHelpers enforces reauth and keeps active email untouched until verified', () => {
  // Invalid email
  assert.deepEqual(
    validateRecoveryEmailSubmission({
      email: 'not-an-email',
      currentEmail: 'old@example.com',
      emailVerified: true,
      hasPassword: true,
      currentPassword: 'Password123',
    }),
    { ok: false, field: 'email', code: 'AUTH_EMAIL_INVALID' }
  );

  // Unchanged verified email rejected; unverified same email still allowed to resend
  assert.deepEqual(
    validateRecoveryEmailSubmission({
      email: ' OLD@EXAMPLE.COM ',
      currentEmail: 'old@example.com',
      emailVerified: true,
      hasPassword: true,
      currentPassword: 'Password123',
    }),
    { ok: false, field: 'email', code: 'AUTH_EMAIL_UNCHANGED' }
  );
  assert.deepEqual(
    validateRecoveryEmailSubmission({
      email: 'old@example.com',
      currentEmail: 'old@example.com',
      emailVerified: false,
      hasPassword: true,
      currentPassword: 'Password123',
    }),
    { ok: true, email: 'old@example.com', requiresGoogleReauth: false }
  );

  // Password user must enter current_password
  assert.deepEqual(
    validateRecoveryEmailSubmission({
      email: 'new@example.com',
      currentEmail: 'old@example.com',
      emailVerified: true,
      hasPassword: true,
      currentPassword: '',
    }),
    { ok: false, field: 'password', code: 'AUTH_PASSWORD_REQUIRED' }
  );

  // Google-only user triggers Google reauth step without needing a password
  assert.deepEqual(
    validateRecoveryEmailSubmission({
      email: 'new-google@example.com',
      currentEmail: 'g@example.com',
      emailVerified: true,
      hasPassword: false,
      currentPassword: '',
    }),
    { ok: true, email: 'new-google@example.com', requiresGoogleReauth: true }
  );

  // Payload builders include only the appropriate proof
  assert.deepEqual(
    buildAddEmailPayload({
      email: ' new@example.com ',
      hasPassword: true,
      currentPassword: ' keep spaces ',
      idToken: 'ignored',
    }),
    { email: 'new@example.com', current_password: ' keep spaces ' }
  );
  assert.deepEqual(
    buildAddEmailPayload({
      email: ' new@example.com ',
      hasPassword: false,
      currentPassword: 'ignored',
      idToken: '  google-id-token-1  ',
    }),
    { email: 'new@example.com', id_token: 'google-id-token-1' }
  );

  // Pending patch must NEVER overwrite email or email_verified before verification completes
  const pendingPatch = buildPendingUserPatch('new@example.com');
  assert.deepEqual(pendingPatch, { pending_email: 'new@example.com' });
  assert.equal('email' in pendingPatch, false);
  assert.equal('email_verified' in pendingPatch, false);

  // Verified patch promotes pending_email and clears pending_email
  assert.deepEqual(
    buildVerifiedUserPatch({ pendingEmail: 'new@example.com', currentEmail: 'old@example.com' }),
    { email: 'new@example.com', pending_email: null, email_verified: true }
  );
  assert.deepEqual(
    buildVerifiedUserPatch({ pendingEmail: '', currentEmail: 'old@example.com' }),
    { email: 'old@example.com', pending_email: null, email_verified: true }
  );

  assert.equal(resolveEmailErrorFocusField('AUTH_PASSWORD_INVALID', true), 'password');
  assert.equal(resolveEmailErrorFocusField('AUTH_EMAIL_TAKEN', true), 'email');
  assert.equal(resolveEmailErrorFocusField('AUTH_GOOGLE_INVALID', false), 'email');
  assert.equal(sanitizeVerifyCode(' 12-34 5678 '), '123456');
});

test('Settings RecoveryEmailSection wires reauth, pending banner, and deferred email promotion', async () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const settingsSrc = fs.readFileSync(path.resolve(__dirname, '../src/pages/SettingsPage.jsx'), 'utf8');
  const sectionSrc = fs.readFileSync(
    path.resolve(__dirname, '../src/components/settings/RecoveryEmailSection.jsx'),
    'utf8'
  );

  assert.match(settingsSrc, /<RecoveryEmailSection/);
  assert.doesNotMatch(settingsSrc, /updateUser\(\{\s*email:\s*cleanEmail,\s*email_verified:\s*false\s*\}\)/);

  // Reauth inputs & Google GIS flow
  assert.match(sectionSrc, /id="settings-email-password"/);
  assert.match(sectionSrc, /autoComplete="current-password"/);
  assert.match(sectionSrc, /<GoogleSignInButton/);
  assert.match(sectionSrc, /buildAddEmailPayload/);
  assert.match(sectionSrc, /api\.addEmail\(payload\)/);

  // Pending email banner and deferred user.email update
  assert.match(sectionSrc, /t\('settings\.security\.email\.pending',\s*\{\s*email:\s*activePendingEmail\s*\}\)/);
  assert.match(sectionSrc, /updateUser\(buildPendingUserPatch\(cleanEmail\)\)/);
  assert.match(sectionSrc, /buildVerifiedUserPatch/);
  assert.doesNotMatch(sectionSrc, /maxLength=\{6\}/);
  assert.match(sectionSrc, /cancelAnimationFrame\(focusRafRef\.current\)/);
  assert.equal(sectionSrc.includes('transition-all'), false);
  assert.equal(/\b(?:slate|brand)-/.test(sectionSrc), false);

  // All 5 locales contain the new recovery email + reauth error keys
  const dicts = {
    vi: translations.vi,
    en: translations.en,
    zh: await loadLocaleDictionary('zh'),
    ko: await loadLocaleDictionary('ko'),
    ja: await loadLocaleDictionary('ja'),
  };
  const requiredKeys = [
    'settings.security.email.pending',
    'settings.security.email.passwordPrompt',
    'settings.security.email.googleHint',
    'settings.security.email.googlePrompt',
    'error.AUTH_REAUTH_REQUIRED',
    'error.AUTH_EMAIL_UNCHANGED',
  ];
  for (const [lang, dict] of Object.entries(dicts)) {
    for (const key of requiredKeys) {
      assert.equal(typeof dict[key], 'string', `Missing ${lang} translation for ${key}`);
      assert.ok(dict[key].trim().length > 0, `Empty ${lang} translation for ${key}`);
    }
    const pendingRendered = interpolateTranslation(dict['settings.security.email.pending'], {
      email: 'next@example.com',
    });
    assert.ok(pendingRendered.includes('next@example.com'), `${lang} pending key must interpolate {email}`);
    assert.equal(pendingRendered.includes('{email}'), false);
  }
});
