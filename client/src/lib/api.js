// Data layer & API Gateway with rich HCMC catalog, detailed time slots, contingency scenarios,
// Google Calendar sync, and VITE_USE_BACKEND toggle between FastAPI Backend (Khang/Lam/Đạt) and Mock Data.
// Authors: Diệp Bảo Danh (API Gateway Lead), Đỗ Nguyễn An Khang (Auth & Trip CRUD), Lê Hữu Lam (Gemini AI), Ngô Tấn Đạt (Places)
import { getInitialLanguage, matchNavigatorLanguage } from '../i18n/localeTag.js';
import { normalizeAvailability } from './activityKinds.js';
import { mockDistrictPlaces, mockMealItinerary } from './mockMealItinerary.js';
import snapshot from './catalogSnapshot.json' with { type: 'json' };
import { getSessionId, hasSessionHint, setSessionHint, withCsrfHeader } from './auth.js';
import { getActiveOfflineScope, syncOfflineAuthUser, wipeOfflineUserSession } from './offlineScope.js';
import {
  DEFAULT_PLANS,
  PLAN_LIMIT_EVENT,
  clonePlansResponse,
  defaultFreeEntitlements,
  generateIdempotencyKey,
  normalizePlanLimitError
} from './billing.js';
import {
  applyRushSchedule, effectiveLegFare, estimateLocalLegTransit, finalizeLegTransit, legArrivesInRush,
  resolveHcmcPoint, toCatalogReplacement, unshiftRushSchedule
} from './itineraryAdaptive.js';
import { pickRandomUniquePhotos, selectMarqueePhotos, shuffle } from './marqueePhotos.js';
import { normalizeDescriptionI18n, placeDescription } from './placeDescription.js';
import { namesMatch } from './placeDetail.js';
import { generateMockRecoveryCode } from './recoveryCode.js';
import { swapExcludeIds } from './swapOptions.js';
import {
  AUTO_WALK_MAX_KM,
  carsNeededForGroup,
  estimateBrandFares,
  haversineKm,
  estimateRoadDistanceKm,
  recalculateDayTransits,
  resolvePointCoords,
  WALK_THRESHOLD_KM
} from './transitPricing.js';

// T-227: the browser calls the API on its own origin. Vercel proxies /api/* to Render
// (client/vercel.json) and Vite proxies it in dev/preview (vite.config.js), so the httpOnly
// session cookie is first-party. VITE_API_BASE is ignored on purpose: the Vercel project still
// holds the old Render URL there, and honouring it would bring back cross-site requests that
// Safari strips cookies from. Only VITE_API_ORIGIN, an explicit absolute http(s) URL, points the
// client at another origin (local tools); that origin must allow credentialed CORS.
export function resolveApiBase(env = {}) {
  const raw = String(env?.VITE_API_ORIGIN ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.origin;
  } catch {
    // Not an absolute URL: stay same-origin.
  }
  return '';
}

const API_ORIGIN = resolveApiBase({ VITE_API_ORIGIN: import.meta.env?.VITE_API_ORIGIN });
export const API_BASE = API_ORIGIN;
const AI_API_BASE = `${API_ORIGIN}/api/v1`;
// Same-origin requests carry the cookie by default; a cross-origin override must opt in.
export const API_CREDENTIALS = API_ORIGIN ? 'include' : 'same-origin';

// ---------------------------------------------------------------------------
// VITE_USE_BACKEND Gateway Toggle (Issue #11)
// - Default: true (calls FastAPI endpoints of Khang, Lam, Đạt)
// - When VITE_USE_BACKEND=false: uses local Mock Data so UI never fails offline
// ---------------------------------------------------------------------------
const RAW_USE_BACKEND = String(import.meta.env?.VITE_USE_BACKEND ?? 'true').trim().toLowerCase();
export const USE_BACKEND = RAW_USE_BACKEND !== 'false' && RAW_USE_BACKEND !== '0';

let runtimeUseBackendOverride = null;

export function setUseBackend(enabled) {
  runtimeUseBackendOverride = typeof enabled === 'boolean' ? enabled : null;
}

export function isBackendEnabled() {
  if (typeof runtimeUseBackendOverride === 'boolean') return runtimeUseBackendOverride;
  return USE_BACKEND;
}

// Render Free sleeps after 15 idle minutes and needs 30-50 s to boot. Ping the API once
// when the visitor starts the trip form, so the boot overlaps with typing (T-221). A plain
// GET without headers, and failures are ignored. T-227: only /api/* is proxied to Render, so
// the ping uses the cheap /api/v1/auth/config instead of the root /health.
let backendWarmRequested = false;
export function warmBackend(fetchImpl = globalThis.fetch) {
  if (backendWarmRequested || !isBackendEnabled() || typeof fetchImpl !== 'function') return false;
  backendWarmRequested = true;
  Promise.resolve()
    .then(() => fetchImpl(`${API_BASE}/api/v1/auth/config`, { cache: 'no-store', credentials: API_CREDENTIALS }))
    .catch(() => {});
  return true;
}

export class ApiError extends Error {
  constructor(message, code = 'LOCAL_DATA', status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// T-263: a banned account. While its cookie exists, every endpoint that reads the session
// (public ones included) answers 403 AUTH_ACCOUNT_BANNED. The cookie is httpOnly, so only
// POST /auth/logout can end that; afterwards the same visitor continues as a guest.
// ---------------------------------------------------------------------------
export const ACCOUNT_BANNED_EVENT = 'hcmc-account-banned';
// Written and removed at once: the storage event tells other open tabs.
export const ACCOUNT_BANNED_KEY = 'hcmc_account_banned';
const ACCOUNT_BANNED_CODE = 'AUTH_ACCOUNT_BANNED';
const BANNED_LOGOUT_TIMEOUT_MS = 15_000;
// These check the credentials in the request, not the cookie: a ban here is a refused sign-in.
const CREDENTIAL_PATHS = new Set([
  '/api/v1/auth/login',
  '/api/v1/auth/google',
  '/api/v1/auth/reset-password',
  '/api/v1/auth/reset-password/recovery-code'
]);

let bannedCleanup = null;
let bannedAnnounced = false;
// Counts cleared cookies, so a late 403 sent with the old cookie cannot sign out a newer session.
let bannedEpoch = 0;

function announceBan(reason) {
  if (bannedAnnounced) return;
  bannedAnnounced = true;
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  if (typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(ACCOUNT_BANNED_EVENT, { detail: { reason } }));
  }
  try {
    window.localStorage.setItem(ACCOUNT_BANNED_KEY, JSON.stringify({ reason }));
    window.localStorage.removeItem(ACCOUNT_BANNED_KEY);
  } catch {
    // Storage blocked: other tabs find out with their next request.
  }
}

async function clearBannedCookie() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BANNED_LOGOUT_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}/api/v1/auth/logout`, {
      method: 'POST',
      headers: withCsrfHeader('POST'),
      credentials: API_CREDENTIALS,
      signal: controller.signal
    });
    if (!res.ok) return false;
    bannedEpoch += 1;
    bannedAnnounced = false;
    setSessionHint(false);
    return true;
  } catch {
    // Offline: the session hint stays, so the next request or visit tries again.
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Tells the UI once and clears the cookie once, however many requests failed together. Never rejects. */
export function endBannedSession(reason = null) {
  announceBan(reason);
  wipeOfflineUserSession().catch(() => {});
  if (!bannedCleanup) {
    bannedCleanup = clearBannedCookie().finally(() => {
      bannedCleanup = null;
    });
  }
  return bannedCleanup;
}

/** Resolves { reason } when this response says the account is banned, without consuming its body. */
export async function readAccountBan(res) {
  if (res?.status !== 403) return null;
  try {
    const data = await (typeof res.clone === 'function' ? res.clone() : res).json();
    if (data?.detail !== ACCOUNT_BANNED_CODE) return null;
    return { reason: typeof data.ban_reason === 'string' && data.ban_reason.trim() ? data.ban_reason.trim() : null };
  } catch {
    return null;
  }
}

/**
 * Runs a request that carries the session cookie. When the account turns out to be banned, ends
 * the session and, for reads, asks once more as a guest. Writes are not repeated: the visitor
 * should first learn that they are no longer signed in.
 */
async function fetchWithSession(send, { retryAsGuest = false } = {}) {
  if (bannedCleanup) await bannedCleanup;
  const epoch = bannedEpoch;
  const res = await send();
  const ban = await readAccountBan(res);
  if (!ban) return res;
  const cleared = epoch !== bannedEpoch || (await endBannedSession(ban.reason));
  return cleared && retryAsGuest ? send() : res;
}

export function parseErrorDetail(detail, fallbackMessage = 'Request failed', fallbackCode = 'default') {
  if (typeof detail === 'string' && detail.trim()) {
    return { message: detail, code: detail };
  }
  if (Array.isArray(detail)) {
    const messages = detail
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (!entry || typeof entry !== 'object') return String(entry || '');
        const msg = entry.msg || entry.message || '';
        const locParts = Array.isArray(entry.loc)
          ? entry.loc.filter((part) => part !== 'body')
          : [];
        const field = locParts.length ? String(locParts[locParts.length - 1]) : '';
        if (field && msg) return `${field}: ${msg}`;
        return msg || JSON.stringify(entry);
      })
      .filter(Boolean);
    return {
      message: messages.join('; ') || fallbackMessage,
      code: 'VALIDATION_ERROR'
    };
  }
  if (detail && typeof detail === 'object') {
    const msg = detail.message || detail.detail;
    return {
      message: typeof msg === 'string' && msg.trim() ? msg : JSON.stringify(detail),
      code: detail.code || fallbackCode
    };
  }
  return { message: fallbackMessage, code: fallbackCode };
}

function createPlanLimitApiError(payload) {
  const planLimit = normalizePlanLimitError(payload);
  if (!planLimit) return null;
  const err = new ApiError('Plan limit reached', 'PLAN_LIMIT_REACHED', 402);
  err.planLimit = planLimit;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    const EventCtor = typeof CustomEvent === 'function' ? CustomEvent : null;
    if (EventCtor) {
      window.dispatchEvent(new EventCtor(PLAN_LIMIT_EVENT, { detail: planLimit }));
    }
  }
  return err;
}

function createAbortError() {
  const err = new ApiError('Request aborted', 'REQUEST_ABORTED', 0);
  err.name = 'AbortError';
  return err;
}

export function isAbortError(error) {
  return error?.name === 'AbortError' || error?.code === 'REQUEST_ABORTED';
}

async function postAiRequest(path, payload, { signal } = {}) {
  if (signal?.aborted) throw createAbortError();
  let response;
  try {
    const headers = withCsrfHeader('POST', {
      'Content-Type': 'application/json',
      'x-session-id': getSessionId()
    });
    const language = matchNavigatorLanguage(globalThis.document?.documentElement?.lang) ?? getInitialLanguage();
    const fetchOptions = {
      method: 'POST',
      headers,
      credentials: API_CREDENTIALS,
      body: JSON.stringify({ ...payload, language })
    };
    if (signal) fetchOptions.signal = signal;
    response = await fetchWithSession(() => fetch(`${AI_API_BASE}${path}`, fetchOptions));
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      throw createAbortError();
    }
    throw new ApiError('Không thể kết nối máy chủ AI. Hãy kiểm tra backend đang chạy.', 'AI_UNAVAILABLE', 0);
  }

  if (signal?.aborted) throw createAbortError();
  let result = {};
  try {
    result = await response.json();
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      throw createAbortError();
    }
    result = {};
  }
  if (signal?.aborted) throw createAbortError();
  if (!response.ok) {
    if (response.status === 402) {
      const planErr = createPlanLimitApiError(result);
      if (planErr) throw planErr;
    }
    const parsed = parseErrorDetail(result.detail, 'Yêu cầu AI không thành công.', 'AI_REQUEST_FAILED');
    let code = 'AI_REQUEST_FAILED';
    if (parsed.code === 'VALIDATION_ERROR') code = 'VALIDATION_ERROR';
    else if (response.status === 429) code = 'AI_RATE_LIMITED';
    else if (response.status === 408 || response.status === 504) code = 'AI_SERVICE_TIMEOUT';
    else if (response.status === 502 || response.status === 503) code = 'AI_UNAVAILABLE';
    // T-216: giữ mã nghiệp vụ của 404 (SWAP_NO_ALTERNATIVES, NOT_FOUND) để giao diện báo đúng.
    else if (response.status === 404 && /^[A-Z][A-Z0-9_]{2,63}$/.test(parsed.code)) code = parsed.code;
    else if (parsed.code === ACCOUNT_BANNED_CODE) code = parsed.code;
    throw new ApiError(parsed.message, code, response.status);
  }
  return result;
}

// ---------------------------------------------------------------------------
// HTTP helper — calls real backend with JWT auth
// ---------------------------------------------------------------------------
export async function request(method, path, body, optionsOrHeaders = null) {
  let signal;
  let extraHeaders = null;
  if (optionsOrHeaders && typeof optionsOrHeaders === 'object') {
    if ('signal' in optionsOrHeaders || 'headers' in optionsOrHeaders) {
      const { signal: optSignal, headers: optHeaders, ...restHeaders } = optionsOrHeaders;
      signal = optSignal;
      const merged = {};
      if (optHeaders && typeof optHeaders === 'object') {
        Object.assign(merged, optHeaders);
      }
      if (Object.keys(restHeaders).length > 0) {
        Object.assign(merged, restHeaders);
      }
      if (Object.keys(merged).length > 0) {
        extraHeaders = merged;
      }
    } else {
      extraHeaders = optionsOrHeaders;
    }
  }
  if (signal?.aborted) throw createAbortError();
  // Content-Type only when there is a JSON body: on a GET it makes the request
  // "non-simple" and costs a CORS preflight (OPTIONS) on every read (T-214 #3).
  // Writes add X-Requested-With (the backend's CSRF check for cookie sessions); reads stay
  // header-free. The session itself travels in the httpOnly cookie, never in a header.
  const headers = withCsrfHeader(method, body != null ? { 'Content-Type': 'application/json' } : {});
  if (
    path.startsWith('/api/v1/trips') ||
    path.startsWith('/api/v1/auth/') ||
    path.startsWith('/api/v1/notifications') ||
    path.startsWith('/api/v1/billing')
  ) {
    headers['x-session-id'] = getSessionId();
  }
  if (extraHeaders && typeof extraHeaders === 'object') {
    Object.assign(headers, extraHeaders);
  }

  let res;
  try {
    const fetchOptions = {
      method,
      headers,
      credentials: API_CREDENTIALS,
      body: body != null ? JSON.stringify(body) : undefined,
    };
    if (signal) fetchOptions.signal = signal;
    const send = () => fetch(`${API_BASE}${path}`, fetchOptions);
    if (CREDENTIAL_PATHS.has(path)) {
      if (bannedCleanup) await bannedCleanup;
      res = await send();
      if (res.ok) bannedAnnounced = false;
    } else {
      res = await fetchWithSession(send, { retryAsGuest: method === 'GET' });
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      throw createAbortError();
    }
    throw new ApiError('Network error', 'NETWORK_ERROR', 0);
  }

  if (signal?.aborted) throw createAbortError();

  if (res.status === 401) {
    const data = await res.json().catch(() => ({}));
    // The cookie is invisible to JS: the session hint tells "signed-in session ended" from "guest".
    const hadSession = hasSessionHint();
    const fallbackAuthCode = hadSession ? 'AUTH_TOKEN_EXPIRED' : 'AUTH_REQUIRED';
    const parsed = parseErrorDetail(data.detail, 'Unauthorized', fallbackAuthCode);
    if (hadSession && parsed.code !== 'AUTH_REAUTH_REQUIRED') {
      setSessionHint(false);
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new Event('hcmc-auth-expired'));
      }
    }
    throw new ApiError(parsed.message, parsed.code, 401);
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 402) {
      const planErr = createPlanLimitApiError(data);
      if (planErr) throw planErr;
    }
    const parsed = parseErrorDetail(data.detail, 'Request failed', 'default');
    const failure = new ApiError(parsed.message, parsed.code, res.status);
    if (parsed.code === ACCOUNT_BANNED_CODE) failure.banReason = data.ban_reason || null;
    throw failure;
  }

  if (res.status === 204) return null;

  let data;
  try {
    data = await res.json();
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      throw createAbortError();
    }
    throw err;
  }
  if (signal?.aborted) throw createAbortError();
  return data;
}

async function requestRecovery(method, path, body) {
  try {
    return await request(method, path, body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      throw new ApiError('Recovery endpoint is not available yet', 'RECOVERY_UNAVAILABLE', 404);
    }
    if (err instanceof ApiError && err.status === 429 && (!err.code || err.code === 'default')) {
      throw new ApiError(err.message, 'AUTH_RATE_LIMITED', 429);
    }
    throw err;
  }
}

const STORAGE_KEY = 'saigon-guide-local-data-v2';
const photo = (name) => `/images/${name}`;

export const PLACES = [
  // --- QUẬN 1 (15 ĐỊA ĐIỂM) ---
  {
    place_id: 'p-dinh-doc-lap',
    place_name: 'Dinh Độc Lập',
    category: 'sightseeing',
    description: 'Di tích lịch sử kiến trúc đặc sắc giữa lòng Sài Gòn, biểu tượng của ngày thống nhất đất nước.',
    address: '135 Nam Kỳ Khởi Nghĩa, Phường Bến Thành, Quận 1',
    district: 'Quận 1',
    latitude: 10.7770,
    longitude: 106.6953,
    estimated_cost: 65000,
    photo_url: photo('independence-palace.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    // Giờ chính thức (dinhdoclap.gov.vn, tra 01/12/2026), khớp places_catalog.json.
    opening_hours: ['07:00 - 18:00'],
    suggested_duration: 105
  },
  {
    place_id: 'p-bao-tang-my-thuat',
    place_name: 'Bảo tàng Mỹ thuật TP.HCM',
    category: 'sightseeing',
    description: 'Tòa dinh thự Pháp cổ tuyệt đẹp với hành lang gạch hoa kiều diễm, trưng bày hàng nghìn cổ vật quý.',
    address: '97A Phó Đức Chính, Phường Nguyễn Thái Bình, Quận 1',
    district: 'Quận 1',
    latitude: 10.7698,
    longitude: 106.6995,
    estimated_cost: 30000,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    opening_hours: ['08:00 - 17:00'],
    suggested_duration: 90
  },
  {
    place_id: 'p-buu-dien-tt',
    place_name: 'Bưu điện Trung tâm Sài Gòn',
    category: 'sightseeing',
    description: 'Kiệt tác kiến trúc thời Pháp thuộc của kiến trúc sư Gustave Eiffel với vòm trần nguy nga.',
    address: '02 Công xã Paris, Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.7798,
    longitude: 106.6998,
    estimated_cost: 0,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['07:30 - 18:00'],
    suggested_duration: 45
  },
  {
    place_id: 'p-nha-tho-duc-ba',
    place_name: 'Nhà thờ Đức Bà Sài Gòn',
    category: 'sightseeing',
    description: 'Công trình kiến trúc Gothic & Roman cổ kính, kiệt tác gạch ngói Marseille giữa quảng trường Paris.',
    address: '01 Công trường Công xã Paris, Phường Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.7798,
    longitude: 106.6990,
    estimated_cost: 0,
    photo_url: photo('notre-dame.jpg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['Tham quan bên ngoài 24/7'],
    suggested_duration: 45
  },
  {
    place_id: 'p-pho-di-bo-nguyen-hue',
    place_name: 'Phố đi bộ Nguyễn Huệ',
    category: 'sightseeing',
    description: 'Quảng trường đi bộ sầm uất ngắm nhạc nước lung linh, tòa nhà UBND thành phố và đường chân trời Bitexco.',
    address: 'Đường Nguyễn Huệ, Phường Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.7745,
    longitude: 106.7035,
    estimated_cost: 0,
    photo_url: photo('nguyen_hue_walking_street.jpeg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['Mở cửa cả ngày 24/7'],
    suggested_duration: 60
  },
  {
    place_id: 'p-cho-ben-thanh',
    place_name: 'Chợ Bến Thành',
    category: 'shopping',
    description: 'Biểu tượng lịch sử văn hóa hơn 100 năm, nơi mua sắm đặc sản, quà lưu niệm và trải nghiệm nét giao thương nhộn nhịp.',
    address: 'Đường Lê Lợi, Phường Bến Thành, Quận 1',
    district: 'Quận 1',
    latitude: 10.7725,
    longitude: 106.6980,
    estimated_cost: 100000,
    photo_url: photo('ben_thanh.jpeg'),
    editorial_score: 4.4,
    is_indoor: true,
    opening_hours: ['06:00 - 18:00'],
    suggested_duration: 90
  },
  {
    place_id: 'p-saigon-centre-mall',
    place_name: 'TTTM Saigon Centre / Takashimaya',
    category: 'shopping',
    description: 'Tổ hợp mua sắm, ẩm thực và cafe máy lạnh hiện đại bậc nhất trung tâm Sài Gòn.',
    address: '65 Lê Lợi, Phường Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.7733,
    longitude: 106.7010,
    estimated_cost: 80000,
    photo_url: photo('ben_thanh.jpeg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['09:30 - 22:00'],
    suggested_duration: 90
  },
  {
    place_id: 'p-ben-bach-dang',
    place_name: 'Công viên Bến Bạch Đằng & Ga Tàu Thủy',
    category: 'sightseeing',
    description: 'Tuyến công viên ven sông thoáng đãng ngắm bến tàu Saigon Waterbus và tòa tháp tài chính.',
    address: 'Tôn Đức Thắng, Phường Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.7738,
    longitude: 106.7067,
    estimated_cost: 15000,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['06:00 - 23:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-nha-hat-thanh-pho',
    place_name: 'Nhà hát Lớn Thành phố (Saigon Opera House)',
    category: 'sightseeing',
    description: 'Công trình kiến trúc Flamboyant Pháp cổ kính khánh thành năm 1900, điểm check-in lịch lãm.',
    address: '07 Công trường Lam Sơn, Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.7766,
    longitude: 106.7032,
    estimated_cost: 0,
    photo_url: photo('independence-palace.jpg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['Tham quan mặt tiền 24/7'],
    suggested_duration: 40
  },
  {
    place_id: 'p-cafe-saigon',
    place_name: 'Cà phê Sài Gòn xưa Tôn Thất Đạm',
    category: 'cafe',
    description: 'Không gian hoài niệm giữa chung cư cổ, nhâm nhi ly cà phê sữa đá đậm đà và ngắm nhìn dòng người qua lại.',
    address: '14 Tôn Thất Đạm, Phường Nguyễn Thái Bình, Quận 1',
    district: 'Quận 1',
    latitude: 10.7736,
    longitude: 106.7042,
    estimated_cost: 55000,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.5,
    is_indoor: true,
    opening_hours: ['07:00 - 22:30'],
    suggested_duration: 60
  },
  {
    place_id: 'p-banh-mi-viet',
    place_name: 'Bánh Mì Huỳnh Hoa & Ẩm thực Lê Thị Riêng',
    category: 'food',
    description: 'Ổ bánh mì đầy ắp pate béo ngậy, giăm bông và chả lụa nức tiếng, bữa sáng tràn đầy năng lượng.',
    address: '26 Lê Thị Riêng, Phường Phạm Ngũ Lão, Quận 1',
    district: 'Quận 1',
    latitude: 10.7752,
    longitude: 106.6925,
    estimated_cost: 68000,
    photo_url: photo('banh-mi.jpg'),
    editorial_score: 4.8,
    is_indoor: false,
    opening_hours: ['06:00 - 22:00'],
    suggested_duration: 40
  },
  {
    place_id: 'p-com-nieu-sg',
    place_name: 'Nhà hàng Cơm Niêu Sài Gòn',
    category: 'food',
    description: 'Ẩm thực truyền thống Việt Nam với niêu cơm đập độc đáo, cá kho tộ và canh cua rau đay chuẩn vị.',
    address: '27 Tú Xương / Nguyễn Du, Quận 1',
    district: 'Quận 1',
    latitude: 10.7765,
    longitude: 106.6980,
    estimated_cost: 95000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['10:00 - 22:00'],
    suggested_duration: 75
  },
  {
    place_id: 'p-quan-bui',
    place_name: 'Quán Bụi — Hương Vị Đồng Quê',
    category: 'food',
    description: 'Món ngon ba miền chuẩn vị gia đình Sài Gòn trong không gian Indochine ấm cúng.',
    address: '19 Ngô Văn Năm, Bến Nghé, Quận 1',
    district: 'Quận 1',
    latitude: 10.7810,
    longitude: 106.7040,
    estimated_cost: 90000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.5,
    is_indoor: true,
    opening_hours: ['09:00 - 22:30'],
    suggested_duration: 70
  },
  {
    place_id: 'p-bep-me-in',
    place_name: 'Bếp Mẹ Ỉn — Bánh Xèo Michelin Bib Gourmand',
    category: 'food',
    description: 'Bánh xèo giòn rụm và các món ăn chơi đường phố Sài Gòn nổi tiếng đạt vinh danh Michelin Guide.',
    address: '136 Lê Thánh Tôn, Bến Thành, Quận 1',
    district: 'Quận 1',
    latitude: 10.7730,
    longitude: 106.6970,
    estimated_cost: 85000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['10:30 - 22:30'],
    suggested_duration: 65
  },
  {
    place_id: 'p-pho-le-q1',
    place_name: 'Phở Lệ Nguyễn Trãi',
    category: 'food',
    description: 'Tô phở bò tái nạm bò viên béo thơm vị miền Nam đậm đà, thương hiệu phở lâu đời hút khách.',
    address: '303-305 An Dương Vương / Nguyễn Trãi, Quận 1',
    district: 'Quận 1',
    latitude: 10.7602,
    longitude: 106.6780,
    estimated_cost: 90000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['06:00 - 01:00'],
    suggested_duration: 50
  },

  // --- QUẬN 3 (10 ĐỊA ĐIỂM) ---
  {
    place_id: 'p-bao-tang-ctct',
    place_name: 'Bảo tàng Chứng tích Chiến tranh',
    category: 'sightseeing',
    description: 'Khám phá các hiện vật, hình ảnh lịch sử giàu cảm xúc, địa điểm được du khách quốc tế đánh giá cao nhất.',
    address: '28 Võ Văn Tần, Phường 6, Quận 3',
    district: 'Quận 3',
    latitude: 10.7794,
    longitude: 106.6920,
    estimated_cost: 40000,
    photo_url: photo('trip-war-remnants.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['07:30 - 17:30'],
    suggested_duration: 75
  },
  {
    place_id: 'p-ho-con-rua',
    place_name: 'Hồ Con Rùa & Cà phê vỉa hè Quận 3',
    category: 'cafe',
    description: 'Vòng xoay lịch sử biểu tượng gắn liền với tuổi trẻ Sài Gòn, nơi ngồi bệt thưởng thức bánh tráng trộn và trà đào.',
    address: 'Vòng xoay Công trường Quốc Tế, Quận 3',
    district: 'Quận 3',
    latitude: 10.7827,
    longitude: 106.6958,
    estimated_cost: 35000,
    photo_url: photo('coffee.jpg'),
    editorial_score: 4.5,
    is_indoor: false,
    opening_hours: ['Mở cửa cả ngày 24/7'],
    suggested_duration: 50
  },
  {
    place_id: 'p-nha-tho-tan-dinh',
    place_name: 'Nhà thờ Tân Định (Nhà thờ Màu Hồng)',
    category: 'sightseeing',
    description: 'Tòa thánh đường màu hồng rực rỡ mang phong cách Gothic lãng mạn, điểm check-in hút khách bậc nhất Quận 3.',
    address: '289 Hai Bà Trưng, Phường 8, Quận 3',
    district: 'Quận 3',
    latitude: 10.7884,
    longitude: 106.6908,
    estimated_cost: 0,
    photo_url: photo('notre-dame.jpg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['08:00 - 17:30'],
    suggested_duration: 50
  },
  {
    place_id: 'p-chua-vinh-nghiem',
    place_name: 'Chùa Vĩnh Nghiêm',
    category: 'sightseeing',
    description: 'Ngôi đại tự Phật giáo trang nghiêm với bảo tháp 7 tầng uy nghi bên kênh Nhiêu Lộc.',
    address: '339 Nam Kỳ Khởi Nghĩa, Phường 14, Quận 3',
    district: 'Quận 3',
    latitude: 10.7915,
    longitude: 106.6826,
    estimated_cost: 0,
    photo_url: photo('trip-temple.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    opening_hours: ['07:00 - 20:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-pho-hoa',
    place_name: 'Phở Hòa Pasteur',
    category: 'food',
    description: 'Thưởng thức tô phở bò gia truyền chuẩn vị với nước dùng đậm đà hơn 50 năm quen thuộc của người Sài Gòn.',
    address: '260C Pasteur, Phường 8, Quận 3',
    district: 'Quận 3',
    latitude: 10.7760,
    longitude: 106.6900,
    estimated_cost: 95000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['06:00 - 22:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-banh-xeo-an-la-ghien',
    place_name: 'Bánh xèo Ăn Là Ghiền',
    category: 'food',
    description: 'Thưởng thức bánh xèo vỏ giòn rụm với nhân tôm thịt, củ hũ dừa và rổ rau rừng tươi xanh mướt mát.',
    address: '74 Sương Nguyệt Ánh, Phường Bến Thành, Quận 3',
    district: 'Quận 3',
    latitude: 10.7720,
    longitude: 106.6895,
    estimated_cost: 85000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.5,
    is_indoor: true,
    opening_hours: ['09:00 - 22:00'],
    suggested_duration: 70
  },
  {
    place_id: 'p-cafe-do-phu',
    place_name: 'Cà phê Đỗ Phủ — Hầm Biệt Động Sài Gòn',
    category: 'cafe',
    description: 'Quán cafe độc nhất vô nhị lưu giữ căn hầm bí mật lịch sử của lực lượng Biệt Động thành năm xưa.',
    address: '113A Đặng Dung, Phường Tân Định, Quận 3',
    district: 'Quận 3',
    latitude: 10.7930,
    longitude: 106.6885,
    estimated_cost: 50000,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['07:00 - 22:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-cho-tan-dinh',
    place_name: 'Chợ Tân Định (Ẩm thực đêm & Vải vóc)',
    category: 'shopping',
    description: 'Khu chợ sầm uất với khu ẩm thực đêm nức tiếng món cháo ếch, xôi gà và súp cua trứng bắc thảo.',
    address: '336 Hai Bà Trưng, Phường Tân Định, Quận 3',
    district: 'Quận 3',
    latitude: 10.7895,
    longitude: 106.6895,
    estimated_cost: 70000,
    photo_url: photo('ben_thanh.jpeg'),
    editorial_score: 4.4,
    is_indoor: true,
    opening_hours: ['06:00 - 23:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-bao-tang-phu-nu',
    place_name: 'Bảo tàng Phụ nữ Nam Bộ',
    category: 'sightseeing',
    description: 'Nơi tôn vinh nét đẹp và sự kiên cường của người phụ nữ Việt Nam qua các thời kỳ lịch sử.',
    address: '202 Võ Thị Sáu, Phường 7, Quận 3',
    district: 'Quận 3',
    latitude: 10.7835,
    longitude: 106.6865,
    estimated_cost: 30000,
    photo_url: photo('museum.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['07:30 - 17:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-lau-bo-khu-q3',
    place_name: 'Lẩu Bò Nhà Gỗ Sài Gòn',
    category: 'food',
    description: 'Nồi lẩu bò sục sôi ngập tràn nạm gân bò mềm thơm giữa không gian gỗ mộc mạc ấm cúng.',
    address: '162 Lý Chính Thắng, Phường 7, Quận 3',
    district: 'Quận 3',
    latitude: 10.7870,
    longitude: 106.6850,
    estimated_cost: 110000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['11:00 - 22:30'],
    suggested_duration: 80
  },

  // --- QUẬN 5 (CHỢ LỚN) (10 ĐỊA ĐIỂM) ---
  {
    place_id: 'p-chua-ba-thien-hau',
    place_name: 'Chùa Bà Thiên Hậu (Miếu Tuệ Thành)',
    category: 'sightseeing',
    description: 'Một trong những ngôi chùa cổ nhất của người Hoa tại Chợ Lớn với nhang vòng khổng lồ và phù điêu gốm tinh xảo.',
    address: '710 Nguyễn Trãi, Phường 11, Quận 5',
    district: 'Quận 5',
    latitude: 10.7538,
    longitude: 106.6608,
    estimated_cost: 0,
    photo_url: photo('trip-temple.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    opening_hours: ['06:30 - 17:30'],
    suggested_duration: 60
  },
  {
    place_id: 'p-cho-binh-tay',
    place_name: 'Chợ Bình Tây (Chợ Lớn Mới)',
    category: 'shopping',
    description: 'Trung tâm đầu mối thương mại sầm uất với mái ngói chồng lớp kiểu Á Đông đặc trưng của thương gia Quách Đàm.',
    address: '57A Tháp Mười, Phường 2, Quận 5',
    district: 'Quận 5',
    latitude: 10.7485,
    longitude: 106.6515,
    estimated_cost: 80000,
    photo_url: photo('ben_thanh.jpeg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['06:00 - 18:00'],
    suggested_duration: 80
  },
  {
    place_id: 'p-pho-long-den',
    place_name: 'Phố Lồng Đèn Lương Nhữ Học',
    category: 'sightseeing',
    description: 'Con phố rực rỡ sắc màu truyền thống của người Tiều & Quảng Đông, lung linh nhất vào các mùa lễ hội.',
    address: 'Lương Nhữ Học, Phường 11, Quận 5',
    district: 'Quận 5',
    latitude: 10.7530,
    longitude: 106.6625,
    estimated_cost: 40000,
    photo_url: photo('nguyen_hue_walking_street.jpeg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['08:00 - 22:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-hao-si-phuong',
    place_name: 'Hẻm Hào Sĩ Phường',
    category: 'sightseeing',
    description: 'Khu chung cư trăm tuổi mang nét kiến trúc Hong Kong cổ kính, yên bình giữa phố Chợ Lớn tấp nập.',
    address: '206 Trần Hưng Đạo B, Phường 11, Quận 5',
    district: 'Quận 5',
    latitude: 10.7515,
    longitude: 106.6635,
    estimated_cost: 0,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.5,
    is_indoor: false,
    opening_hours: ['07:00 - 18:00'],
    suggested_duration: 45
  },
  {
    place_id: 'p-dimsum-tien-phat',
    place_name: 'Tiến Phát Điểm Tâm Hong Kong',
    category: 'food',
    description: 'Thưởng thức xửng há cảo tôm tươi, xíu mại và bánh bao kim sa chuẩn vị Quảng Đông buổi sáng.',
    address: '18 Ký Hòa, Phường 11, Quận 5',
    district: 'Quận 5',
    latitude: 10.7555,
    longitude: 106.6610,
    estimated_cost: 95000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['06:00 - 12:30'],
    suggested_duration: 65
  },
  {
    place_id: 'p-sui-cao-ha-ton-quyen',
    place_name: 'Sủi Cảo Hà Tôn Quyền',
    category: 'food',
    description: 'Con hẻm sủi cảo nức tiếng với những viên sủi cảo nhân tôm thịt tươi giòn sần sật trong nước dùng mực nướng thơm lừng.',
    address: '195 Hà Tôn Quyền, Phường 4, Quận 5',
    district: 'Quận 5',
    latitude: 10.7580,
    longitude: 106.6555,
    estimated_cost: 75000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    opening_hours: ['14:00 - 23:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-che-ha-ky',
    place_name: 'Chè Tàu Hà Ký',
    category: 'food',
    description: 'Quán chè người Hoa nổi tiếng hơn 30 năm với món chè mè đen, quy linh cao và hột gà trà thơm thanh mát.',
    address: '138 Châu Văn Liêm, Phường 11, Quận 5',
    district: 'Quận 5',
    latitude: 10.7525,
    longitude: 106.6575,
    estimated_cost: 40000,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['10:00 - 22:30'],
    suggested_duration: 45
  },
  {
    place_id: 'p-cafe-vot-ba-lu',
    place_name: 'Cà phê vợt Ba Lù Chợ Lớn',
    category: 'cafe',
    description: 'Quán cafe rang xay bơ củi thủ công bằng vợt thiếc hơn 70 năm đậm đà bản sắc Chợ Lớn xưa.',
    address: '192 Phùng Hưng, Phường 14, Quận 5',
    district: 'Quận 5',
    latitude: 10.7540,
    longitude: 106.6560,
    estimated_cost: 30000,
    photo_url: photo('coffee.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['05:30 - 18:00'],
    suggested_duration: 50
  },
  {
    place_id: 'p-chua-ong-bon',
    place_name: 'Hội quán Nhị Phủ (Chùa Ông Bổn)',
    category: 'sightseeing',
    description: 'Di tích kiến trúc nghệ thuật cấp quốc gia với hệ thống cột gỗ lim và phù điêu gốm đắp nổi cầu kỳ.',
    address: '264 Hải Thượng Lãn Ông, Phường 14, Quận 5',
    district: 'Quận 5',
    latitude: 10.7495,
    longitude: 106.6550,
    estimated_cost: 0,
    photo_url: photo('trip-temple.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['07:00 - 17:30'],
    suggested_duration: 50
  },
  {
    place_id: 'p-pho-dong-y',
    place_name: 'Phố Đông Y Hải Thượng Lãn Ông',
    category: 'shopping',
    description: 'Dạo bước con phố thoang thoảng mùi thảo mộc thuốc Bắc đặc trưng cùng các tiệm thuốc hàng thế kỷ.',
    address: 'Hải Thượng Lãn Ông, Phường 10, Quận 5',
    district: 'Quận 5',
    latitude: 10.7510,
    longitude: 106.6580,
    estimated_cost: 50000,
    photo_url: photo('ben_thanh.jpeg'),
    editorial_score: 4.5,
    is_indoor: false,
    opening_hours: ['08:00 - 18:00'],
    suggested_duration: 50
  },

  // --- BÌNH THẠNH (8 ĐỊA ĐIỂM) ---
  {
    place_id: 'p-landmark-81',
    place_name: 'Tòa nhà Landmark 81 & Đài quan sát SkyView',
    category: 'sightseeing',
    description: 'Tòa tháp cao nhất Việt Nam, ngắm trọn vẹn toàn cảnh sông Sài Gòn và thành phố từ tầng 81.',
    address: '720A Điện Biên Phủ, Phường 22, Bình Thạnh',
    district: 'Bình Thạnh',
    latitude: 10.7950,
    longitude: 106.7218,
    estimated_cost: 250000,
    photo_url: photo('independence-palace.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    opening_hours: ['09:30 - 22:00'],
    suggested_duration: 100
  },
  {
    place_id: 'p-cong-vien-central-park',
    place_name: 'Công viên Central Park ven sông Bình Thạnh',
    category: 'nature',
    description: 'Công viên 14 hecta xanh mướt ven sông Sài Gòn với thảm cỏ mát rượi, cầu đi bộ vòm ấn tượng.',
    address: 'Khu đô thị Vinhomes Central Park, Bình Thạnh',
    district: 'Bình Thạnh',
    latitude: 10.7935,
    longitude: 106.7230,
    estimated_cost: 0,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['05:00 - 22:30'],
    suggested_duration: 75
  },
  {
    place_id: 'p-cho-ba-chieu',
    place_name: 'Chợ Bà Chiểu & Xôi Gà Bà Chiểu',
    category: 'food',
    description: 'Ghé khu chợ lâu đời nhất Bình Thạnh thưởng thức gói xôi gà xá xíu đậm sốt cay ngọt nức tiếng.',
    address: 'Bùi Hữu Nghĩa, Phường 1, Bình Thạnh',
    district: 'Bình Thạnh',
    latitude: 10.8010,
    longitude: 106.6975,
    estimated_cost: 45000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['16:00 - 23:30'],
    suggested_duration: 60
  },
  {
    place_id: 'p-lang-ong-ba-chieu',
    place_name: 'Lăng Ông Bà Chiểu (Thượng Công Miếu)',
    category: 'sightseeing',
    description: 'Di tích lịch sử văn hóa tâm linh thờ Tả quân Lê Văn Duyệt với kiến trúc cung đình lăng tẩm trang nghiêm.',
    address: '01 Vũ Tùng, Phường 1, Bình Thạnh',
    district: 'Bình Thạnh',
    latitude: 10.8018,
    longitude: 106.6965,
    estimated_cost: 0,
    photo_url: photo('trip-temple.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['07:00 - 17:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-kdl-van-thanh',
    place_name: 'Khu du lịch Văn Thánh',
    category: 'nature',
    description: 'Ốc đảo đồng quê mộc mạc với rặng tre, hồ sen xanh ngát giữa lòng đô thị náo nhiệt.',
    address: '48/10 Điện Biên Phủ, Phường 22, Bình Thạnh',
    district: 'Bình Thạnh',
    latitude: 10.7980,
    longitude: 106.7160,
    estimated_cost: 50000,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.5,
    is_indoor: false,
    opening_hours: ['08:00 - 21:00'],
    suggested_duration: 80
  },
  {
    place_id: 'p-bo-ke-thanh-da',
    place_name: 'Bán đảo Thanh Đa & Vịt nướng chao',
    category: 'food',
    description: 'Bán đảo lộng gió bốn bề sông nước, nổi tiếng với món vịt nướng chao thơm lừng và cháo vịt ngọt ấm.',
    address: 'Khu Thanh Đa, Phường 27, Bình Thạnh',
    district: 'Bình Thạnh',
    latitude: 10.8250,
    longitude: 106.7260,
    estimated_cost: 95000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.5,
    is_indoor: true,
    opening_hours: ['10:00 - 22:00'],
    suggested_duration: 75
  },
  {
    place_id: 'p-cafe-bo-song-bt',
    place_name: 'Chill Sky Lounge & Cafe Bờ Sông Bình Thạnh',
    category: 'cafe',
    description: 'Ngắm nhìn hoàng hôn rực rỡ buông xuống sông Sài Gòn trong không gian lộng gió thoáng đãng.',
    address: 'Bình Quới, Phường 28, Bình Thạnh',
    district: 'Bình Thạnh',
    latitude: 10.8150,
    longitude: 106.7320,
    estimated_cost: 65000,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['07:00 - 22:30'],
    suggested_duration: 60
  },
  {
    place_id: 'p-bun-nuoc-co-co',
    place_name: 'Bún nước tôm bò Cô Có',
    category: 'food',
    description: 'Đặc sản bún nước Phú Nhuận - Bình Thạnh cay nồng muối ớt với tôm quết và thịt bò tái tươi mềm.',
    address: 'Trần Kế Xương, Phường 7, Bình Thạnh',
    district: 'Bình Thạnh',
    latitude: 10.7995,
    longitude: 106.6910,
    estimated_cost: 55000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['11:00 - 20:00'],
    suggested_duration: 45
  },

  // --- QUẬN 4 (8 ĐỊA ĐIỂM) ---
  {
    place_id: 'p-ben-nha-rong',
    place_name: 'Bến Nhà Rồng (Bảo tàng Hồ Chí Minh)',
    category: 'sightseeing',
    description: 'Di tích lịch sử nơi Bác Hồ ra đi tìm đường cứu nước năm 1911, soi bóng bên ngã ba sông Sài Gòn tuyệt đẹp.',
    address: '01 Nguyễn Tất Thành, Phường 12, Quận 4',
    district: 'Quận 4',
    latitude: 10.7682,
    longitude: 106.7068,
    estimated_cost: 30000,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    opening_hours: ['07:30 - 17:00'],
    suggested_duration: 80
  },
  {
    place_id: 'p-pho-oc-vinh-khanh',
    place_name: 'Phố Ốc Vĩnh Khánh',
    category: 'food',
    description: 'Thiên đường ốc Sài Gòn nhộn nhịp về đêm với hàng chục món ốc hương xào bơ tỏi, ốc mỡ xào me cay xé lưỡi.',
    address: 'Đường Vĩnh Khánh, Phường 8, Quận 4',
    district: 'Quận 4',
    latitude: 10.7615,
    longitude: 106.7005,
    estimated_cost: 95000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['15:00 - 23:30'],
    suggested_duration: 80
  },
  {
    place_id: 'p-cho-xom-chieu',
    place_name: 'Chợ Xóm Chiếu (Chợ 200 Ăn Vặt)',
    category: 'food',
    description: 'Thủ phủ món ngon đường phố Quận 4 với chuối nướng cốt dừa, hủ tiếu bò viên và phá lấu bò truyền thống.',
    address: 'Lê Quốc Hưng, Phường 12, Quận 4',
    district: 'Quận 4',
    latitude: 10.7635,
    longitude: 106.7040,
    estimated_cost: 50000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['06:00 - 22:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-pha-lau-di-nui',
    place_name: 'Phá Lấu Bò Dì Nủi',
    category: 'food',
    description: 'Chén phá lấu thơm ngậy nước cốt dừa ăn kèm ổ bánh mì nóng giòn và chén nước chấm tắc chua ngọt.',
    address: '243/30 Tôn Đản, Phường 15, Quận 4',
    district: 'Quận 4',
    latitude: 10.7585,
    longitude: 106.7050,
    estimated_cost: 35000,
    photo_url: photo('banh-mi.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['13:00 - 21:00'],
    suggested_duration: 45
  },
  {
    place_id: 'p-cau-mong',
    place_name: 'Cầu Mống (Cầu xanh lịch sử nối Q1 & Q4)',
    category: 'sightseeing',
    description: 'Cây cầu thép trăm tuổi do hãng Eiffel chế tác, điểm dạo mát ngắm hoàng hôn và sông Bến Nghé.',
    address: 'Bến Vân Đồn, Quận 4',
    district: 'Quận 4',
    latitude: 10.7690,
    longitude: 106.7045,
    estimated_cost: 0,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['Mở cửa 24/7'],
    suggested_duration: 40
  },
  {
    place_id: 'p-tau-saigon-princess',
    place_name: 'Du Thuyền Ngắm Cảnh Saigon Princess Q4',
    category: 'entertainment',
    description: 'Trải nghiệm du ngoạn ẩm thực lãng mạn trên du thuyền ngắm nhìn ánh đèn thành phố lung linh.',
    address: 'Cảng Sài Gòn, 05 Nguyễn Tất Thành, Quận 4',
    district: 'Quận 4',
    latitude: 10.7675,
    longitude: 106.7085,
    estimated_cost: 250000,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    opening_hours: ['18:00 - 21:30'],
    suggested_duration: 120
  },
  {
    place_id: 'p-banh-trang-ba-bac',
    place_name: 'Bánh tráng cuốn Bà Bắc Quận 4',
    category: 'food',
    description: 'Cuốn bánh tráng dẻo thơm với trứng cút, bơ béo và sốt chấm me chua ngọt độc quyền.',
    address: '40 Đường số 11, Phường 4, Quận 4',
    district: 'Quận 4',
    latitude: 10.7610,
    longitude: 106.6985,
    estimated_cost: 35000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['10:00 - 21:00'],
    suggested_duration: 40
  },
  {
    place_id: 'p-cafe-chung-cu-ton-that-thuyet',
    place_name: 'The Alley Cafe Bến Vân Đồn',
    category: 'cafe',
    description: 'Quán cafe view kênh râm mát nhìn sang trung tâm Quận 1 lung linh về đêm.',
    address: 'Bến Vân Đồn, Phường 1, Quận 4',
    district: 'Quận 4',
    latitude: 10.7620,
    longitude: 106.6940,
    estimated_cost: 50000,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.5,
    is_indoor: true,
    opening_hours: ['07:30 - 22:30'],
    suggested_duration: 60
  },

  // --- PHÚ NHUẬN (8 ĐỊA ĐIỂM) ---
  {
    place_id: 'p-com-tam-ba-ghien',
    place_name: 'Cơm Tấm Ba Ghiền Đặng Văn Ngữ',
    category: 'food',
    description: 'Quán cơm tấm sườn nướng than hoa to choán cả đĩa trứ danh Sài Gòn đạt chứng nhận Michelin Bib Gourmand.',
    address: '84 Đặng Văn Ngữ, Phường 10, Phú Nhuận',
    district: 'Phú Nhuận',
    latitude: 10.7925,
    longitude: 106.6710,
    estimated_cost: 55000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['07:00 - 21:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-pho-am-thuc-phan-xich-long',
    place_name: 'Con đường Ẩm thực Phan Xích Long',
    category: 'food',
    description: 'Tuyến phố ăn uống và cà phê sầm uất bậc nhất Phú Nhuận tập trung hàng trăm thương hiệu ẩm thực.',
    address: 'Đường Phan Xích Long, Phường 2, Phú Nhuận',
    district: 'Phú Nhuận',
    latitude: 10.7965,
    longitude: 106.6850,
    estimated_cost: 80000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['08:00 - 23:00'],
    suggested_duration: 80
  },
  {
    place_id: 'p-chua-giac-uyen',
    place_name: 'Chùa Giác Uyển bên Kênh Nhiêu Lộc',
    category: 'sightseeing',
    description: 'Ngôi chùa thanh tịnh cổ kính ven bờ kênh, điểm chiêm bái bình an giữa lòng thành phố.',
    address: 'Đường Trường Sa, Phường 13, Phú Nhuận',
    district: 'Phú Nhuận',
    latitude: 10.7940,
    longitude: 106.6780,
    estimated_cost: 0,
    photo_url: photo('trip-temple.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['07:00 - 19:30'],
    suggested_duration: 50
  },
  {
    place_id: 'p-cafe-bo-ke-pn',
    place_name: 'Cà phê Bờ Kè Hoàng Sa — Trường Sa',
    category: 'cafe',
    description: 'Thưởng thức ly trà trái cây nhiệt đới ngắm dòng nước kênh Nhiêu Lộc xanh mát dưới bóng cây râm mát.',
    address: 'Đường Hoàng Sa, Phường 7, Phú Nhuận',
    district: 'Phú Nhuận',
    latitude: 10.7910,
    longitude: 106.6830,
    estimated_cost: 45000,
    photo_url: photo('coffee.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['06:30 - 23:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-cong-vien-gia-dinh',
    place_name: 'Công viên Gia Định',
    category: 'nature',
    description: 'Lá phổi xanh rộng lớn với hàng nghìn cây cổ thụ rợp bóng mát, khu vui chơi ngoài trời lý tưởng.',
    address: 'Hoàng Minh Giám, Phường 3, Phú Nhuận',
    district: 'Phú Nhuận',
    latitude: 10.8140,
    longitude: 106.6740,
    estimated_cost: 0,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['05:00 - 22:00'],
    suggested_duration: 70
  },
  {
    place_id: 'p-bo-ne-le-hong',
    place_name: 'Bò Né Lệ Hồng Phú Nhuận',
    category: 'food',
    description: 'Chảo bò né xèo xèo thơm ngậy pate và trứng ốp la lòng đào nóng hổi ăn kèm bánh mì giòn rụm.',
    address: '489/27 Huỳnh Văn Bánh, Phường 13, Phú Nhuận',
    district: 'Phú Nhuận',
    latitude: 10.7920,
    longitude: 106.6745,
    estimated_cost: 65000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['06:00 - 13:00, 16:00 - 21:00'],
    suggested_duration: 50
  },
  {
    place_id: 'p-nha-tho-phu-nhuan',
    place_name: 'Giáo xứ Phú Nhuận',
    category: 'sightseeing',
    description: 'Ngôi giáo đường cổ kính thanh bình với tháp chuông ngân vang giữa khu dân cư truyền thống.',
    address: '60 Huỳnh Văn Bánh, Phường 15, Phú Nhuận',
    district: 'Phú Nhuận',
    latitude: 10.7955,
    longitude: 106.6770,
    estimated_cost: 0,
    photo_url: photo('notre-dame.jpg'),
    editorial_score: 4.5,
    is_indoor: true,
    opening_hours: ['07:00 - 18:00'],
    suggested_duration: 40
  },
  {
    place_id: 'p-banh-duc-nong-pn',
    place_name: 'Bánh Đúc Nóng Thích Quảng Đức',
    category: 'food',
    description: 'Tô bánh đúc dẻo quánh ngập sốt thịt băm mộc nhĩ và hành phi vàng giòn rụm hơn 20 năm truyền thống.',
    address: '116 Thích Quảng Đức, Phường 5, Phú Nhuận',
    district: 'Phú Nhuận',
    latitude: 10.8030,
    longitude: 106.6820,
    estimated_cost: 30000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['11:30 - 18:30'],
    suggested_duration: 40
  },

  // --- TP. THỦ ĐỨC (8 ĐỊA ĐIỂM) ---
  {
    place_id: 'p-thao-dien-saigon-outcast',
    place_name: 'Khu nghệ thuật Thảo Điền & Saigon Outcast',
    category: 'entertainment',
    description: 'Tụ điểm sáng tạo quốc tế với leo núi nhân tạo, bia thủ công, tranh graffiti và các sự kiện âm nhạc indie.',
    address: '188/1 Nguyễn Văn Hưởng, Thảo Điền, TP. Thủ Đức',
    district: 'TP. Thủ Đức',
    latitude: 10.8120,
    longitude: 106.7360,
    estimated_cost: 100000,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['10:00 - 23:00'],
    suggested_duration: 90
  },
  {
    place_id: 'p-chua-buu-long',
    place_name: 'Chùa Bửu Long (Chùa Thái Lan)',
    category: 'sightseeing',
    description: 'Ngôi chùa có kiến trúc bảo tháp vàng rực lộng lẫy được tạp chí Mỹ bầu chọn vào top chùa đẹp nhất thế giới.',
    address: '81 Nguyễn Xiển, Phường Long Bình, TP. Thủ Đức',
    district: 'TP. Thủ Đức',
    latitude: 10.8710,
    longitude: 106.8290,
    estimated_cost: 0,
    photo_url: photo('trip-temple.jpg'),
    editorial_score: 4.9,
    is_indoor: true,
    opening_hours: ['08:00 - 17:00'],
    suggested_duration: 90
  },
  {
    place_id: 'p-ga-metro-bason',
    place_name: 'Tuyến Metro số 1 Bến Thành — Suối Tiên',
    category: 'sightseeing',
    description: 'Trải nghiệm tuyến tàu điện ngầm hiện đại đầu tiên của TP.HCM đi qua sông Sài Gòn sang thành phố mới.',
    address: 'Ga Ba Son / Thảo Điền, TP. Thủ Đức',
    district: 'TP. Thủ Đức',
    latitude: 10.8035,
    longitude: 106.7290,
    estimated_cost: 20000,
    photo_url: photo('independence-palace.jpg'),
    editorial_score: 4.8,
    is_indoor: true,
    opening_hours: ['05:30 - 22:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-cong-vien-bo-song-thu-duc',
    place_name: 'Công viên Bờ sông Sài Gòn Thủ Đức',
    category: 'nature',
    description: 'Không gian quảng trường ven sông rộng thoáng ngắm trọn vẹn đường chân trời Bitexco và Landmark 81.',
    address: 'Khu đô thị Thủ Thiêm, TP. Thủ Đức',
    district: 'TP. Thủ Đức',
    latitude: 10.7720,
    longitude: 106.7110,
    estimated_cost: 0,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['Mở cửa 24/7'],
    suggested_duration: 75
  },
  {
    place_id: 'p-snow-town-saigon',
    place_name: 'Thị trấn Tuyết Snow Town Sài Gòn',
    category: 'entertainment',
    description: 'Khu trượt tuyết nhân tạo công nghệ Nhật Bản mát lạnh âm độ C giữa lòng vùng đất nhiệt đới.',
    address: '125 Đồng Văn Cống, Thạnh Mỹ Lợi, TP. Thủ Đức',
    district: 'TP. Thủ Đức',
    latitude: 10.7830,
    longitude: 106.7580,
    estimated_cost: 160000,
    photo_url: photo('independence-palace-source.jpg'),
    editorial_score: 4.5,
    is_indoor: true,
    opening_hours: ['09:00 - 19:00'],
    suggested_duration: 90
  },
  {
    place_id: 'p-khu-do-thi-sala',
    place_name: 'Công viên Sala & Cầu ngắm cảnh hoa Sala',
    category: 'nature',
    description: 'Khu công viên cảnh quan xanh mát với đài hoa khổng lồ phát sáng lộng lẫy về đêm.',
    address: 'Đường Mai Chí Thọ, An Lợi Đông, TP. Thủ Đức',
    district: 'TP. Thủ Đức',
    latitude: 10.7680,
    longitude: 106.7180,
    estimated_cost: 0,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['06:00 - 22:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-banh-cuon-tay-ho-td',
    place_name: 'Bánh Cuốn Tây Hồ Thủ Đức',
    category: 'food',
    description: 'Bánh cuốn tráng mỏng mềm mướt phủ đầy hành phi giòn tan và chả quế thơm lừng chuẩn vị Bắc.',
    address: 'Võ Văn Ngân, Linh Chiểu, TP. Thủ Đức',
    district: 'TP. Thủ Đức',
    latitude: 10.8520,
    longitude: 106.7640,
    estimated_cost: 45000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['06:30 - 21:30'],
    suggested_duration: 45
  },
  {
    place_id: 'p-cafe-view-landmark-td',
    place_name: 'Cafe Bến Thuyền Thảo Điền View Landmark',
    category: 'cafe',
    description: 'Thưởng thức trà chiều ngắm ca nô lướt sóng và tòa nhà Landmark 81 tráng lệ phản chiếu trên sông.',
    address: 'Nguyễn Văn Hưởng, Thảo Điền, TP. Thủ Đức',
    district: 'TP. Thủ Đức',
    latitude: 10.8060,
    longitude: 106.7320,
    estimated_cost: 75000,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.7,
    is_indoor: false,
    opening_hours: ['07:00 - 22:30'],
    suggested_duration: 60
  },

  // --- QUẬN 7 (8 ĐỊA ĐIỂM) ---
  {
    place_id: 'p-cau-anh-sao',
    place_name: 'Cầu Ánh Sao & Hồ Bán Nguyệt',
    category: 'sightseeing',
    description: 'Cây cầu đi bộ uốn lượn rực rỡ với hệ thống đèn led phun nước đổi màu lung linh trên Hồ Bán Nguyệt.',
    address: 'Khu đô thị Phú Mỹ Hưng, Tân Phú, Quận 7',
    district: 'Quận 7',
    latitude: 10.7258,
    longitude: 106.7212,
    estimated_cost: 0,
    photo_url: photo('nguyen_hue_walking_street.jpeg'),
    editorial_score: 4.8,
    is_indoor: false,
    opening_hours: ['Mở đèn phun nước 18:30 - 22:00'],
    suggested_duration: 75
  },
  {
    place_id: 'p-crescent-mall',
    place_name: 'TTTM Crescent Mall Phú Mỹ Hưng',
    category: 'shopping',
    description: 'Trung tâm mua sắm và giải trí chuẩn quốc tế bên bờ hồ Bán Nguyệt với không gian rực rỡ máy lạnh.',
    address: '101 Tôn Dật Tiên, Tân Phú, Quận 7',
    district: 'Quận 7',
    latitude: 10.7275,
    longitude: 106.7225,
    estimated_cost: 85000,
    photo_url: photo('ben_thanh.jpeg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['10:00 - 22:00'],
    suggested_duration: 90
  },
  {
    place_id: 'p-artinus-3d',
    place_name: 'Bảo tàng Tranh 3D Artinus',
    category: 'entertainment',
    description: 'Thế giới tranh vẽ 3D khổng lồ đa chiều sống động cho những bức ảnh check-in ảo giác kỳ thú.',
    address: 'Số 2-4 Đường số 9, KDC Him Lam, Tân Hưng, Quận 7',
    district: 'Quận 7',
    latitude: 10.7420,
    longitude: 106.6960,
    estimated_cost: 150000,
    photo_url: photo('museum.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['09:00 - 18:00'],
    suggested_duration: 90
  },
  {
    place_id: 'p-pho-han-quoc-tan-phong',
    place_name: 'Phố Ẩm thực Hàn Quốc Tân Phong',
    category: 'food',
    description: 'Thưởng thức thịt nướng than hoa, canh kim chi và mì lạnh chuẩn vị Seoul giữa khu phố Hàn lớn nhất Sài Gòn.',
    address: 'Khu Hưng Gia — Hưng Phước, Tân Phong, Quận 7',
    district: 'Quận 7',
    latitude: 10.7285,
    longitude: 106.7080,
    estimated_cost: 130000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.7,
    is_indoor: true,
    opening_hours: ['11:00 - 23:00'],
    suggested_duration: 80
  },
  {
    place_id: 'p-cong-vien-panorama',
    place_name: 'Công viên Bờ sông Panorama Phú Mỹ Hưng',
    category: 'nature',
    description: 'Khu công viên rợp bóng dừa nước thanh bình dọc sông Thầy Tiêu, điểm tản bộ thư thái đón gió mát.',
    address: 'Đường Trần Văn Trà, Tân Phong, Quận 7',
    district: 'Quận 7',
    latitude: 10.7210,
    longitude: 106.7150,
    estimated_cost: 0,
    photo_url: photo('saigon-river.jpg'),
    editorial_score: 4.6,
    is_indoor: false,
    opening_hours: ['05:00 - 22:00'],
    suggested_duration: 60
  },
  {
    place_id: 'p-com-nieu-d-one-q7',
    place_name: 'Cơm Niêu D-One Phú Mỹ Hưng',
    category: 'food',
    description: 'Cơm niêu cháy giòn thơm phức ăn cùng cá bống kho tiêu cay nồng và canh chua bông điên điển.',
    address: 'Nguyễn Đức Cảnh, Tân Phong, Quận 7',
    district: 'Quận 7',
    latitude: 10.7260,
    longitude: 106.7115,
    estimated_cost: 95000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['10:00 - 21:30'],
    suggested_duration: 70
  },
  {
    place_id: 'p-cafe-view-ho-ban-nguyet',
    place_name: 'The Coffee House View Hồ Bán Nguyệt',
    category: 'cafe',
    description: 'Thưởng thức ly trà đào cam sả thơm lừng với tầm nhìn bao quát toàn bộ Hồ Bán Nguyệt thơ mộng.',
    address: 'Tôn Dật Tiên, Tân Phú, Quận 7',
    district: 'Quận 7',
    latitude: 10.7270,
    longitude: 106.7205,
    estimated_cost: 55000,
    photo_url: photo('cafe.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['07:00 - 22:30'],
    suggested_duration: 60
  },
  {
    place_id: 'p-banh-beo-thanh-nga-q7',
    place_name: 'Bánh bèo chén Thanh Nga Quận 7',
    category: 'food',
    description: 'Khay bánh bèo tôm chấy chén nóng hổi rưới mỡ hành, bánh bột lọc nhân tôm thịt đậm đà miền Trung.',
    address: 'Lê Văn Lương, Tân Quy, Quận 7',
    district: 'Quận 7',
    latitude: 10.7410,
    longitude: 106.7040,
    estimated_cost: 45000,
    photo_url: photo('pho.jpg'),
    editorial_score: 4.6,
    is_indoor: true,
    opening_hours: ['11:00 - 21:00'],
    suggested_duration: 45
  }
];

// Sinh khung giờ và khối di chuyển chuẩn xác từ sáng đến tối
export function generateScheduleForDay(dayNumber, placeCount = 4, seed = 0, startLocation = '', transportMode = 'grab_bike') {
  const count = Math.min(6, Math.max(3, placeCount));

  // Lọc địa điểm ưu tiên theo quận người dùng đã chọn
  let eligiblePlaces = [...PLACES];
  if (startLocation) {
    const locLower = startLocation.toLowerCase();
    const matched = PLACES.filter((p) => locLower.includes(p.district.toLowerCase()));
    if (matched.length >= count) {
      eligiblePlaces = matched;
    } else if (matched.length > 0) {
      // Đặt các điểm của quận đó lên đầu
      eligiblePlaces = [...matched, ...PLACES.filter((p) => !locLower.includes(p.district.toLowerCase()))];
    }
  }
  
  // Khung mẫu các mốc thời gian logic chuẩn
  const timeTemplates = {
    3: [
      { start: '08:30', end: '10:30', slot: '08:30 - 10:30', cat: 'sightseeing', transitToNext: { min: 15, dist: 1.2, mode: 'walk', fare: 0 } },
      { start: '11:30', end: '13:30', slot: '11:30 - 13:30', cat: 'food', isLunch: true, transitToNext: { min: 20, dist: 1.8, mode: 'grab_bike', fare: 20000 } },
      { start: '15:00', end: '17:30', slot: '15:00 - 17:30', cat: 'cafe', transitToNext: { min: 15, dist: 1.0, mode: 'grab_bike', fare: 18000 } }
    ],
    4: [
      { start: '08:30', end: '10:15', slot: '08:30 - 10:15', cat: 'sightseeing', transitToNext: { min: 15, dist: 0.9, mode: 'walk', fare: 0 } },
      { start: '10:30', end: '11:45', slot: '10:30 - 11:45', cat: 'sightseeing', transitToNext: { min: 15, dist: 1.2, mode: 'grab_bike', fare: 18000 } },
      { start: '12:00', end: '13:30', slot: '12:00 - 13:30', cat: 'food', isLunch: true, transitToNext: { min: 20, dist: 1.5, mode: 'grab_bike', fare: 22000 } },
      { start: '14:00', end: '16:00', slot: '14:00 - 16:00', cat: 'shopping', transitToNext: { min: 15, dist: 1.1, mode: 'walk', fare: 0 } }
    ],
    5: [
      { start: '08:00', end: '09:45', slot: '08:00 - 09:45', cat: 'sightseeing', transitToNext: { min: 15, dist: 1.1, mode: 'walk', fare: 0 } },
      { start: '10:00', end: '11:30', slot: '10:00 - 11:30', cat: 'sightseeing', transitToNext: { min: 15, dist: 1.3, mode: 'grab_bike', fare: 18000 } },
      { start: '11:45', end: '13:15', slot: '11:45 - 13:15', cat: 'food', isLunch: true, transitToNext: { min: 20, dist: 1.6, mode: 'grab_bike', fare: 22000 } },
      { start: '13:45', end: '15:30', slot: '13:45 - 15:30', cat: 'shopping', transitToNext: { min: 15, dist: 1.0, mode: 'walk', fare: 0 } },
      { start: '16:00', end: '17:45', slot: '16:00 - 17:45', cat: 'cafe', transitToNext: { min: 20, dist: 1.4, mode: 'grab_bike', fare: 20000 } }
    ],
    6: [
      { start: '08:00', end: '09:30', slot: '08:00 - 09:30', cat: 'sightseeing', transitToNext: { min: 15, dist: 1.0, mode: 'walk', fare: 0 } },
      { start: '09:45', end: '11:15', slot: '09:45 - 11:15', cat: 'sightseeing', transitToNext: { min: 15, dist: 1.2, mode: 'grab_bike', fare: 18000 } },
      { start: '11:30', end: '13:00', slot: '11:30 - 13:00', cat: 'food', isLunch: true, transitToNext: { min: 20, dist: 1.5, mode: 'grab_bike', fare: 22000 } },
      { start: '13:30', end: '15:15', slot: '13:30 - 15:15', cat: 'shopping', transitToNext: { min: 15, dist: 0.9, mode: 'walk', fare: 0 } },
      { start: '15:30', end: '17:00', slot: '15:30 - 17:00', cat: 'cafe', transitToNext: { min: 20, dist: 1.3, mode: 'grab_bike', fare: 20000 } },
      { start: '17:30', end: '19:30', slot: '17:30 - 19:30', cat: 'entertainment', transitToNext: { min: 15, dist: 1.0, mode: 'walk', fare: 0 } }
    ]
  };

  const template = timeTemplates[count] || timeTemplates[4];
  const items = [];
  const stride = count; // Khắc phục lỗi trùng lặp điểm giữa các ngày liên tiếp

  for (let i = 0; i < count; i++) {
    const slotInfo = template[i];
    const placeIndex = (seed + (dayNumber - 1) * stride + i) % eligiblePlaces.length;
    let place = eligiblePlaces[placeIndex];

    // Đảm bảo bữa trưa luôn là ẩm thực, ưu tiên ẩm thực cùng quận đã chọn
    if (slotInfo.isLunch && place.category !== 'food') {
      const foodInDistrict = eligiblePlaces.find((p) => p.category === 'food');
      place = foodInDistrict || PLACES.find((p) => p.category === 'food') || place;
    }

    let nextMode = template[i - 1]?.transitToNext.mode || 'walk';
    let nextFare = template[i - 1]?.transitToNext.fare || 0;

    // Tôn trọng phương tiện người dùng đã chọn trong form khởi hành
    if (transportMode === 'self_drive') {
      nextMode = 'self_drive';
      nextFare = 0;
    } else if (transportMode === 'grab_car' && nextMode === 'grab_bike') {
      nextMode = 'grab_car';
      nextFare = Math.max(35000, Math.round(nextFare * 1.6));
    } else if (transportMode === 'public' && nextMode === 'grab_bike') {
      nextMode = 'walk';
      nextFare = 0;
    }

    const transit = i > 0 ? {
      duration_min: template[i - 1].transitToNext.min,
      distance_km: template[i - 1].transitToNext.dist,
      mode: nextMode,
      estimated_fare_vnd: nextFare,
      start_time: template[i - 1].end,
      end_time: slotInfo.start
    } : null;

    items.push({
      ...place,
      day_number: dayNumber,
      order_index: i + 1,
      time_slot: slotInfo.slot,
      start_time: slotInfo.start,
      end_time: slotInfo.end,
      meal: slotInfo.isLunch ? 'lunch' : null,
      is_lunch: Boolean(slotInfo.isLunch),
      transit_info: transit,
      visited: false
    });
  }

  return items;
}

export function makeItinerary(days, placesPerDay = 4, seed = 0, startLocation = '', transportMode = 'grab_bike') {
  const items = [];
  for (let day = 1; day <= days; day += 1) {
    const dayStops = generateScheduleForDay(day, placesPerDay, seed, startLocation, transportMode);
    items.push(...dayStops);
  }
  return items;
}

function makeRequestedItinerary(payload, days, count, seed = 0) {
  if (!payload.districts?.length) {
    return makeItinerary(days, count, seed, payload.start_location || '', payload.transport_mode || 'grab_bike');
  }
  return mockMealItinerary({ ...payload, days }, PLACES, count, seed);
}

export function budgetFor(trip, items) {
  const memberCount = Number(trip?.member_count) || (trip?.companion === 'solo' ? 1 : 4);
  const activitiesUnit = items.reduce((sum, item) => sum + Number(item.estimated_cost || 0), 0);
  const activitiesTotal = activitiesUnit * memberCount;
  
  const transitTotal = trip?.transport_mode === 'self_drive' ? 0 : items.reduce((sum, item) => {
    const fare = Number(item.transit_info?.estimated_fare_vnd || 0);
    const mode = item.transit_info?.mode;
    if (mode === 'grab_bike') {
      // Mỗi người 1 xe GrabBike
      return sum + fare * memberCount;
    }
    // GrabCar hoặc bus dùng chung
    return sum + fare;
  }, 0) + (items.length * 5000);

  const total = activitiesTotal + transitTotal;
  const target = Number(trip?.budget || 0);
  return {
    total_budget: target,
    total_estimated: total,
    activities_cost: activitiesTotal,
    transit_cost: transitTotal,
    member_count: memberCount,
    per_person_estimated: Math.round(total / memberCount),
    percentage: target ? Math.round((total / target) * 100) : 0,
    health: total > target ? 'over_budget' : total > target * 0.85 ? 'near_budget' : 'under_budget'
  };
}

function makeTrip(id, title, days, budget, seed, cover, shared = false, placesPerDay = 4, memberCount = 4, companion = 'group', startLocation = 'Quận 1, TP. Hồ Chí Minh') {
  const trip = {
    id,
    title,
    days,
    budget,
    places_per_day: placesPerDay,
    companion,
    member_count: memberCount,
    status: 'completed',
    created_at: new Date(Date.now() - seed * 86400000).toISOString(),
    start_location: startLocation,
    preferences: ['food', 'culture'],
    cover_photo: photo(cover),
    cover_place_name: PLACES[seed % PLACES.length].place_name,
    is_shared: shared
  };
  const items = makeItinerary(days, placesPerDay, seed, startLocation);
  const summary = budgetFor(trip, items);
  trip.total_estimated = summary.total_estimated;
  trip.place_count = items.length;
  return { trip, items };
}

function initialState() {
  const records = [
    makeTrip('trip-1', 'Khám phá Sài Gòn 3 ngày', 3, 5000000, 0, 'trip-palace.jpg', false, 4, 4, 'group', 'Quận 1, TP. Hồ Chí Minh'),
    makeTrip('trip-2', 'Một ngày ở trung tâm', 1, 2000000, 1, 'trip-war-remnants.jpg', false, 4, 1, 'solo', 'Quận 1, TP. Hồ Chí Minh'),
    makeTrip('demo', 'Sài Gòn cùng bạn bè', 3, 6000000, 2, 'trip-palace-shared.jpg', true, 4, 4, 'group', 'Quận 1, TP. Hồ Chí Minh'),
    makeTrip('trip-4', 'Sài Gòn và Chợ Lớn', 3, 5000000, 7, 'trip-temple.jpg', false, 4, 4, 'group', 'Quận 5, TP. Hồ Chí Minh')
  ];
  const trips = Object.fromEntries(records.map(({ trip, items }) => [trip.id, { trip, items }]));
  return { trips, messages: {}, shares: { demo: 'demo' }, settings: { tone: 'friendly' }, user: null };
}

function readState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.trips && parsed?.shares) return parsed;
    }
    const state = initialState();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return state;
  } catch {
    return initialState();
  }
}

function save(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // private browsing mode fallback
  }
  return state;
}

function cacheBackendTrip(trip, items) {
  if (!trip?.id) return null;
  const state = readState();
  const existing = state.trips?.[trip.id]?.trip || {};
  const cachedTrip = { ...existing, ...trip };
  const companion = state.trips?.[trip.id]?.companion;
  state.trips = {
    ...state.trips,
    [trip.id]: { trip: cachedTrip, items: items || [], ...(companion ? { companion } : {}) }
  };
  save(state);
  return { trip: cachedTrip, items: items || [] };
}

function cacheBackendItems(tripId, items, tripUpdates = {}) {
  const state = readState();
  const existing = state.trips?.[tripId]?.trip || { id: tripId };
  const trip = { ...existing, ...tripUpdates };
  const companion = state.trips?.[tripId]?.companion;
  state.trips = { ...state.trips, [tripId]: { trip, items, ...(companion ? { companion } : {}) } };
  save(state);
  return { items, budget_summary: budgetFor(trip, items) };
}

function getLocalTripData(tripId) {
  const entry = record(tripId);
  return {
    trip: entry.trip,
    itinerary_items: entry.items || [],
    budget_summary: summarize(entry.trip, entry.items || []),
    companion: entry.companion || null,
  };
}

// T-218: offline (no backend) copy of PATCH /trips/{id}/companion: each section sent
// replaces that section.
const COMPANION_SECTIONS = ['expenses', 'anchors', 'packing', 'anchor_transit_vnd'];

function updateLocalCompanion(tripId, patch = {}) {
  const state = readState();
  const entry = state.trips?.[tripId];
  if (!entry) throw new ApiError('Trip not found', 'NOT_FOUND', 404);
  const next = { ...(entry.companion || {}) };
  for (const key of COMPANION_SECTIONS) {
    if (patch[key] !== undefined && patch[key] !== null) next[key] = patch[key];
  }
  state.trips = { ...state.trips, [tripId]: { ...entry, companion: next } };
  save(state);
  return { companion: next, budget_summary: summarize(entry.trip, entry.items || []) };
}

export const OFFLINE_READ_TIMEOUT_MS = 6_000;
let offlineReadTimeoutMs = OFFLINE_READ_TIMEOUT_MS;

export function _setOfflineReadTimeoutForTests(ms) {
  offlineReadTimeoutMs =
    typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : OFFLINE_READ_TIMEOUT_MS;
}

let offlineStorePromise = null;
function loadOfflineStore() {
  if (!offlineStorePromise) {
    offlineStorePromise = import('./tripOfflineStore.js').catch(() => {
      offlineStorePromise = null;
      return null;
    });
  }
  return offlineStorePromise;
}

async function requestWithSavedFallbackTimeout(method, path, useShortTimeout) {
  if (!useShortTimeout || typeof AbortController !== 'function') {
    return request(method, path);
  }
  const controller = new AbortController();
  let timedOut = false;
  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, offlineReadTimeoutMs);
  try {
    return await request(method, path, null, { signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new ApiError('Server took too long to respond', 'OFFLINE_TIMEOUT', 408);
    }
    throw err;
  } finally {
    clearTimeout(timerId);
  }
}

function classifyOfflineReason(err) {
  const status = Number(err?.status) || 0;
  if (status >= 500) return 'server_error';
  if (err?.code === 'OFFLINE_TIMEOUT' || status === 408) return 'timeout';
  return 'offline';
}

async function getBackendTrip(tripId) {
  if (!isBackendEnabled()) {
    return getLocalTripData(tripId);
  }
  const storeMod = await loadOfflineStore();
  const initialScope = getActiveOfflineScope();
  const existingOffline =
    storeMod && initialScope ? await storeMod.readOfflineTrip(tripId, { scope: initialScope }) : null;

  try {
    const data = await requestWithSavedFallbackTimeout(
      'GET',
      `/api/v1/trips/${tripId}`,
      Boolean(existingOffline)
    );
    const cached = cacheBackendTrip(data.trip, data.itinerary_items || []);
    const trip = { ...data.trip };
    for (const key of ['budget_warning', 'district_warning', 'meal_warning']) {
      if (cached?.trip[key]) trip[key] = cached.trip[key];
    }
    const result = { ...data, trip, offlineMeta: null };
    if (trip?.user_id !== undefined && trip?.user_id !== null && String(trip.user_id).trim() !== '') {
      setSessionHint(true);
      await syncOfflineAuthUser({ id: trip.user_id }, { clearLocalBackendCache: false }).catch(() => {});
    }
    const writeScope = getActiveOfflineScope();
    // Never write a trip fetched during a signed-in session into a guest:* bucket.
    const safeToWrite =
      Boolean(writeScope) && (!hasSessionHint() || String(writeScope).startsWith('user:'));
    if (storeMod && safeToWrite) {
      await storeMod.saveOfflineTrip(result, { scope: writeScope }).catch(() => {});
    }
    return result;
  } catch (err) {
    if (err?.code === 'NETWORK_ERROR' && (!tripId || tripId === 'demo' || String(tripId).startsWith('demo'))) {
      return getLocalTripData(tripId || 'demo');
    }
    if (storeMod?.shouldUseOfflineFallback(err)) {
      const scopeNow = getActiveOfflineScope();
      const saved =
        existingOffline ||
        (scopeNow ? await storeMod.readOfflineTrip(tripId, { scope: scopeNow }) : null);
      if (saved) {
        return {
          ...saved,
          offlineMeta: {
            ...saved.offlineMeta,
            reason: classifyOfflineReason(err),
            status: Number(err?.status) || 0
          }
        };
      }
    }
    throw err;
  }
}

async function saveBackendItems(tripId, items) {
  if (!isBackendEnabled()) {
    const entry = record(tripId);
    const summary = summarize(entry.trip, items);
    return cacheBackendItems(tripId, items, {
      total_estimated: summary.total_estimated,
      place_count: items.length,
    });
  }
  const trip = await request('PUT', `/api/v1/trips/${tripId}`, { itinerary_items: items });
  const updated = cacheBackendItems(tripId, items, trip);
  const scope = getActiveOfflineScope();
  if (scope) {
    loadOfflineStore()
      .then((m) =>
        m?.updateSavedOfflineTrip(
          tripId,
          { trip, itinerary_items: items, budget_summary: updated.budget_summary },
          { scope, cachePhotos: true }
        )
      )
      .catch(() => {});
  }
  return updated;
}

async function updateBackendItem(tripId, dayNumber, orderIndex, updates) {
  if (!isBackendEnabled()) {
    const entry = record(tripId);
    const items = (entry.items || []).map((item) => {
      if (item.day_number !== Number(dayNumber) || item.order_index !== Number(orderIndex)) {
        return item;
      }
      const next = { ...item };
      if ('visited' in updates) next.visited = Boolean(updates.visited);
      if ('is_accepted' in updates) next.is_accepted = Boolean(updates.is_accepted);
      if ('photo_url' in updates) {
        if (updates.photo_url) next.checkin_photo = updates.photo_url;
        else delete next.checkin_photo;
      }
      if ('note' in updates) {
        if (updates.note) next.checkin_note = updates.note;
        else delete next.checkin_note;
      }
      return next;
    });
    return cacheBackendItems(tripId, items);
  }
  const result = await request(
    'PATCH',
    `/api/v1/trips/${tripId}/items/${dayNumber}/${orderIndex}`,
    updates
  );
  const updated = cacheBackendItems(tripId, result.items || []);
  const scope = getActiveOfflineScope();
  if (scope) {
    loadOfflineStore()
      .then((m) =>
        m?.updateSavedOfflineTrip(
          tripId,
          { itinerary_items: result.items || [], budget_summary: updated.budget_summary },
          { scope }
        )
      )
      .catch(() => {});
  }
  return updated;
}

function stripCheckinFields(item) {
  const next = { ...item, visited: false };
  for (const key of Object.keys(next)) {
    if (key.toLowerCase().includes('checkin')) {
      delete next[key];
    }
  }
  return next;
}

function replaceStopAt(items, dayNumber, orderIndex, replacement, { keepName = null } = {}) {
  const targetIdx = items.findIndex(
    (it) => Number(it.day_number) === Number(dayNumber) && Number(it.order_index) === Number(orderIndex)
  );
  if (targetIdx === -1) throw new ApiError('Trip item not found', 'TRIP_ITEM_NOT_FOUND', 404);
  const original = items[targetIdx];
  if (original.visited) {
    throw new ApiError('Stop is already checked in and locked', 'ITEM_VISITED_LOCKED', 409);
  }
  const next = [...items];
  const nextDescription =
    typeof replacement.description === 'string' ? replacement.description : '';
  const nextDescriptionI18n = normalizeDescriptionI18n(
    replacement.description_i18n ?? replacement.descriptionI18n
  );
  const replaced = {
    ...original,
    ...replacement,
    place_id: replacement.place_id || replacement.id || original.place_id,
    place_name: keepName || replacement.place_name || replacement.name || original.place_name,
    description: nextDescription,
    day_number: original.day_number,
    order_index: original.order_index,
    time_slot: original.time_slot,
    start_time: original.start_time,
    end_time: original.end_time,
    transit_info: original.transit_info,
    visited: false,
    is_accepted: original.is_accepted || false
  };
  if (nextDescriptionI18n) {
    replaced.description_i18n = nextDescriptionI18n;
  } else {
    delete replaced.description_i18n;
  }
  delete replaced.descriptionI18n;
  next[targetIdx] = replaced;
  return next;
}

function missing() {
  return new ApiError('Không tìm thấy chuyến đi này.', 'NOT_FOUND', 404);
}

function record(id) {
  const state = readState();
  if (state.trips && state.trips[id]) return state.trips[id];

  // Luôn đảm bảo demo và bất kỳ ID nào cũng tự khởi tạo nếu chưa có
  if (!id || id === 'demo' || id.startsWith('demo')) {
    const demoTrip = makeTrip('demo', 'Khám phá Sài Gòn 3 ngày', 3, 5000000, 0, 'trip-palace.jpg', true, 4);
    if (!state.trips) state.trips = {};
    state.trips['demo'] = demoTrip;
    save(state);
    return demoTrip;
  }

  const existingTrips = state.trips ? Object.values(state.trips) : [];
  if (existingTrips.length > 0) {
    return existingTrips[0];
  }

  const fallback = makeTrip(id, 'Khám phá Sài Gòn 3 ngày', 3, 5000000, 0, 'trip-palace.jpg', false, 4);
  if (!state.trips) state.trips = {};
  state.trips[id] = fallback;
  save(state);
  return fallback;
}

function summarize(trip, items) {
  return budgetFor(trip, items);
}

function nextId() {
  return `trip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

// ---------------- GOOGLE CALENDAR (.ICS) EXPORT ----------------
export function resolveTripStartDate(trip) {
  const raw = trip?.travel_date ?? trip?.start_date;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [year, month, day] = trimmed.split('-').map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return trimmed;
}

function resolveExportLang(langOrOptions) {
  if (typeof langOrOptions === 'string' && langOrOptions.trim()) return langOrOptions.trim();
  if (langOrOptions && typeof langOrOptions === 'object' && typeof langOrOptions.lang === 'string') {
    return langOrOptions.lang;
  }
  return 'vi';
}

export function generateIcsContent(trip, items, langOrOptions = 'vi') {
  const lang = resolveExportLang(langOrOptions);
  const pad = (n) => String(n).padStart(2, '0');
  const startDate = resolveTripStartDate(trip);
  let baseYear;
  let baseMonth;
  let baseDay;
  if (startDate) {
    [baseYear, baseMonth, baseDay] = startDate.split('-').map(Number);
  } else {
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    baseYear = tomorrow.getFullYear();
    baseMonth = tomorrow.getMonth() + 1;
    baseDay = tomorrow.getDate();
  }

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Saigon Guide//AI Travel Planner//VI',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:Lịch trình Sài Gòn - ${trip?.title || 'TP.HCM'}`,
    'X-WR-TIMEZONE:Asia/Ho_Chi_Minh'
  ];

  items.forEach((item, index) => {
    const dayOffset = Math.max(0, (Number(item.day_number) || 1) - 1);
    const eventDate = new Date(Date.UTC(baseYear, baseMonth - 1, baseDay + dayOffset));

    const [startH, startM] = (item.start_time || '09:00').split(':').map(Number);
    const [endH, endM] = (item.end_time || '10:30').split(':').map(Number);

    const y = eventDate.getUTCFullYear();
    const m = pad(eventDate.getUTCMonth() + 1);
    const d = pad(eventDate.getUTCDate());

    const dtStart = `${y}${m}${d}T${pad(startH)}${pad(startM)}00`;
    const dtEnd = `${y}${m}${d}T${pad(endH)}${pad(endM)}00`;
    const costText = item.estimated_cost ? `${Number(item.estimated_cost).toLocaleString('vi-VN')} đ` : 'Miễn phí';

    lines.push(
      'BEGIN:VEVENT',
      `UID:saigon-stop-${item.day_number}-${item.order_index}-${index}-${Date.now()}@saigonguide.app`,
      `DTSTAMP:${y}${m}${d}T000000Z`,
      `DTSTART:${dtStart}`,
      `DTEND:${dtEnd}`,
      `SUMMARY:[${item.start_time} - ${item.end_time}] ${item.place_name}`,
      `DESCRIPTION:${placeDescription(item, lang)}\\n\\nChi phí dự kiến: ${costText}\\nĐịa chỉ: ${item.address || ''}`,
      `LOCATION:${item.address || 'TP. Hồ Chí Minh'}`,
      'STATUS:CONFIRMED',
      'BEGIN:VALARM',
      'TRIGGER:-PT30M',
      'ACTION:DISPLAY',
      `DESCRIPTION:Nhắc nhở: Chuẩn bị đến ${item.place_name}`,
      'END:VALARM',
      'END:VEVENT'
    );
  });

  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

function triggerBrowserIcsDownload(icsText, tripId) {
  const blob = new Blob([icsText], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.setAttribute('download', `lich-trinh-saigon-${tripId || 'chuyen-di'}.ics`);
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function formatTransitLabel(transit) {
  if (!transit || typeof transit !== 'object') return undefined;
  const mode = String(transit.mode || 'ride');
  const distKm = Number(transit.distance_km || 0);
  const durMin = Math.max(0, Math.round(Number(transit.duration_min || 0)));
  const fare = Math.max(0, Math.round(Number(transit.estimated_fare_vnd || 0)));
  if (mode === 'walk') {
    return `🚶 ${durMin} min walk (${Math.round(distKm * 1000)}m)`;
  }
  if (mode === 'self_drive') return `🚗 ${durMin} min`;
  return `🚕 ${durMin} min ride (~₫${fare.toLocaleString('en-US')})`;
}

function grabFare(distance, mode, memberCount, isRaining = false) {
  if (mode === 'walk' || mode === 'self_drive') return 0;
  const [grab] = estimateBrandFares(distance, { memberCount, isRaining });
  return mode === 'grab_car' ? grab.totalCarFareVnd : grab.bikeFareVnd;
}

function mergeAdaptedDayItems(allItems, dayNumber, adaptedDayItems) {
  const queue = Array.isArray(adaptedDayItems) ? [...adaptedDayItems] : [];
  const merged = allItems.map((it) => {
    if (Number(it.day_number) !== dayNumber) return it;
    const nextItem = queue.length > 0 ? queue.shift() : null;
    if (it.visited) return it;
    return nextItem ?? it;
  });
  return queue.length > 0 ? [...merged, ...queue] : merged;
}

function findDayAdjacentStops(items, targetIdx) {
  const targetDay = Number(items[targetIdx]?.day_number);
  const sortedIndices = items
    .map((item, idx) => ({ item, idx }))
    .filter(({ item }) => Number(item.day_number) === targetDay)
    .sort((a, b) => {
      const orderDiff = Number(a.item.order_index ?? 0) - Number(b.item.order_index ?? 0);
      return orderDiff !== 0 ? orderDiff : a.idx - b.idx;
    })
    .map(({ idx }) => idx);
  const pos = sortedIndices.indexOf(targetIdx);
  return {
    prevStop: pos > 0 ? items[sortedIndices[pos - 1]] : null,
    nextStop: pos >= 0 && pos + 1 < sortedIndices.length ? items[sortedIndices[pos + 1]] : null
  };
}

function applyLocalAdaptiveTransit(transitInfo, { isRaining, isTraffic, defaultTransportMode, memberCount }) {
  if (!transitInfo || typeof transitInfo !== 'object') return transitInfo;
  let nextTransit = { ...transitInfo };

  if (defaultTransportMode === 'self_drive' || nextTransit.mode === 'self_drive') {
    nextTransit = { ...nextTransit, mode: 'self_drive', estimated_fare_vnd: 0, is_rain_mode: isRaining };
  } else if (isRaining) {
    if (nextTransit.is_rain_mode) {
      nextTransit = { ...nextTransit, mode: 'grab_car', is_rain_mode: true };
    } else {
      const baseFare = Number(nextTransit.estimated_fare_vnd ?? grabFare(nextTransit.distance_km, nextTransit.mode, memberCount));
      nextTransit = {
        ...nextTransit,
        original_fare_vnd: baseFare,
        original_mode: nextTransit.mode || defaultTransportMode || 'grab_bike',
        mode: 'grab_car',
        is_rain_mode: true,
        cars_needed: carsNeededForGroup(memberCount),
        estimated_fare_vnd: grabFare(nextTransit.distance_km, 'grab_car', memberCount, true)
      };
    }
  } else if (nextTransit.is_rain_mode) {
    const { original_fare_vnd: origFare, original_mode: origMode, ...restTransit } = nextTransit;
    const previousMode = origMode || restTransit.previous_mode || defaultTransportMode;
    const restoredMode = previousMode === 'walk' && restTransit.distance_km >= WALK_THRESHOLD_KM
      ? (defaultTransportMode === 'walk' ? 'grab_bike' : defaultTransportMode) : previousMode;
    const restoredFare =
      origFare != null && previousMode === restoredMode
        ? Number(origFare)
        : grabFare(restTransit.distance_km, restoredMode, memberCount);
    nextTransit = {
      ...restTransit,
      mode: restoredMode,
      is_rain_mode: false,
      estimated_fare_vnd: restoredFare
    };
  }

  if (isTraffic && !nextTransit.is_rush_hour) {
    nextTransit = {
      ...nextTransit,
      duration_min: Number(nextTransit.duration_min || 0) + 20,
      is_rush_hour: true
    };
  } else if (!isTraffic && nextTransit.is_rush_hour) {
    nextTransit = {
      ...nextTransit,
      duration_min: Math.max(0, Number(nextTransit.duration_min || 0) - 20),
      is_rush_hour: false
    };
  }

  if (nextTransit.label != null || nextTransit.distance_km != null) {
    nextTransit.label = formatTransitLabel(nextTransit);
  }
  return nextTransit;
}

async function recomputeLegTransit(prevStop, currStop, existingTransit, options) {
  if (!existingTransit && !prevStop) return existingTransit;
  const p1 = resolveHcmcPoint(prevStop);
  const p2 = resolveHcmcPoint(currStop);
  if (!p1 || !p2) return existingTransit;

  let baseLeg = null;
  if (options.defaultTransportMode !== 'self_drive' && existingTransit?.mode !== 'self_drive' && isBackendEnabled() && typeof api.estimateTransit === 'function') {
    try {
      const est = await api.estimateTransit({
        originLat: p1.lat,
        originLng: p1.lng,
        destLat: p2.lat,
        destLng: p2.lng,
        isRaining: false
      });
      if (est && Number.isFinite(Number(est.distance_km))) {
        baseLeg = {
          mode: est.mode || 'ride',
          distance_km: est.distance_km,
          duration_min: est.duration_min,
          estimated_fare_vnd: est.estimated_fare_vnd,
          label: est.label
        };
      }
    } catch {
      // Fallback to local Haversine computation below
    }
  }

  const nextTransit = baseLeg
    ? finalizeLegTransit(baseLeg, existingTransit, options)
    : estimateLocalLegTransit(prevStop, currStop, existingTransit, options);
  if (!nextTransit) return nextTransit;
  nextTransit.label = formatTransitLabel(nextTransit);
  return nextTransit;
}

async function applyDayAdaptation(tripId, day, options) {
  const { trip, itinerary_items: originalItems } = await getBackendTrip(tripId);
  const dayNumber = Number(day);
  const dayStops = originalItems.filter((item) => Number(item.day_number) === dayNumber && !item.visited);
  if (!dayStops.length) throw new ApiError('All stops are locked', 'ITEM_VISITED_LOCKED', 409);
  const legs = dayStops.map((item) => item.transit_info).filter(Boolean);
  const isRaining = options.isRaining ?? legs.some((leg) => leg.is_rain_mode);
  const isTraffic = options.isTraffic ?? legs.some((leg) => leg.is_rush_hour);
  const swap = options.target && options.replacement;
  const replaceOutdoor = isRaining && Boolean(options.replaceOutdoor);
  const changed = legs.some((leg) =>
    Boolean(leg.is_rain_mode) !== isRaining || Boolean(leg.is_rush_hour) !== isTraffic
  );
  if (!swap && !changed && !(replaceOutdoor && dayStops.some((stop) => !stop.is_indoor))) {
    throw new ApiError('No applicable stops', 'NO_APPLICABLE_STOPS', 409);
  }

  const defaultTransportMode = trip?.transport_mode || 'grab_bike';
  const memberCount = trip?.member_count || 1;
  // T-220: work on the planned times; the rush-hour delay is re-applied after adapting.
  let items = unshiftRushSchedule(originalItems, dayNumber);
  if (swap) {
    items = replaceStopAt(items, dayNumber, options.target.order_index, options.replacement);
    items = recalculateDayTransits(items, dayNumber, {
      defaultMode: defaultTransportMode, memberCount,
      startPoint: { lat: trip?.start_lat, lng: trip?.start_lng }
    });
  }
  const dayItems = items.filter((it) => Number(it.day_number) === dayNumber);
  let adapted;
  if (isBackendEnabled()) {
    try {
      const response = await api.adaptTransit({
        items: dayItems, dayNumber, isRaining, isTraffic, replaceOutdoor, defaultTransportMode, memberCount
      });
      adapted = response?.items;
    } catch (error) {
      if (error.status && error.status < 500) throw error;
    }
  }
  if (!Array.isArray(adapted)) {
    adapted = dayItems.map((item) => item.visited || !item.transit_info ? item : {
      ...item, transit_info: applyLocalAdaptiveTransit(item.transit_info, {
        isRaining, isTraffic: isTraffic && legArrivesInRush(item), defaultTransportMode, memberCount
      })
    });
  }
  const merged = mergeAdaptedDayItems(items, dayNumber, adapted);
  return saveBackendItems(tripId, applyRushSchedule(merged, dayNumber));
}

export const snapshotDistricts = Object.entries(snapshot.districts)
  .map(([district, count]) => ({ district, count }))
  .sort((a, b) => b.count - a.count);

let districtRequest;
function listDistricts() {
  if (!isBackendEnabled()) return Promise.resolve(snapshotDistricts);
  const key = `travel.districts.${API_BASE}`;
  const valid = rows => Array.isArray(rows) && rows.every(row =>
    typeof row?.district === 'string' && row.district.trim() && Number.isInteger(row.count) && row.count > 0);
  try {
    const cached = JSON.parse(sessionStorage.getItem(key));
    if (valid(cached)) return Promise.resolve(cached);
  } catch { /* Session storage can be unavailable. */ }
  if (!districtRequest) {
    districtRequest = request('GET', '/api/v1/places/districts').then(rows => {
      if (!valid(rows)) return snapshotDistricts;
      try { sessionStorage.setItem(key, JSON.stringify(rows)); } catch { /* Private mode. */ }
      return rows;
    }).catch(() => snapshotDistricts).finally(() => { districtRequest = null; });
  }
  return districtRequest;
}

let matchCountUnsupported = false;

export function resetMatchCountSupport() {
  matchCountUnsupported = false;
}

// T-207: số điểm theo loại hoạt động × buổi. 404 (backend cũ) → nhớ là không hỗ trợ, form vẫn dùng được.
let availabilityUnsupported = false;

export function resetActivityAvailabilitySupport() {
  availabilityUnsupported = false;
}

export function normalizeMatchCount(data) {
  const count = Number(data?.count);
  if (!data || !Number.isInteger(count) || count < 0) return null;
  const samples = (Array.isArray(data.samples) ? data.samples : [])
    .filter((item) => item && typeof item === 'object' && item.id != null)
    .slice(0, 6)
    .map((item) => ({
      id: String(item.id),
      name_vi: String(item.name_vi || item.name || ''),
      photo_url: typeof item.photo_url === 'string' && item.photo_url ? item.photo_url : null
    }));
  return { count, samples };
}

export async function downloadIcsFile(trip, items, langOrOptions = 'vi') {
  const lang = resolveExportLang(langOrOptions);
  const rawTripId = trip?.id ? String(trip.id) : 'chuyen-di';
  const safeTripId =
    rawTripId.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64) || 'chuyen-di';
  const safeItems = Array.isArray(items) ? items : [];
  const startDate = resolveTripStartDate(trip);

  if (isBackendEnabled() && typeof fetch === 'function') {
    try {
      // The session cookie identifies a signed-in owner; x-session-id covers guest trips.
      const headers = { 'x-session-id': getSessionId() };

      let res;
      if (safeItems.length > 0) {
        headers['Content-Type'] = 'application/json';
        withCsrfHeader('POST', headers);
        const exportOptions = {
          method: 'POST',
          headers,
          credentials: API_CREDENTIALS,
          body: JSON.stringify({
            id: safeTripId,
            title: trip?.title || 'Chuyến đi Sài Gòn',
            ...(startDate ? { start_date: startDate } : {}),
            items: safeItems.map((it) => ({
              place_name: String(it.place_name || 'Điểm tham quan'),
              day_number: Math.max(1, Number(it.day_number) || 1),
              start_time: String(it.start_time || '09:00'),
              end_time: String(it.end_time || '11:00'),
              address: it.address || null,
              description: placeDescription(it, lang) || null,
              estimated_cost: Math.max(0, Math.round(Number(it.estimated_cost) || 0)),
              is_indoor: Boolean(it.is_indoor)
            }))
          })
        };
        // Builds a file and stores nothing, so repeating it as a guest is safe.
        res = await fetchWithSession(
          () => fetch(`${API_BASE}/api/v1/calendar/export-ics`, exportOptions),
          { retryAsGuest: true }
        );
      } else if (trip?.id) {
        const query = startDate ? `?start_date=${encodeURIComponent(startDate)}` : '';
        res = await fetchWithSession(
          () =>
            fetch(`${API_BASE}/api/v1/calendar/ics/${encodeURIComponent(safeTripId)}${query}`, {
              method: 'GET',
              headers,
              credentials: API_CREDENTIALS
            }),
          { retryAsGuest: true }
        );
      }

      if (res && res.ok) {
        const icsText = await res.text();
        triggerBrowserIcsDownload(icsText, safeTripId);
        return { source: 'backend', icsText };
      }
    } catch {
      // Fallback to browser-side ICS generation when backend is unreachable
    }
  }

  const icsText = generateIcsContent(trip, safeItems, { lang });
  triggerBrowserIcsDownload(icsText, safeTripId);
  return { source: 'local', icsText };
}

export const api = {
  // =====================================================================
  // AUTH — FastAPI Backend (Khang) when VITE_USE_BACKEND=true, Mock Data when false
  // =====================================================================
  register: async ({ username, password } = {}) => {
    if (!isBackendEnabled()) {
      const cleanName = String(username || '').trim();
      if (cleanName.length < 3) {
        throw new ApiError('Tên đăng nhập cần tối thiểu 3 ký tự.', 'INVALID_USERNAME', 400);
      }
      const state = readState();
      const user = {
        id: `mock-user-${cleanName}`,
        username: cleanName,
        display_name: cleanName,
        has_password: true,
        has_recovery_code: true,
        email_verified: false
      };
      state.user = user;
      save(state);
      return {
        token: `mock-jwt-${cleanName}`,
        user,
        recovery_code: generateMockRecoveryCode()
      };
    }
    return request('POST', '/api/v1/auth/register', { username, password });
  },
  login: async ({ username, password } = {}) => {
    if (!isBackendEnabled()) {
      const cleanName = String(username || '').trim() || 'demo';
      const state = readState();
      const user = {
        id: `mock-user-${cleanName}`,
        username: cleanName,
        display_name: cleanName,
        has_password: true,
        has_recovery_code: true,
        email_verified: false
      };
      state.user = user;
      save(state);
      return { token: `mock-jwt-${cleanName}`, user };
    }
    return request('POST', '/api/v1/auth/login', { username, password });
  },
  loginWithGoogle: async (idToken) => {
    if (!isBackendEnabled()) {
      throw new ApiError('Google Sign-In is not available', 'GOOGLE_NOT_CONFIGURED', 0);
    }
    const token = typeof idToken === 'string' ? idToken.trim() : '';
    if (!token) {
      throw new ApiError('Google ID token is required', 'AUTH_GOOGLE_INVALID', 400);
    }
    return request('POST', '/api/v1/auth/google', { id_token: token });
  },
  getMe: async () => {
    if (!isBackendEnabled()) {
      // Mock mode mirrors the cookie API: no signed-in mock user means a guest (401).
      const state = readState();
      if (!state.user) throw new ApiError('Unauthorized', 'AUTH_REQUIRED', 401);
      return { user: state.user };
    }
    return request('GET', '/api/v1/auth/me');
  },
  // POST /auth/logout clears the httpOnly cookie (JS cannot); 204 resolves to null.
  logout: async () => {
    if (!isBackendEnabled()) {
      const state = readState();
      state.user = null;
      save(state);
      return null;
    }
    return request('POST', '/api/v1/auth/logout');
  },
  // One-time upgrade for visitors signed in before T-227: the backend turns the stored Bearer
  // token into the session cookie and returns { user }. The only request that sends Bearer.
  upgradeSession: async (legacyToken) => {
    const token = typeof legacyToken === 'string' ? legacyToken.trim() : '';
    if (!token) throw new ApiError('Missing token', 'AUTH_REQUIRED', 401);
    if (!isBackendEnabled()) {
      throw new ApiError('Unauthorized', 'AUTH_REQUIRED', 401);
    }
    return request('POST', '/api/v1/auth/session', null, { headers: { Authorization: `Bearer ${token}` } });
  },
  changePassword: async (payload) => {
    if (!isBackendEnabled()) {
      return { success: true };
    }
    // The backend rotates the session cookie itself; the token in the body is not stored.
    return request('POST', '/api/v1/auth/change-password', payload);
  },
  getAuthConfig: async () => {
    if (!isBackendEnabled()) {
      return { email_recovery_enabled: false };
    }
    try {
      const data = await request('GET', '/api/v1/auth/config');
      return { email_recovery_enabled: Boolean(data?.email_recovery_enabled) };
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return { email_recovery_enabled: false };
      }
      throw err;
    }
  },
  resetWithRecoveryCode: async ({ username, recovery_code, new_password } = {}) => {
    if (!isBackendEnabled()) {
      return { success: true, recovery_code: generateMockRecoveryCode() };
    }
    return requestRecovery('POST', '/api/v1/auth/reset-password/recovery-code', {
      username,
      recovery_code,
      new_password
    });
  },
  regenerateRecoveryCode: async ({ current_password } = {}) => {
    if (!isBackendEnabled()) {
      const state = readState();
      if (state.user) {
        state.user = { ...state.user, has_recovery_code: true };
        save(state);
      }
      return { recovery_code: generateMockRecoveryCode() };
    }
    return requestRecovery('POST', '/api/v1/auth/recovery-code', { current_password });
  },
  addEmail: async ({ email, current_password, id_token } = {}) => {
    const hasPassword = typeof current_password === 'string' && current_password.length > 0;
    const cleanIdToken = typeof id_token === 'string' ? id_token.trim() : '';
    const hasGoogleToken = cleanIdToken.length > 0;
    if (hasPassword && hasGoogleToken) {
      throw new ApiError(
        'Provide either current_password or id_token, not both',
        'AUTH_REAUTH_REQUIRED',
        401
      );
    }
    if (!isBackendEnabled()) {
      if (!hasPassword && !hasGoogleToken) {
        throw new ApiError('Reauthentication required', 'AUTH_REAUTH_REQUIRED', 401);
      }
      const cleanEmail = String(email || '').trim();
      const state = readState();
      if (state.user) {
        state.user = { ...state.user, pending_email: cleanEmail };
        save(state);
      }
      return { success: true, pending_email: cleanEmail };
    }
    const payload = { email };
    if (hasPassword) {
      payload.current_password = current_password;
    } else if (hasGoogleToken) {
      payload.id_token = cleanIdToken;
    }
    return requestRecovery('POST', '/api/v1/auth/email', payload);
  },
  verifyEmail: async ({ code } = {}) => {
    if (!isBackendEnabled()) {
      const state = readState();
      if (state.user) {
        const nextEmail = state.user.pending_email || state.user.email;
        state.user = {
          ...state.user,
          ...(nextEmail ? { email: nextEmail } : {}),
          pending_email: null,
          email_verified: true
        };
        save(state);
      }
      return { email_verified: true };
    }
    return requestRecovery('POST', '/api/v1/auth/email/verify', { code });
  },
  forgotPassword: async ({ email } = {}) => {
    if (!isBackendEnabled()) {
      return { success: true };
    }
    return requestRecovery('POST', '/api/v1/auth/forgot-password', { email });
  },
  resetPassword: async ({ token, new_password } = {}) => {
    if (!isBackendEnabled()) {
      return { success: true };
    }
    return requestRecovery('POST', '/api/v1/auth/reset-password', { token, new_password });
  },
  deleteAccount: async (payload) => {
    if (!isBackendEnabled()) {
      const state = readState();
      state.user = null;
      save(state);
      return { deleted: true };
    }
    return request('DELETE', '/api/v1/auth/me', payload);
  },

  // =====================================================================
  // SETTINGS — local only (no backend endpoint needed)
  // =====================================================================
  getSettings: async () => ({ settings: readState().settings }),
  updateSettings: async (settings) => {
    const state = readState();
    state.settings = { ...state.settings, ...settings };
    save(state);
    return { settings: state.settings };
  },

  // =====================================================================
  // AI — FastAPI Gemini AI (Lam) when VITE_USE_BACKEND=true, Mock Data when false
  // =====================================================================
  suggestTripConcept: async (payload = {}, { signal } = {}) => {
    if (signal?.aborted) throw createAbortError();
    if (!isBackendEnabled()) {
      const days = Math.min(14, Math.max(1, Number(payload.days) || 2));
      const budget = Number(payload.budget) || 3000000;
      const districts = Array.isArray(payload.districts) && payload.districts.length
        ? payload.districts.slice(0, 5)
        : ['Quận 1', 'Quận 3'];
      const highlights = mockDistrictPlaces(PLACES, districts)
        .slice(0, 3)
        .map((p) => p.place_name);
      return {
        summary: `Gợi ý lịch trình ${days} ngày tại TP.HCM khám phá ${districts.join(', ')} với ngân sách ${budget.toLocaleString('vi-VN')} VND.`,
        highlights,
        recommended_districts: districts,
        route_overview: districts.join(' → '),
        confirmation_question: 'Bạn có đồng ý với concept lịch trình này không?',
      };
    }
    return postAiRequest('/ai/concept', payload, { signal });
  },
  generateAiItinerary: async (payload = {}, { signal } = {}) => {
    if (signal?.aborted) throw createAbortError();
    if (!isBackendEnabled()) {
      const days = Math.min(14, Math.max(1, Number(payload.days) || 2));
      const placesPerDay = Math.min(6, Math.max(3, Number(payload.places_per_day) || 4));
      const items = makeRequestedItinerary({ ...payload, start_location: payload.start_location || 'Quận 1' }, days, placesPerDay);
      return { itinerary_items: items };
    }
    return postAiRequest('/ai/generate', payload, { signal });
  },
  // T-216: "Thêm lựa chọn" gửi exclude_place_ids (phương án đã hiện + các điểm khác của lịch)
  // để backend không trả lại; hết điểm cùng loại thì backend trả 404 SWAP_NO_ALTERNATIVES.
  suggestPlaceSwaps: async (payload = {}) => {
    const excludeIds = swapExcludeIds(null, [], payload.exclude_place_ids);
    if (!isBackendEnabled()) {
      const current = payload.current_item || {};
      const excluded = new Set(excludeIds);
      const alternatives = PLACES
        .filter((p) => p.place_name !== current.place_name && !excluded.has(p.place_id))
        .sort((a, b) => Number(b.district === current.district) - Number(a.district === current.district))
        .slice(0, 3)
        .map((p) => ({
          ...p,
          opening_hours: ['08:00 - 21:00'],
          suggested_duration: 60,
          replacement_reason: `Cùng khu vực ${p.district}; chi phí dự kiến ${(p.estimated_cost || 0).toLocaleString('vi-VN')} VND.`,
        }));
      if (!alternatives.length) {
        throw new ApiError('SWAP_NO_ALTERNATIVES', 'SWAP_NO_ALTERNATIVES', 404);
      }
      return { alternatives };
    }
    return postAiRequest('/ai/swap', { ...payload, exclude_place_ids: excludeIds });
  },

  // T-216: tìm sẵn 2–3 phương án đổi cho mọi điểm của lịch đã lưu (backend gom 1 lượt AI và
  // không trừ lượt đổi điểm). Chạy không backend thì trả null: modal tự gọi /ai/swap như trước.
  prefetchSwapOptions: async (tripId, { signal } = {}) => {
    const id = String(tripId ?? '').trim();
    // /trip/demo is built on the fly (id "demo"), not stored, so the backend would answer 404.
    if (!isBackendEnabled() || !id || id === 'demo') return null;
    return postAiRequest('/ai/swap-prefetch', { trip_id: id }, { signal });
  },

  // =====================================================================
  // PLACES — FastAPI Places (Đạt) when VITE_USE_BACKEND=true, Mock Data when false
  // =====================================================================
  searchPlaces: async ({ q = '', district = '', category = '', is_indoor, limit = 20 } = {}) => {
    if (!isBackendEnabled()) {
      const kw = String(q || '').trim().toLowerCase();
      const dist = String(district || '').replace(/^tp\.\s*/i, '').trim().toLowerCase();
      const cat = String(category || '').trim().toLowerCase();
      const results = PLACES.filter((p) => {
        if (kw && !p.place_name.toLowerCase().includes(kw) && !(p.description || '').toLowerCase().includes(kw)) return false;
        if (dist && !p.district.toLowerCase().includes(dist)) return false;
        if (cat && p.category.toLowerCase() !== cat) return false;
        if (typeof is_indoor === 'boolean' && Boolean(p.is_indoor) !== is_indoor) return false;
        return true;
      }).slice(0, Number(limit) || 20);
      return { total: results.length, results };
    }
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (district) params.set('district', district);
    if (category) params.set('category', category);
    if (typeof is_indoor === 'boolean') params.set('is_indoor', String(is_indoor));
    if (limit) params.set('limit', String(limit));
    return request('GET', `/api/v1/places/search?${params.toString()}`);
  },
  // T-044/T-045: đếm địa điểm hợp gu. Endpoint tuỳ chọn — tắt backend, 404 hay lỗi đều trả null
  // để UI ẩn bộ đếm, không báo lỗi. Gọi không kèm token: đây là dữ liệu catalog công khai.
  listDistricts,
  matchCount: async ({ interests = [], districts = [] } = {}) => {
    if (!isBackendEnabled() || matchCountUnsupported) return null;
    const cleanInterests = (Array.isArray(interests) ? interests : []).filter(Boolean);
    if (cleanInterests.length === 0) return null;
    const params = new URLSearchParams({ interests: cleanInterests.join(',') });
    const cleanDistricts = (Array.isArray(districts) ? districts : []).filter(Boolean);
    if (cleanDistricts.length) params.set('districts', cleanDistricts.join(','));
    try {
      const res = await fetch(`${API_BASE}/api/v1/places/match-count?${params.toString()}`);
      if (res.status === 404) {
        matchCountUnsupported = true;
        return null;
      }
      if (!res.ok) return null;
      return normalizeMatchCount(await res.json());
    } catch {
      return null;
    }
  },
  activityAvailability: async ({ districts = [] } = {}) => {
    if (!isBackendEnabled() || availabilityUnsupported) return null;
    const params = new URLSearchParams();
    const cleanDistricts = (Array.isArray(districts) ? districts : []).filter(Boolean);
    if (cleanDistricts.length) params.set('districts', cleanDistricts.join(','));
    try {
      const res = await fetch(`${API_BASE}/api/v1/places/activity-availability?${params.toString()}`);
      if (res.status === 404) {
        availabilityUnsupported = true;
        return null;
      }
      if (!res.ok) return null;
      return normalizeAvailability(await res.json());
    } catch {
      return null;
    }
  },
  getNearbyPlaces: async ({ lat, lng, radius_km = 2, limit = 10 } = {}) => {
    if (!isBackendEnabled()) {
      const results = PLACES.slice(0, Number(limit) || 10);
      return { total: results.length, results };
    }
    const params = new URLSearchParams({
      lat: String(lat ?? 10.7769),
      lng: String(lng ?? 106.7009),
      radius_km: String(radius_km),
      limit: String(limit),
    });
    return request('GET', `/api/v1/places/nearby?${params.toString()}`);
  },
  getPlaceDetail: async (placeId) => {
    if (!isBackendEnabled()) {
      const found = PLACES.find((p) => p.place_id === placeId || p.id === placeId) || null;
      return found;
    }
    return request('GET', `/api/v1/places/${placeId}`);
  },

  // =====================================================================
  // TRIPS — FastAPI Trips (Khang) when VITE_USE_BACKEND=true, Mock Data when false
  // =====================================================================
  createTrip: async (payload = {}, { signal } = {}) => {
    if (signal?.aborted) throw createAbortError();
    const days = Math.min(14, Math.max(1, Number(payload.days) || 3));
    const placesPerDay = Math.min(6, Math.max(3, Number(payload.places_per_day) || 4));
    const seed = Math.floor(Math.random() * PLACES.length);
    const memberCount = Number(payload.member_count) || ((payload.companion || payload.group_type) === 'solo' ? 1 : 4);
    const companion = payload.companion || payload.group_type || (memberCount === 1 ? 'solo' : 'group');
    const specialNotes = Array.isArray(payload.special_notes)
      ? payload.special_notes.map((s) => String(s ?? '').trim()).filter(Boolean).join(', ') || null
      : typeof payload.special_notes === 'string'
        ? payload.special_notes.trim() || null
        : null;
    const items = Array.isArray(payload.itinerary_items) && payload.itinerary_items.length
      ? payload.itinerary_items
      : makeRequestedItinerary(payload, days, placesPerDay, seed);

    const warnings = Object.fromEntries(['budget_warning', 'district_warning', 'meal_warning']
      .filter(key => typeof payload[key] === 'string').map(key => [key, payload[key]]));
    const body = {
      title: payload.title || `Khám phá Sài Gòn ${days} ngày`,
      days,
      budget: Number(payload.budget) || 5000000,
      places_per_day: placesPerDay,
      companion,
      member_count: memberCount,
      transport_mode: payload.transport_mode || 'grab_bike',
      districts: payload.districts || [],
      pace: payload.pace || 'moderate',
      special_notes: specialNotes,
      start_time: payload.start_time || payload.day_start || '08:00',
      end_time: payload.end_time || payload.day_end || '21:30',
      start_location: payload.start_location || 'Quận 1, TP. Hồ Chí Minh',
      ...(payload.start_lat !== null && payload.start_lat !== undefined && Number.isFinite(Number(payload.start_lat))
        ? { start_lat: Number(payload.start_lat) }
        : {}),
      ...(payload.start_lng !== null && payload.start_lng !== undefined && Number.isFinite(Number(payload.start_lng))
        ? { start_lng: Number(payload.start_lng) }
        : {}),
      preferences: payload.preferences || ['food', 'culture'],
      travel_date: payload.travel_date || null, // T-079: live reminders anchor to this date
      itinerary_items: items,
    };

    if (!isBackendEnabled()) {
      const id = nextId();
      const summary = budgetFor({ budget: body.budget, days }, items);
      const mockTrip = {
        id,
        ...body,
        ...warnings,
        status: 'completed',
        created_at: new Date().toISOString(),
        cover_photo: items[0]?.photo_url || photo('trip-palace.jpg'),
        cover_place_name: items[0]?.place_name || 'Sài Gòn',
        total_estimated: summary.total_estimated,
        place_count: items.length,
        is_shared: false,
      };
      cacheBackendTrip(mockTrip, items);
      return mockTrip;
    }

    const trip = await request('POST', '/api/v1/trips/', body, { signal });
    cacheBackendTrip({ ...trip, ...warnings }, items);
    return trip;
  },

  listTrips: async () => {
    if (!isBackendEnabled()) {
      const state = readState();
      const trips = Object.values(state.trips || {}).map((entry) => entry.trip);
      return { trips };
    }
    const storeMod = await loadOfflineStore();
    const initialScope = getActiveOfflineScope();
    const existingList =
      storeMod && initialScope ? await storeMod.listOfflineTrips({ scope: initialScope }) : null;

    try {
      const data = await requestWithSavedFallbackTimeout(
        'GET',
        '/api/v1/trips/me',
        Boolean(existingList)
      );
      const ownerWithAccount = Array.isArray(data?.trips)
        ? data.trips.find((t) => t?.user_id !== undefined && t?.user_id !== null && String(t.user_id).trim() !== '')
        : null;
      if (ownerWithAccount) {
        setSessionHint(true);
        await syncOfflineAuthUser({ id: ownerWithAccount.user_id }, { clearLocalBackendCache: false }).catch(() => {});
      }
      const scopeNow = getActiveOfflineScope();
      if (storeMod && scopeNow && Array.isArray(data?.trips)) {
        await storeMod.reconcileOfflineTripList(data.trips, { scope: scopeNow }).catch(() => {});
      }
      return { ...data, offlineMeta: null };
    } catch (err) {
      if (storeMod?.shouldUseOfflineFallback(err)) {
        const scopeNow = getActiveOfflineScope();
        const saved =
          existingList ||
          (scopeNow ? await storeMod.listOfflineTrips({ scope: scopeNow }) : null);
        if (saved) {
          return {
            ...saved,
            offlineMeta: {
              ...saved.offlineMeta,
              reason: classifyOfflineReason(err),
              status: Number(err?.status) || 0
            }
          };
        }
      }
      throw err;
    }
  },

  getTrip: getBackendTrip,

  // T-218: expenses, day anchors and packing of a trip (owner only, never shared).
  getTripCompanion: async (id) => {
    if (!isBackendEnabled()) {
      const local = getLocalTripData(id);
      return { companion: local.companion, budget_summary: local.budget_summary };
    }
    return request('GET', `/api/v1/trips/${id}/companion`);
  },

  updateTripCompanion: async (id, patch = {}) => {
    if (!isBackendEnabled()) return updateLocalCompanion(id, patch);
    const res = await request('PATCH', `/api/v1/trips/${id}/companion`, patch);
    const scope = getActiveOfflineScope();
    if (scope) {
      loadOfflineStore()
        .then((m) =>
          m?.updateSavedOfflineTrip(
            id,
            {
              companion: res?.companion || patch,
              ...(res?.budget_summary ? { budget_summary: res.budget_summary } : {})
            },
            { scope }
          )
        )
        .catch(() => {});
    }
    return res;
  },

  updateTrip: async (id, updates) => {
    if (!isBackendEnabled()) {
      const entry = record(id);
      const updatedTrip = { ...entry.trip, ...updates };
      const nextItems = Array.isArray(updates?.itinerary_items) ? updates.itinerary_items : entry.items;
      cacheBackendTrip(updatedTrip, nextItems);
      return updatedTrip;
    }
    const trip = await request('PUT', `/api/v1/trips/${id}`, updates);
    const state = readState();
    if (state.trips?.[id]) {
      cacheBackendTrip(trip, state.trips[id].items || []);
    }
    const scope = getActiveOfflineScope();
    if (scope) {
      loadOfflineStore()
        .then((m) =>
          m?.updateSavedOfflineTrip(
            id,
            {
              trip,
              ...(Array.isArray(updates?.itinerary_items)
                ? { itinerary_items: updates.itinerary_items }
                : {})
            },
            { scope }
          )
        )
        .catch(() => {});
    }
    return trip;
  },

  deleteTrip: async (id) => {
    if (!isBackendEnabled()) {
      const state = readState();
      if (state.trips?.[id]) {
        delete state.trips[id];
        save(state);
      }
      return { deleted: true };
    }
    const res = await request('DELETE', `/api/v1/trips/${id}`);
    const storeMod = await loadOfflineStore();
    await storeMod?.removeOfflineTrip(id).catch(() => {});
    return res;
  },

  duplicateTrip: async (id) => {
    if (!isBackendEnabled()) {
      const entry = record(id);
      const newId = nextId();
      const clonedTrip = {
        ...entry.trip,
        id: newId,
        title: `${entry.trip.title} (Bản sao)`,
        created_at: new Date().toISOString(),
        is_shared: false,
      };
      const clonedItems = (entry.items || []).map(stripCheckinFields);
      cacheBackendTrip(clonedTrip, clonedItems);
      return { id: newId, new_trip_id: newId, trip: clonedTrip };
    }
    return request('POST', `/api/v1/trips/${id}/clone`);
  },

  createShareLink: async (id) => {
    if (!isBackendEnabled()) {
      const state = readState();
      const entry = record(id);
      const token = `share-${id}`;
      entry.trip.is_shared = true;
      entry.trip.share_token = token;
      state.shares = { ...(state.shares || {}), [token]: id };
      save(state);
      return { share_token: token, share_url: `${typeof window !== 'undefined' ? window.location.origin : ''}/shared/${token}` };
    }
    return request('POST', `/api/v1/trips/${id}/share`);
  },

  revokeShareLink: async (id) => {
    if (!isBackendEnabled()) {
      const state = readState();
      const entry = record(id);
      const token = entry.trip.share_token || `share-${id}`;
      entry.trip.is_shared = false;
      delete entry.trip.share_token;
      if (state.shares) delete state.shares[token];
      save(state);
      return { revoked: true };
    }
    return request('DELETE', `/api/v1/trips/${id}/share`);
  },

  getSharedTrip: async (token) => {
    if (!isBackendEnabled()) {
      const state = readState();
      const tripId = state.shares?.[token] || (String(token).startsWith('share-') ? String(token).slice(6) : 'demo');
      const local = getLocalTripData(tripId);
      const publicItems = (local.itinerary_items || []).map(stripCheckinFields);
      return { ...local, itinerary_items: publicItems };
    }
    return request('GET', `/api/v1/trips/shared/${token}`);
  },

  cloneSharedTrip: async (token) => {
    if (!isBackendEnabled()) {
      const shared = await api.getSharedTrip(token);
      return api.duplicateTrip(shared.trip.id);
    }
    return request('POST', `/api/v1/trips/shared/${token}/clone`);
  },

  // =====================================================================
  // NOTIFICATIONS (T-069a contract). Offline mode has no server feed.
  // =====================================================================
  listNotifications: async ({ limit = 30, offset = 0 } = {}) => {
    if (!isBackendEnabled()) {
      return { items: [], total: 0, unread_count: 0, limit, offset, has_more: false };
    }
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    return request('GET', `/api/v1/notifications?${query}`);
  },

  markNotificationRead: async (id) => {
    if (!isBackendEnabled()) return { id, is_read: true, unread_count: 0 };
    return request('POST', `/api/v1/notifications/${encodeURIComponent(id)}/read`);
  },

  markAllNotificationsRead: async () => {
    if (!isBackendEnabled()) return { updated: 0, unread_count: 0 };
    return request('POST', '/api/v1/notifications/read-all');
  },

  getSystemStatus: async () => {
    if (!isBackendEnabled()) return null;
    return request('GET', '/api/v1/system/status');
  },

  // =====================================================================
  // BILLING & SUBSCRIPTIONS (G1 — T-101a/b contract)
  // =====================================================================
  getBillingPlans: async () => {
    if (!isBackendEnabled()) return clonePlansResponse();
    return request('GET', '/api/v1/billing/plans');
  },

  getBillingMe: async () => {
    if (!isBackendEnabled()) return defaultFreeEntitlements();
    return request('GET', '/api/v1/billing/me');
  },

  createBillingCheckout: async ({ plan_code, billing, idempotencyKey } = {}) => {
    const key = idempotencyKey || generateIdempotencyKey();
    if (!isBackendEnabled()) {
      const allowedCycles = billing === 'monthly' || billing === 'yearly';
      const planDef =
        plan_code === 'plus' ? DEFAULT_PLANS.find((item) => item.code === 'plus') : null;
      const price = allowedCycles ? planDef?.prices?.[billing] : null;
      if (!planDef || !price) {
        throw new ApiError('Invalid billing plan or cycle', 'BILLING_INVALID_PLAN', 422);
      }
      const state = readState();
      const paymentId = `mock-pay-${Date.now().toString(36)}`;
      const payment = {
        id: paymentId,
        plan_code,
        plan_name_vi: planDef.name_vi,
        plan_name_en: planDef.name_en,
        billing,
        amount_vnd: price.amount_vnd,
        duration_days: price.duration_days,
        provider: 'mock',
        status: 'pending',
        provider_ref: `mock_${paymentId}`,
        checkout_url: `/billing/checkout/${paymentId}`,
        created_at: new Date().toISOString(),
        paid_at: null
      };
      state.billingPayments = [payment, ...(state.billingPayments || [])];
      save(state);
      return {
        payment_id: payment.id,
        checkout_url: payment.checkout_url,
        status: payment.status,
        plan_code: payment.plan_code,
        billing: payment.billing,
        amount_vnd: payment.amount_vnd,
        provider: payment.provider
      };
    }
    return request(
      'POST',
      '/api/v1/billing/checkout',
      { plan_code, billing },
      { 'Idempotency-Key': key }
    );
  },

  getBillingPayments: async () => {
    if (!isBackendEnabled()) {
      const state = readState();
      const payments = Array.isArray(state.billingPayments) ? state.billingPayments : [];
      return { payments, total: payments.length };
    }
    return request('GET', '/api/v1/billing/payments');
  },

  getBillingPayment: async (paymentId) => {
    if (!isBackendEnabled()) {
      const state = readState();
      const found = (state.billingPayments || []).find((item) => item.id === paymentId);
      if (!found) throw new ApiError('Payment not found', 'PAYMENT_NOT_FOUND', 404);
      return found;
    }
    return request('GET', `/api/v1/billing/payments/${encodeURIComponent(paymentId)}`);
  },

  completeMockPayment: async (paymentId, result) => {
    if (!isBackendEnabled()) {
      const state = readState();
      const list = Array.isArray(state.billingPayments) ? state.billingPayments : [];
      const target = list.find((item) => item.id === paymentId);
      if (!target) throw new ApiError('Payment not found', 'PAYMENT_NOT_FOUND', 404);
      const now = new Date();
      target.status = result === 'success' ? 'paid' : 'failed';
      target.paid_at = result === 'success' ? now.toISOString() : null;
      save(state);
      const subscription =
        result === 'success'
          ? {
              id: `mock-sub-${Date.now().toString(36)}`,
              plan_code: target.plan_code,
              status: 'active',
              started_at: now.toISOString(),
              expires_at: new Date(
                now.getTime() + (target.duration_days || 30) * 86_400_000
              ).toISOString(),
              payment_id: target.id
            }
          : null;
      return {
        payment: target,
        subscription,
        plan: result === 'success' ? target.plan_code : 'free'
      };
    }
    return request('POST', `/api/v1/billing/mock/${encodeURIComponent(paymentId)}/complete`, {
      result
    });
  },

  // =====================================================================
  // LOCAL-ONLY operations (used by other team members' components)
  // =====================================================================
  // Lấy danh sách địa điểm thay thế tương đương
  getAlternatives: (item) => {
    const sameCat = PLACES.filter(
      (p) => p.category === item.category && p.place_name !== item.place_name
    );
    const sameDist = PLACES.filter(
      (p) => p.district === item.district && p.place_name !== item.place_name && !sameCat.some((c) => c.place_id === p.place_id)
    );
    const others = PLACES.filter(
      (p) => p.place_name !== item.place_name && !sameCat.some((c) => c.place_id === p.place_id) && !sameDist.some((d) => d.place_id === p.place_id)
    );
    return [...sameCat, ...sameDist, ...others].slice(0, 4);
  },

  // Lấy danh sách địa điểm trong nhà cùng quận/gần nhất cho chế độ Trời mưa
  getIndoorAlternatives: async (stop, excludeStopsOrIds = []) => {
    const rawExcludes = Array.isArray(excludeStopsOrIds) ? excludeStopsOrIds : [];
    const excludedIds = new Set(
      [
        stop?.place_id,
        stop?.id,
        ...rawExcludes.map((entry) =>
          entry && typeof entry === 'object' ? entry.place_id || entry.id : entry
        )
      ].filter(Boolean)
    );
    const excludedNames = [
      stop?.place_name,
      stop?.name_vi,
      stop?.name,
      ...rawExcludes.flatMap((entry) =>
        entry && typeof entry === 'object' ? [entry.place_name, entry.name_vi, entry.name] : []
      )
    ]
      .map((value) => String(value || '').trim())
      .filter(Boolean);
    const targetDistrict = String(stop?.district || '').trim().toLowerCase();
    const stopCoords = resolvePointCoords(stop);

    const normalizeIndoorCandidate = (p) => {
      const pid = p.place_id || p.id;
      const pname = p.place_name || p.name_vi || p.name;
      const candCoords = resolvePointCoords(p);
      const distKm =
        stopCoords && candCoords
          ? estimateRoadDistanceKm(stopCoords.lat, stopCoords.lng, candCoords.lat, candCoords.lng)
          : null;
      const descriptionI18n = normalizeDescriptionI18n(p.description_i18n ?? p.descriptionI18n);
      const normalized = {
        ...p,
        place_id: pid,
        place_name: pname,
        editorial_score: p.editorial_score ?? p.average_rating ?? p.rating ?? 4.6,
        is_indoor: true,
        estimated_cost: Number(p.estimated_cost ?? p.entry_fee_vnd ?? 0),
        description: p.description || '',
        photo_url: p.photo_url || '',
        distance_km: distKm,
        distance_note:
          distKm != null
            ? distKm < 1
              ? `Cách ~${Math.max(50, Math.round(distKm * 1000))}m · Trong nhà`
              : `Cách ~${distKm.toFixed(1)} km · Trong nhà`
            : `${p.district || 'Sài Gòn'} · Trong nhà`
      };
      if (descriptionI18n) normalized.description_i18n = descriptionI18n;
      else delete normalized.description_i18n;
      delete normalized.descriptionI18n;
      return normalized;
    };

    const pickBest = (pool) => {
      const seenIds = new Set();
      const seenNames = [];
      const filtered = [];
      for (const raw of pool) {
        if (!raw || typeof raw !== 'object' || !raw.is_indoor || raw.is_active === false) {
          continue;
        }
        const pid = raw.place_id || raw.id;
        const candNames = [raw.place_name, raw.name_vi, raw.name]
          .map((value) => String(value || '').trim())
          .filter(Boolean);
        const primaryName = candNames[0];
        if (!primaryName) continue;
        if (pid && (excludedIds.has(pid) || seenIds.has(pid))) continue;
        if (candNames.some((cName) => excludedNames.some((exName) => namesMatch(cName, exName)))) {
          continue;
        }
        if (candNames.some((cName) => seenNames.some((sName) => namesMatch(cName, sName)))) {
          continue;
        }
        if (pid) seenIds.add(pid);
        seenNames.push(...candNames);
        filtered.push(normalizeIndoorCandidate(raw));
      }
      filtered.sort((a, b) => {
        const aSameDist = targetDistrict && String(a.district || '').trim().toLowerCase() === targetDistrict ? 1 : 0;
        const bSameDist = targetDistrict && String(b.district || '').trim().toLowerCase() === targetDistrict ? 1 : 0;
        if (aSameDist !== bSameDist) return bSameDist - aSameDist;
        const aDist = a.distance_km ?? 999;
        const bDist = b.distance_km ?? 999;
        if (aDist !== bDist) return aDist - bDist;
        return Number(b.editorial_score || 0) - Number(a.editorial_score || 0);
      });
      return filtered.slice(0, 4);
    };

    if (isBackendEnabled()) {
      try {
        const params = new URLSearchParams({ is_indoor: 'true', limit: '40' });
        if (stop?.district) params.set('district', stop.district);
        const res = await request('GET', `/api/v1/places/search?${params.toString()}`);
        const pool = Array.isArray(res?.results) ? res.results : [];
        let ranked = pickBest(pool);
        if (ranked.length < 3 && stop?.district) {
          const wideParams = new URLSearchParams({ is_indoor: 'true', limit: '50' });
          const wideRes = await request('GET', `/api/v1/places/search?${wideParams.toString()}`);
          const widePool = Array.isArray(wideRes?.results) ? wideRes.results : [];
          ranked = pickBest([...pool, ...widePool]);
        }
        if (ranked.length > 0) return ranked;
      } catch {
        // Fallback cleanly to local catalog below
      }
    }

    return pickBest(PLACES);
  },

  // Đổi địa điểm trực tiếp trên giao diện (kèm tính lại khoảng cách & cước 2 chặng liền kề)
  swapPlace: async (tripId, dayNumber, orderIndex, replacement) => {
    const data = await getBackendTrip(tripId);
    const trip = data.trip || {};
    const swapped = replaceStopAt(
      data.itinerary_items || [],
      dayNumber,
      orderIndex,
      replacement
    );
    const nextItems = recalculateDayTransits(swapped, dayNumber, {
      defaultMode: trip.transport_mode || 'grab_bike',
      memberCount: trip.member_count || 1,
      startPoint: { lat: trip.start_lat, lng: trip.start_lng }
    });
    return saveBackendItems(tripId, nextItems);
  },

  // Đánh dấu đã ghé thăm (Check-in Companion - chỉ khóa 1 chiều, đã check-in không cho sửa)
  toggleVisited: async (tripId, dayNumber, orderIndex) => {
    const data = await getBackendTrip(tripId);
    const target = (data.itinerary_items || []).find(
      (it) => Number(it.day_number) === Number(dayNumber) && Number(it.order_index) === Number(orderIndex)
    );
    if (!target) throw new ApiError('Trip item not found', 'TRIP_ITEM_NOT_FOUND', 404);
    if (target.visited) {
      throw new ApiError('Stop is already checked in and locked', 'ITEM_VISITED_LOCKED', 409);
    }
    return updateBackendItem(tripId, dayNumber, orderIndex, { visited: true });
  },

  // Chốt / Chấp nhận địa điểm trong lịch trình (Accept stop)
  toggleAcceptPlace: async (tripId, dayNumber, orderIndex) => {
    const data = await getBackendTrip(tripId);
    const target = (data.itinerary_items || []).find(
      (it) => Number(it.day_number) === Number(dayNumber) && Number(it.order_index) === Number(orderIndex)
    );
    if (!target) throw new ApiError('Trip item not found', 'TRIP_ITEM_NOT_FOUND', 404);
    if (target.visited) {
      throw new ApiError('Stop is already checked in and locked', 'ITEM_VISITED_LOCKED', 409);
    }
    return updateBackendItem(tripId, dayNumber, orderIndex, { is_accepted: !target.is_accepted });
  },

  // Lưu ảnh và ghi chú check-in thực tế
  saveCheckin: async (tripId, dayNumber, orderIndex, { photoUrl, note } = {}) => {
    const data = await getBackendTrip(tripId);
    const target = (data.itinerary_items || []).find(
      (it) => Number(it.day_number) === Number(dayNumber) && Number(it.order_index) === Number(orderIndex)
    );
    if (!target) throw new ApiError('Trip item not found', 'TRIP_ITEM_NOT_FOUND', 404);
    if (target.visited) {
      throw new ApiError('Stop is already checked in and locked', 'ITEM_VISITED_LOCKED', 409);
    }
    return updateBackendItem(tripId, dayNumber, orderIndex, {
      visited: true,
      ...(photoUrl ? { photo_url: photoUrl } : {}),
      ...(note ? { note } : {})
    });
  },

  // Ước tính cước 3 hãng xe (Grab / Xanh SM / Be) từ Backend (giá ước tính)
  estimateTransit: async ({
    originLat,
    originLng,
    destLat,
    destLng,
    isRaining = false,
    currentTime = null
  } = {}) => {
    if (isBackendEnabled()) {
      return request('POST', '/api/v1/transit/estimate', {
        origin_lat: Number(originLat),
        origin_lng: Number(originLng),
        dest_lat: Number(destLat),
        dest_lng: Number(destLng),
        is_raining: Boolean(isRaining),
        ...(currentTime ? { current_time: currentTime } : {})
      });
    }

    const straightKm = haversineKm(originLat, originLng, destLat, destLng);
    const distance = estimateRoadDistanceKm(originLat, originLng, destLat, destLng);
    const walk = distance <= AUTO_WALK_MAX_KM;
    const rush = Boolean(currentTime && currentTime >= '17:00' && currentTime < '19:00');
    const buffer = rush ? 20 : 0;
    const duration = Math.max(walk ? 2 : 5, Math.round(distance * 60 / (walk ? 5 : 20))) + buffer;
    const providers = estimateBrandFares(distance, { isRaining }).map((quote) => {
      const minutes = (speed) => (distance ? Math.max(5, Math.round(distance * 60 / speed)) : 0) + buffer;
      return {
        id: quote.id, name: quote.brand, bike_type: quote.bikeType, car_type: quote.carType,
        bike_fare_vnd: quote.bikeFareVnd, car_fare_vnd: quote.carFarePerCarVnd,
        bike_duration_min: minutes(22), car_duration_min: minutes(18), duration_min: minutes(22)
      };
    });
    const summary = {
      mode: walk && !isRaining ? 'walk' : 'ride',
      straight_distance_km: Math.round(straightKm * 1000) / 1000,
      distance_km: distance, duration_min: duration,
      estimated_fare_vnd: isRaining ? providers[0].car_fare_vnd : walk ? 0 : providers[0].bike_fare_vnd,
      is_rush_hour: rush, is_rain_mode: Boolean(isRaining), providers
    };
    return { ...summary, label: formatTransitLabel(summary) };
  },

  // Gọi API thích ứng kịch bản Trời mưa / Giờ cao điểm
  adaptTransit: async ({
    items = [],
    dayNumber = null,
    isRaining = false,
    isTraffic = false,
    currentTime = null,
    replaceOutdoor = true,
    memberCount = 1,
    defaultTransportMode = 'grab_bike'
  } = {}) => {
    return request('POST', '/api/v1/transit/adapt', {
      items,
      ...(dayNumber != null ? { day_number: Number(dayNumber) } : {}),
      is_raining: Boolean(isRaining),
      is_traffic: Boolean(isTraffic),
      ...(currentTime ? { current_time: currentTime } : {}),
      replace_outdoor: Boolean(replaceOutdoor),
      member_count: memberCount,
      default_transport_mode: defaultTransportMode
    });
  },

  applyRainMode: (tripId, day, enabled, options) =>
    applyDayAdaptation(tripId, day, { ...options, isRaining: enabled }),
  applyTrafficMode: (tripId, day, enabled, options) =>
    applyDayAdaptation(tripId, day, { ...options, isTraffic: enabled }),

  // T-220: gợi ý thay thế cho Trời mưa / Giờ cao điểm / Tối ưu chi phí, lấy từ catalog thật
  // (cùng loại, mở cửa đúng giờ ghé, trong quận đã chọn hoặc gần điểm trước/sau). Không gọi AI.
  // Tắt backend thì không có catalog để gợi ý: trả danh sách rỗng, không bịa địa điểm.
  getAdaptiveAlternatives: async ({
    mode, dayNumber, targetOrderIndex = null, items = [], memberCount = 1, districts = [], limit = 3
  } = {}) => {
    if (!isBackendEnabled()) return { mode, targets: [] };
    return request('POST', '/api/v1/transit/alternatives', {
      mode,
      day_number: Number(dayNumber),
      ...(targetOrderIndex != null ? { target_order_index: Number(targetOrderIndex) } : {}),
      items,
      districts,
      member_count: Math.max(1, Number(memberCount) || 1),
      limit
    });
  },

  // T-264: rain forecast for trip dates (T-266, max 31 days). No backend → no forecast.
  getWeather: async ({ startDate, endDate }) => {
    if (!isBackendEnabled()) return null;
    return request('GET', `/api/v1/weather?start_date=${startDate}&end_date=${endDate}`);
  },

  // Tối ưu chi phí: thay 1 điểm bằng điểm catalog cùng loại, rẻ hơn (tổng vé + di chuyển phải giảm)
  optimizeBudget: async (tripId, dayNumber, targetOrderIndex, replacement) => {
    const data = await getBackendTrip(tripId);
    const items = (data.itinerary_items || []).map((it) => ({ ...it }));
    const memberCount = Math.max(1, Number(data.trip?.member_count || 1));
    const defaultTransportMode = data.trip?.transport_mode || 'grab_bike';

    const startPoint = { lat: data.trip?.start_lat, lng: data.trip?.start_lng };
    const options = { memberCount, defaultTransportMode, startPoint };
    const targetIdx = items.findIndex(
      (it) => Number(it.day_number) === Number(dayNumber) && Number(it.order_index) === Number(targetOrderIndex)
    );
    if (targetIdx === -1) throw new ApiError('Trip item not found', 'TRIP_ITEM_NOT_FOUND', 404);
    const original = items[targetIdx];
    if (original.visited) {
      throw new ApiError('Điểm dừng đã check-in không thể thay đổi.', 'ITEM_VISITED_LOCKED', 409);
    }
    const place = toCatalogReplacement(replacement);
    if (!place.place_id) {
      throw new ApiError('Replacement place is required', 'BUDGET_NO_SAVINGS', 409);
    }
    const newCost = Math.max(0, Number(place.estimated_cost) || 0);
    if (newCost >= Number(original.estimated_cost || 0)) {
      throw new ApiError('Stop already costs less than the replacement', 'BUDGET_ALREADY_OPTIMAL', 409);
    }
    const neighbors = findDayAdjacentStops(items, targetIdx);
    const prevStop = neighbors.prevStop || (original.transit_info && startPoint);
    const nextStop = neighbors.nextStop;
    const checkNext = Boolean(nextStop && !nextStop.visited && nextStop.transit_info);

    const beforeTotal =
      Number(original.estimated_cost || 0) * memberCount +
      effectiveLegFare(original.transit_info, memberCount) +
      (checkNext ? effectiveLegFare(nextStop.transit_info, memberCount) : 0);

    // Keeps the stop's time, meal and order; only the place changes.
    const nextDescription = typeof place.description === 'string' ? place.description : '';
    const nextDescriptionI18n = normalizeDescriptionI18n(
      place.description_i18n ?? place.descriptionI18n
    );
    const replacedStop = {
      ...stripCheckinFields(original),
      ...place,
      description: nextDescription,
      estimated_cost: newCost
    };
    if (nextDescriptionI18n) {
      replacedStop.description_i18n = nextDescriptionI18n;
    } else {
      delete replacedStop.description_i18n;
    }
    delete replacedStop.descriptionI18n;

    if (prevStop) {
      replacedStop.transit_info = await recomputeLegTransit(
        prevStop,
        replacedStop,
        replacedStop.transit_info,
        options
      );
    }

    const nextTransitAfter = checkNext
      ? await recomputeLegTransit(replacedStop, nextStop, nextStop.transit_info, options)
      : nextStop?.transit_info;

    const afterTotal =
      newCost * memberCount +
      effectiveLegFare(replacedStop.transit_info, memberCount) +
      (checkNext ? effectiveLegFare(nextTransitAfter, memberCount) : 0);

    if (afterTotal >= beforeTotal) {
      throw new ApiError(
        'Đổi điểm này không giúp giảm tổng chi phí (vé + di chuyển).',
        'BUDGET_NO_SAVINGS',
        409
      );
    }

    items[targetIdx] = replacedStop;
    if (checkNext) {
      nextStop.transit_info = nextTransitAfter;
    }

    return saveBackendItems(tripId, items);
  },

  getMessages: async (id) => {
    record(id);
    return { messages: readState().messages[id] || [] };
  },

  sendMessage: async (id, text) => {
    const state = readState();
    const entry = state.trips[id];
    if (!entry) throw missing();
    const messages = state.messages[id] || [];
    const content = String(text || '').trim();
    const userMessage = { id: nextId(), role: 'user', content, created_at: new Date().toISOString() };
    const reply = 'Hệ thống đã cập nhật lịch trình trực quan theo lựa chọn của bạn!';
    const summary = summarize(entry.trip, entry.items);
    const assistantMessage = { id: nextId(), role: 'assistant', content: reply, created_at: new Date().toISOString() };
    state.messages[id] = [...messages, userMessage, assistantMessage];
    save(state);
    return { reply, messages: [userMessage, assistantMessage], quick_replies: [], status: 'completed', updated_itinerary: entry.items, budget_summary: summary };
  },

  listPhotos: async (limit = 20) => {
    const parsed = Number(limit);
    const max = Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 20;
    if (max === 0) return { photos: [] };

    if (isBackendEnabled()) {
      try {
        const offset = Math.floor(Math.random() * 61);
        const res = await request('GET', `/api/v1/places/search?limit=100&offset=${offset}`);
        const combined = Array.isArray(res?.results)
          ? res.results.filter((item) => item && typeof item === 'object')
          : [];
        const localFirst = combined.filter((item) => String(item?.photo_url || '').startsWith('/images/'));
        const localSeed = pickRandomUniquePhotos(localFirst, { limit: Math.min(10, max) });
        const seenKeys = new Set(localSeed.map((p) => p.photo_url));
        const rest = pickRandomUniquePhotos(
          combined.filter((item) => !seenKeys.has(String(item?.photo_url || '').trim())),
          { limit: Math.max(0, max - localSeed.length) }
        );
        const photos = shuffle([...localSeed, ...rest]);
        if (photos.length > 0) {
          return { photos };
        }
      } catch {
        // Fallback to local curated catalog below without throwing.
      }
    }

    return {
      photos: shuffle(selectMarqueePhotos(PLACES)).slice(0, max)
    };
  }
};

export function assetUrl(value) {
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith('/api/v1/')) return `${API_ORIGIN}${value}`;
  return value;
}
