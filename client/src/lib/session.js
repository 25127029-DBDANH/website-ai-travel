import { clearLegacyAuthToken, hasSessionHint, readLegacyAuthToken } from './auth.js';

// HTTP answers that settle what a stored pre-cookie token is worth: spent either way.
const DEFINITIVE_UPGRADE_STATUSES = new Set([401, 403]);

/**
 * Work out who is signed in when the app opens (T-227).
 * 1. A token saved by an older build is exchanged once for the session cookie
 *    (POST /auth/session). Success, 401 or 403 removes it; a network or server error
 *    keeps it for the next visit.
 * 2. Otherwise GET /auth/me answers from the cookie: 401 means guest.
 * A browser that never signed in (no old token, no session hint) skips the request: the
 * answer would always be 401, and Chrome logs every 401 as a console error on each visit.
 * Resolves the user, or null for a guest. Rejects only when /auth/me fails for another
 * reason (offline, 5xx), so the caller can keep its current state.
 */
export async function restoreSession(client) {
  const legacyToken = readLegacyAuthToken();
  if (legacyToken) {
    try {
      const data = await client.upgradeSession(legacyToken);
      clearLegacyAuthToken();
      if (data?.user) return data.user;
    } catch (err) {
      if (DEFINITIVE_UPGRADE_STATUSES.has(err?.status)) clearLegacyAuthToken();
    }
  }
  if (!legacyToken && !hasSessionHint()) return null;
  try {
    const data = await client.getMe();
    return data?.user || null;
  } catch (err) {
    if (err?.status === 401) return null;
    throw err;
  }
}
