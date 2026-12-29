// Pure SVG chart geometry helpers for Admin Overview charts (no external chart library).

export function computeNiceTicks(rawMax, tickCount = 4) {
  const maxVal = Math.max(0, Number(rawMax) || 0);
  if (maxVal <= 0) {
    return { max: 4, ticks: [0, 1, 2, 3, 4] };
  }
  const safeSteps = Math.max(2, tickCount);
  const roughStep = maxVal / safeSteps;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;
  let niceUnit = 1;
  if (normalized <= 1) niceUnit = 1;
  else if (normalized <= 2) niceUnit = 2;
  else if (normalized <= 5) niceUnit = 5;
  else niceUnit = 10;

  const step = niceUnit * magnitude;
  const niceMax = Math.ceil(maxVal / step) * step;
  const ticks = [];
  for (let v = 0; v <= niceMax + step * 0.001; v += step) {
    ticks.push(Math.round(v * 1000) / 1000);
  }
  return { max: niceMax, ticks };
}

export function pickAxisTickIndices(length, maxTicks = 6) {
  const count = Math.max(0, Number(length) || 0);
  if (count === 0) return [];
  if (count <= maxTicks) {
    return Array.from({ length: count }, (_, idx) => idx);
  }
  const indices = new Set([0, count - 1]);
  const intervals = Math.max(1, maxTicks - 1);
  for (let i = 1; i < intervals; i += 1) {
    indices.add(Math.round((i * (count - 1)) / intervals));
  }
  return Array.from(indices).sort((a, b) => a - b);
}

export function buildLineSeriesGeometry(
  series = [],
  keys = [],
  { width = 640, height = 220, padding = { top: 16, right: 16, bottom: 32, left: 48 } } = {}
) {
  const items = Array.isArray(series) ? series : [];
  const plotW = Math.max(1, width - padding.left - padding.right);
  const plotH = Math.max(1, height - padding.top - padding.bottom);

  let rawMax = 0;
  for (const row of items) {
    for (const key of keys) {
      const val = Math.max(0, Number(row?.[key]) || 0);
      if (val > rawMax) rawMax = val;
    }
  }

  const { max, ticks } = computeNiceTicks(rawMax, 4);
  const yScale = (val) => padding.top + plotH - (Math.max(0, Number(val) || 0) / max) * plotH;
  const xScale = (idx) => {
    if (items.length <= 1) return padding.left + plotW / 2;
    return padding.left + (idx / (items.length - 1)) * plotW;
  };

  const lines = {};
  for (const key of keys) {
    const points = items.map((row, idx) => ({
      index: idx,
      date: String(row?.date || ''),
      value: Math.max(0, Number(row?.[key]) || 0),
      x: Math.round(xScale(idx) * 100) / 100,
      y: Math.round(yScale(row?.[key]) * 100) / 100
    }));
    const path = points
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
      .join(' ');
    lines[key] = { points, path };
  }

  const yTicks = ticks.map((value) => ({
    value,
    y: Math.round(yScale(value) * 100) / 100
  }));

  const xTickIndices = pickAxisTickIndices(items.length, Math.max(2, Math.min(6, Math.floor(plotW / 52))));
  const xTicks = xTickIndices.map((idx) => ({
    index: idx,
    date: String(items[idx]?.date || ''),
    x: Math.round(xScale(idx) * 100) / 100
  }));

  return {
    width,
    height,
    padding,
    plotW,
    plotH,
    maxValue: max,
    hasData: rawMax > 0,
    lines,
    yTicks,
    xTicks
  };
}

export function buildBarChartGeometry(
  series = [],
  key = 'revenue_vnd',
  { width = 640, height = 220, padding = { top: 16, right: 16, bottom: 32, left: 56 } } = {}
) {
  const items = Array.isArray(series) ? series : [];
  const plotW = Math.max(1, width - padding.left - padding.right);
  const plotH = Math.max(1, height - padding.top - padding.bottom);

  let rawMax = 0;
  for (const row of items) {
    const val = Math.max(0, Number(row?.[key]) || 0);
    if (val > rawMax) rawMax = val;
  }

  const { max, ticks } = computeNiceTicks(rawMax, 4);
  const yScale = (val) => padding.top + plotH - (Math.max(0, Number(val) || 0) / max) * plotH;
  const slotWidth = items.length > 0 ? plotW / items.length : plotW;
  const barWidth = Math.max(2, Math.min(28, slotWidth * 0.68));

  const bars = items.map((row, idx) => {
    const value = Math.max(0, Number(row?.[key]) || 0);
    const y = yScale(value);
    const h = Math.max(0, padding.top + plotH - y);
    const x = padding.left + idx * slotWidth + (slotWidth - barWidth) / 2;
    return {
      index: idx,
      date: String(row?.date || ''),
      value,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,
      width: Math.round(barWidth * 100) / 100,
      height: Math.round(h * 100) / 100,
      centerX: Math.round((x + barWidth / 2) * 100) / 100
    };
  });

  const yTicks = ticks.map((value) => ({
    value,
    y: Math.round(yScale(value) * 100) / 100
  }));

  const xTickIndices = pickAxisTickIndices(items.length, Math.max(2, Math.min(6, Math.floor(plotW / 52))));
  const xTicks = xTickIndices.map((idx) => ({
    index: idx,
    date: String(items[idx]?.date || ''),
    x: bars[idx]?.centerX ?? padding.left
  }));

  return {
    width,
    height,
    padding,
    plotW,
    plotH,
    maxValue: max,
    hasData: rawMax > 0,
    bars,
    yTicks,
    xTicks
  };
}

export function buildSourceDistribution(sourceMap = {}) {
  if (!sourceMap || typeof sourceMap !== 'object') {
    return { total: 0, items: [] };
  }
  const entries = Object.entries(sourceMap)
    .map(([source, count]) => ({
      source: String(source || 'unknown'),
      count: Math.max(0, Number(count) || 0)
    }))
    .filter((entry) => entry.count > 0);

  entries.sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
  const total = entries.reduce((sum, item) => sum + item.count, 0);
  const maxCount = entries.length > 0 ? entries[0].count : 0;

  return {
    total,
    items: entries.map((item) => ({
      ...item,
      percent: total > 0 ? Math.round((item.count / total) * 1000) / 10 : 0,
      barRatio: maxCount > 0 ? item.count / maxCount : 0
    }))
  };
}
