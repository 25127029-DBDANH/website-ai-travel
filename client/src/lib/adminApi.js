import { API_BASE, API_CREDENTIALS, ApiError, parseErrorDetail, request } from './api.js';

const ADMIN_BASE = '/api/v1/admin';
const ALLOWED_EXPORT_KINDS = ['users', 'trips', 'payments', 'feedback'];

export function buildAdminQuery(params = {}, { excludeKeys = [] } = {}) {
  const qs = new URLSearchParams();
  if (!params || typeof params !== 'object') return '';
  const excluded = new Set(excludeKeys);
  for (const [key, rawValue] of Object.entries(params)) {
    if (excluded.has(key)) continue;
    if (rawValue === undefined || rawValue === null) continue;
    const text = String(rawValue).trim();
    if (!text) continue;
    qs.set(key, text);
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

export function extractDownloadFilename(contentDisposition, fallback = 'export.csv') {
  if (typeof contentDisposition !== 'string' || !contentDisposition.trim()) {
    return fallback;
  }
  const utf8Match = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(contentDisposition);
  if (utf8Match && utf8Match[1]) {
    try {
      const decoded = decodeURIComponent(utf8Match[1].trim());
      if (decoded) return decoded;
    } catch {
      // Fall through to quoted/plain filename match.
    }
  }
  const plainMatch = /filename\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentDisposition);
  const candidate = (plainMatch?.[1] || plainMatch?.[2] || '').trim();
  return candidate || fallback;
}

export function buildExportCsvUrl(kind, params = {}) {
  if (!ALLOWED_EXPORT_KINDS.includes(kind)) {
    throw new ApiError(`Unsupported export kind: ${kind}`, 'INVALID_EXPORT_KIND', 400);
  }
  const query = buildAdminQuery(params, { excludeKeys: ['page', 'page_size'] });
  return `${API_BASE}${ADMIN_BASE}/export/${kind}.csv${query}`;
}

export async function downloadExportCsv(
  kind,
  params = {},
  { signal, fetchImpl = globalThis.fetch, doc = globalThis.document, urlApi = globalThis.URL } = {}
) {
  const url = buildExportCsvUrl(kind, params);
  let res;
  try {
    const fetchOptions = {
      method: 'GET',
      credentials: API_CREDENTIALS
    };
    if (signal) fetchOptions.signal = signal;
    res = await fetchImpl(url, fetchOptions);
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') {
      const abortErr = new ApiError('Request aborted', 'REQUEST_ABORTED', 0);
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    throw new ApiError('Network error', 'NETWORK_ERROR', 0);
  }

  if (!res.ok) {
    let detail = null;
    try {
      const body = await res.json();
      detail = body?.detail;
    } catch {
      detail = null;
    }
    const parsed = parseErrorDetail(detail, 'Export failed', 'EXPORT_FAILED');
    throw new ApiError(parsed.message, parsed.code, res.status);
  }

  const blob = await res.blob();
  const headerValue = typeof res.headers?.get === 'function' ? res.headers.get('content-disposition') : '';
  const filename = extractDownloadFilename(headerValue, `${kind}.csv`);

  if (doc && typeof doc.createElement === 'function' && urlApi && typeof urlApi.createObjectURL === 'function') {
    const objectUrl = urlApi.createObjectURL(blob);
    const link = doc.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    doc.body?.appendChild?.(link);
    link.click?.();
    link.remove?.();
    if (typeof urlApi.revokeObjectURL === 'function') {
      setTimeout(() => urlApi.revokeObjectURL(objectUrl), 0);
    }
  }

  return { filename, size: blob.size, url };
}

export const adminApi = {
  getMe: ({ signal } = {}) => request('GET', `${ADMIN_BASE}/me`, null, signal ? { signal } : null),

  getOverview: (range = '30d', { signal } = {}) => {
    const normalized = range === '7d' || range === '90d' ? range : '30d';
    const query = buildAdminQuery({ range: normalized });
    return request('GET', `${ADMIN_BASE}/overview${query}`, null, signal ? { signal } : null);
  },

  listUsers: (params = {}, { signal } = {}) => {
    const query = buildAdminQuery(params);
    return request('GET', `${ADMIN_BASE}/users${query}`, null, signal ? { signal } : null);
  },

  getUserDetail: (id, { signal } = {}) =>
    request('GET', `${ADMIN_BASE}/users/${encodeURIComponent(String(id || ''))}`, null, signal ? { signal } : null),

  setUserBan: (id, { banned, reason = '' }) =>
    request('PATCH', `${ADMIN_BASE}/users/${encodeURIComponent(String(id))}/ban`, {
      banned: Boolean(banned),
      ...(banned && String(reason).trim() ? { reason: String(reason).trim() } : {})
    }),

  listTrips: (params = {}, { signal } = {}) => {
    const query = buildAdminQuery(params);
    return request('GET', `${ADMIN_BASE}/trips${query}`, null, signal ? { signal } : null);
  },

  listPayments: (params = {}, { signal } = {}) => {
    const query = buildAdminQuery(params);
    return request('GET', `${ADMIN_BASE}/payments${query}`, null, signal ? { signal } : null);
  },

  listFeedback: (params = {}, { signal } = {}) => {
    const query = buildAdminQuery(params);
    return request('GET', `${ADMIN_BASE}/feedback${query}`, null, signal ? { signal } : null);
  },

  getFeedbackSummary: (params = {}, { signal } = {}) => {
    const query = buildAdminQuery(params, { excludeKeys: ['page', 'page_size'] });
    return request('GET', `${ADMIN_BASE}/feedback/summary${query}`, null, signal ? { signal } : null);
  },

  updateFeedback: (id, { status, admin_note }) =>
    request('PATCH', `${ADMIN_BASE}/feedback/${encodeURIComponent(String(id))}`, { status, admin_note }),

  listSubscriptions: (params = {}, { signal } = {}) => {
    const query = buildAdminQuery(params);
    return request('GET', `${ADMIN_BASE}/subscriptions${query}`, null, signal ? { signal } : null);
  },

  listNotifications: (params = {}, { signal } = {}) => {
    const query = buildAdminQuery(params);
    return request('GET', `${ADMIN_BASE}/notifications${query}`, null, signal ? { signal } : null);
  },

  sendBroadcast: ({ title, body, link = null }, { signal } = {}) => {
    const trimmedLink = typeof link === 'string' && link.trim() ? link.trim() : null;
    return request(
      'POST',
      `${ADMIN_BASE}/notifications/broadcast`,
      {
        title: String(title || '').trim(),
        body: String(body || '').trim(),
        link: trimmedLink
      },
      signal ? { signal } : null
    );
  },

  previewRecipients: (recipients, { signal } = {}) =>
    request('POST', `${ADMIN_BASE}/notifications/preview`, recipients, signal ? { signal } : null),

  /** Safe to repeat with the same `requestKey` and content: the server sends only once. */
  sendNotification: ({ recipients, title, body, link = null, requestKey, expectedCount }) =>
    request('POST', `${ADMIN_BASE}/notifications`, {
      recipients,
      title,
      body,
      link,
      request_key: requestKey,
      expected_count: expectedCount
    }),

  deleteNotification: (id) =>
    request('DELETE', `${ADMIN_BASE}/notifications/${encodeURIComponent(String(id))}`),

  listAuditLog: (params = {}, { signal } = {}) => {
    const query = buildAdminQuery(params);
    return request('GET', `${ADMIN_BASE}/audit-log${query}`, null, signal ? { signal } : null);
  },

  buildExportCsvUrl,
  downloadExportCsv
};
