const DAY_MARKER_RE = /(?:^|(?<=[.!?]\s+|\n))\s*(?:Ngày\s+\d+|Day\s+\d+|\d+\s*日目|\d+\s*일차|第\s*\d+\s*天)\s*[:：–—-]?\s*/gi;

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

export function parseRouteOverviewDays(routeOverview) {
  const text = String(routeOverview || '').trim();
  if (!text) return [];
  const matches = [...text.matchAll(DAY_MARKER_RE)];
  if (matches.length === 0) return [];

  const days = [];
  for (let i = 0; i < matches.length; i += 1) {
    const match = matches[i];
    const startIdx = match.index ?? 0;
    const bodyStart = startIdx + match[0].length;
    const bodyEnd = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
    const label = match[0].trim().replace(/[:：–—-]+$/, '').trim();
    const body = text.slice(bodyStart, bodyEnd).trim().replace(/\s+/g, ' ');
    if (label && body) {
      days.push({ label, body });
    }
  }
  return days;
}
