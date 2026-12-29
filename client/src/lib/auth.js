const TOKEN_KEY = 'hcmc_auth_token';
const SESSION_KEY = 'saigon_guide_session_id';

let memorySessionId = null;

export function generateUuidV4() {
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.randomUUID === 'function') {
    return cryptoObj.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof cryptoObj?.getRandomValues === 'function') {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function getSessionId() {
  try {
    const storage = globalThis.localStorage;
    if (storage) {
      const existing = storage.getItem(SESSION_KEY);
      if (existing) return existing;
      const created = memorySessionId || generateUuidV4();
      try {
        storage.setItem(SESSION_KEY, created);
      } catch {
        memorySessionId = created;
      }
      return created;
    }
  } catch {
    // Storage unavailable or blocked; fall back to in-memory session ID.
  }
  if (!memorySessionId) {
    memorySessionId = generateUuidV4();
  }
  return memorySessionId;
}

// T-227: the session lives in an httpOnly cookie set by the backend; JavaScript never
// stores the JWT. Two localStorage keys remain:
// - LEGACY_TOKEN_KEY: a token saved by builds before the cookie, read once at start-up to
//   upgrade it into a cookie (POST /auth/session), then removed.
// - SESSION_HINT_KEY: "1" while a cookie session is believed to exist. It carries no secret;
//   it only lets the UI show a loading state (instead of the guest UI) while GET /auth/me
//   answers, and marks a 401 as "session expired" rather than "guest".
const LEGACY_TOKEN_KEY = 'hcmc_auth_token';
const SESSION_HINT_KEY = 'hcmc_session_hint';

export const CSRF_HEADER = 'X-Requested-With';
export const CSRF_HEADER_VALUE = 'saigonguide';
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// The backend rejects cookie-authenticated writes without this header (403 CSRF_REJECTED).
export function withCsrfHeader(method, headers = {}) {
  if (UNSAFE_METHODS.has(String(method || 'GET').toUpperCase())) {
    headers[CSRF_HEADER] = CSRF_HEADER_VALUE;
  }
  return headers;
}

function storage() {
  try {
    return globalThis.window?.localStorage ?? globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readLegacyAuthToken() {
  try {
    return storage()?.getItem(LEGACY_TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

export function clearLegacyAuthToken() {
  try {
    storage()?.removeItem(LEGACY_TOKEN_KEY);
  } catch {
    // Nothing to clean up.
  }
}

export function hasSessionHint() {
  try {
    return storage()?.getItem(SESSION_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSessionHint(active) {
  try {
    if (active) storage()?.setItem(SESSION_HINT_KEY, '1');
    else storage()?.removeItem(SESSION_HINT_KEY);
  } catch {
    // Storage blocked: the cookie still works, only the loading hint is lost.
  }
}
