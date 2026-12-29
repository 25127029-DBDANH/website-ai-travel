// T-257: visitor feedback. No sign-in, no email. This module is only imported by lazily loaded
// chunks, so nothing here (or in feedbackTranslations.js) weighs on the first page load.
import { API_BASE, API_CREDENTIALS, endBannedSession, isBackendEnabled, readAccountBan } from './api.js';
import { getSessionId, withCsrfHeader } from './auth.js';

export const ISSUE_CODES = ['closed_place', 'wrong_price', 'too_far', 'bad_match', 'slow', 'other'];
export const REUSE_CODES = ['yes', 'maybe', 'no'];
export const COMMENT_MAX = 1000;
export const OTHER_MAX = 300;
// Render Free needs up to about 60 s to wake up; give up a little later than that.
export const FEEDBACK_TIMEOUT_MS = 75_000;

const DRAFT_PREFIX = 'hcmc_feedback:draft:';
const EMPTY_DRAFT = Object.freeze({ rating: null, issues: [], other: '', reuse: null, comment: '' });

function localStore(storage) {
  if (storage) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function draftKey(kind, tripId = null) {
  return `${DRAFT_PREFIX}${kind === 'trip' ? `trip:${tripId}` : 'general'}`;
}

export function normalizeDraft(raw) {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_DRAFT, issues: [] };
  const rating = Number(raw.rating);
  return {
    rating: Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null,
    issues: Array.isArray(raw.issues) ? ISSUE_CODES.filter((code) => raw.issues.includes(code)) : [],
    other: typeof raw.other === 'string' ? raw.other.slice(0, OTHER_MAX) : '',
    reuse: REUSE_CODES.includes(raw.reuse) ? raw.reuse : null,
    comment: typeof raw.comment === 'string' ? raw.comment.slice(0, COMMENT_MAX) : ''
  };
}

/** Nothing to send. Words typed under "Something else" do not count while that box is unticked. */
export function isEmptyDraft(draft) {
  return !draft.rating && draft.issues.length === 0 && !draft.reuse && !draft.comment.trim();
}

export function readDraft(key, storage) {
  try {
    return normalizeDraft(JSON.parse(localStore(storage)?.getItem(key) ?? 'null'));
  } catch {
    return normalizeDraft(null);
  }
}

export function saveDraft(key, draft, storage) {
  try {
    const store = localStore(storage);
    if (isEmptyDraft(draft) && !draft.other) store?.removeItem(key);
    else store?.setItem(key, JSON.stringify(draft));
  } catch {
    // Storage blocked or full: the text still lives in the open form.
  }
}

// Paths can hold a share token or a payment id: keep the page, drop the secret.
export function feedbackPagePath(pathname) {
  return String(pathname || '/')
    .replace(/^\/s\/[^/]+/, '/s/:token')
    .replace(/^\/trip\/[^/]+/, '/trip/:id')
    .replace(/^\/billing\/checkout\/[^/]+/, '/billing/checkout/:id')
    .slice(0, 200);
}

export function buildFeedbackPayload({ kind, tripId = null, draft, pathname, lang }) {
  return {
    kind,
    rating: draft.rating,
    issues: draft.issues,
    // The API refuses this field unless "other" is ticked.
    other_detail: draft.issues.includes('other') ? draft.other.trim() || null : null,
    would_reuse: draft.reuse,
    comment: draft.comment.trim(),
    trip_id: kind === 'trip' ? tripId : null,
    page: feedbackPagePath(pathname),
    lang
  };
}

export class FeedbackError extends Error {
  // reason: 'offline' | 'waking' | 'rate_limited' | 'server'
  constructor(reason, retryAfter = null) {
    super(reason);
    this.name = 'FeedbackError';
    this.reason = reason;
    this.retryAfter = retryAfter;
  }
}

/**
 * Sends one feedback. Rejects only with FeedbackError.
 * An expired session (401), a banned account (403) or a trip that is no longer this visitor's (404)
 * must not cost them their words or force a sign-in, so the same answers go once more as an anonymous guest,
 * without the trip link and without the stale cookie.
 */
export async function submitFeedback(
  payload,
  { fetchImpl = globalThis.fetch, timeoutMs = FEEDBACK_TIMEOUT_MS } = {}
) {
  if (!isBackendEnabled()) throw new FeedbackError('server');
  if (globalThis.navigator?.onLine === false) throw new FeedbackError('offline');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const post = (body, credentials) =>
    fetchImpl(`${API_BASE}/api/v1/feedback`, {
      method: 'POST',
      headers: withCsrfHeader('POST', { 'Content-Type': 'application/json', 'x-session-id': getSessionId() }),
      credentials,
      body: JSON.stringify(body),
      signal: controller.signal
    });

  try {
    let res = await post(payload, API_CREDENTIALS);
    const ban = await readAccountBan(res);
    if (ban) endBannedSession(ban.reason);
    if (ban || res.status === 401 || (res.status === 404 && payload.trip_id)) {
      res = await post({ ...payload, trip_id: null }, 'omit');
    }
    if (res.ok) return await res.json();
    if (res.status === 429) {
      const seconds = Number(res.headers?.get?.('Retry-After'));
      throw new FeedbackError('rate_limited', Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60);
    }
    throw new FeedbackError([502, 503, 504].includes(res.status) ? 'waking' : 'server');
  } catch (error) {
    if (error instanceof FeedbackError) throw error;
    throw new FeedbackError(controller.signal.aborted ? 'waking' : 'offline');
  } finally {
    clearTimeout(timer);
  }
}
