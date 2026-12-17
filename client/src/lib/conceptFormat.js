const DAY_OR_ZONE_MARKER_RE =
  /(?:(?:Ngày\s+\d+(?:\s*[–—-]\s*\d+)?|Day\s+\d+(?:\s*[–—-]\s*\d+)?|\d+\s*日目|\d+\s*일차|第\s*\d+\s*天)\s*[:：–—-]?|(?:Quận\s+\d+|District\s+\d+|TP\.?\s*Thủ Đức|Thủ Đức|Bình Thạnh|Phú Nhuận|Tân Bình|Tân Phú|Gò Vấp|Bình Tân|Chợ Lớn|Cho Lon|Binh Thanh|Phu Nhuan|Thu Duc|\d+\s*区|\d+\s*군)\s*[:：])\s*/gi;

const MARKER_LEAD_RE = /(?:^|[.!?;|•·\n,]|->|→|=>|➜)\s*$/;

// Markers count only at the start or right after a separator. Checked by hand instead of with a
// lookbehind, which Safari below 16.4 cannot parse.
function findMarkers(text) {
  const matches = [];
  DAY_OR_ZONE_MARKER_RE.lastIndex = 0;
  let match;
  while ((match = DAY_OR_ZONE_MARKER_RE.exec(text)) !== null) {
    if (MARKER_LEAD_RE.test(text.slice(0, match.index))) matches.push(match);
    else DAY_OR_ZONE_MARKER_RE.lastIndex = match.index + 1;
  }
  return matches;
}

const ARROW_SPLIT_RE = /\s*(?:->|→|=>|➜)\s*/;

export function truncateSentence(text, maxChars = 165) {
  const full = String(text || '').trim().replace(/\s+/g, ' ');
  if (!full) return { preview: '', full: '', hasMore: false };
  if (full.length <= maxChars) {
    return { preview: full, full, hasMore: false };
  }
  const slice = full.slice(0, maxChars);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxChars * 0.65) ? slice.slice(0, lastSpace) : slice;
  return {
    preview: `${cut.replace(/[,:;.\s-]+$/, '')}…`,
    full,
    hasMore: true
  };
}

export function compactHighlights(highlights = [], maxItems = 3) {
  const cleaned = (Array.isArray(highlights) ? highlights : [])
    .map((item) => String(item || '').trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  const limit = Math.max(1, Number(maxItems) || 3);
  return {
    visible: cleaned.slice(0, limit),
    all: cleaned,
    hiddenCount: Math.max(0, cleaned.length - limit)
  };
}

export function splitRouteSteps(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[.。]+$/, '')
    .trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(ARROW_SPLIT_RE)
    .map((part) => part.replace(/\s*(?:->|→|=>|➜|[;|•·,])\s*$/, '').trim())
    .filter(Boolean);
  return parts;
}

export function parseRouteOverviewDays(routeOverview) {
  const text = String(routeOverview || '').trim();
  if (!text) return [];
  const matches = findMarkers(text);
  if (matches.length === 0) return [];

  const days = [];
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    const startIdx = match.index ?? 0;
    const bodyStart = startIdx + match[0].length;
    const bodyEnd = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const label = match[0].trim().replace(/[:：–—-]+$/, '').trim();
    const rawBody = text
      .slice(bodyStart, bodyEnd)
      .trim()
      .replace(/\s+/g, ' ')
      .replace(/\s*(?:->|→|=>|➜|[;|•·,])\s*$/, '')
      .replace(/\.\s*$/, '')
      .trim();
    if (label && rawBody) {
      const steps = splitRouteSteps(rawBody);
      const body = steps.join(' · ') || rawBody;
      days.push({ label, body, steps });
    }
  }
  return days;
}
