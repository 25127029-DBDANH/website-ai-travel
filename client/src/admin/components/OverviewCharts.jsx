import { useCallback, useId, useMemo, useRef, useState } from 'react';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import {
  formatAdminCurrency,
  formatAdminDate,
  formatAdminNumber,
  formatAdminShortDate,
  formatCompactNumber
} from '../lib/adminFormat.js';
import {
  buildBarChartGeometry,
  buildLineSeriesGeometry,
  buildSourceDistribution
} from '../lib/chartGeometry.js';

const SOURCE_PALETTE = [
  '#C0392B', // vn-lacquer
  '#2E8B72', // vn-jade
  '#C9893A', // vn-dot-food / warm ochre
  '#463C34', // vn-ink-2
  '#5C5046'  // vn-muted
];

// Draws the chart at the width it really has. A fixed viewBox stretched to the card shrank the
// 12px axis labels to about 7px on a phone and blew them up to 24px on a wide screen.
// Dividing by the root font size keeps the labels growing with the browser's text size.
function useChartWidth(fallback) {
  const [width, setWidth] = useState(fallback);
  const observerRef = useRef(null);
  const ref = useCallback((node) => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const textScale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;
      const next = Math.round(node.clientWidth / textScale);
      if (next > 0) setWidth(next);
    };
    measure();
    observerRef.current = new ResizeObserver(measure);
    observerRef.current.observe(node);
  }, []);
  return [ref, width];
}

export function ChartCard({ title, description, legend = null, readout = null, loading = false, children }) {
  return (
    <section className="rounded-2xl border border-vn-rule bg-vn-paper-hi p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-base font-bold text-vn-ink">{title}</h2>
          {description ? (
            <p className="mt-0.5 text-sm text-vn-muted">{description}</p>
          ) : null}
        </div>
        {legend}
      </div>

      {readout ? (
        <div
          role="status"
          aria-live="polite"
          className="mt-3 flex min-h-[28px] flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-vn-rule/80 bg-vn-paper px-3 py-1.5 text-xs text-vn-ink"
        >
          {readout}
        </div>
      ) : null}

      <div className="mt-4">
        {loading ? (
          <div
            className="h-[220px] w-full rounded-xl bg-vn-paper-2 motion-safe:animate-pulse"
            aria-hidden="true"
          />
        ) : (
          children
        )}
      </div>
    </section>
  );
}

export function ActivityTrendChart({ series = [], loading = false }) {
  const { ta, lang } = useAdminI18n();
  const titleId = useId();
  const [activeIndex, setActiveIndex] = useState(null);
  const [showTable, setShowTable] = useState(false);
  const [chartRef, chartWidth] = useChartWidth(640);

  const geom = useMemo(
    () =>
      buildLineSeriesGeometry(series, ['new_users', 'trips'], {
        width: chartWidth,
        height: 224,
        padding: { top: 16, right: 16, bottom: 32, left: 46 }
      }),
    [series, chartWidth]
  );

  const activePoint =
    activeIndex !== null && series[activeIndex] ? series[activeIndex] : series[series.length - 1] || null;

  const legend = (
    <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-vn-ink-2">
      <span className="inline-flex items-center gap-1.5">
        <svg width="18" height="8" aria-hidden="true">
          <line x1="0" y1="4" x2="18" y2="4" stroke="#C0392B" strokeWidth="2.5" />
        </svg>
        {ta('admin.overview.chart.seriesNewUsers')}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="18" height="8" aria-hidden="true">
          <line x1="0" y1="4" x2="18" y2="4" stroke="#1F5E4D" strokeWidth="2.5" strokeDasharray="4 3" />
        </svg>
        {ta('admin.overview.chart.seriesTrips')}
      </span>
    </div>
  );

  const readout =
    !loading && activePoint ? (
      <>
        <span className="font-bold text-vn-ink">{formatAdminDate(activePoint.date, lang)}</span>
        <span className="tabular-nums text-vn-lacquer-deep">
          {ta('admin.overview.chart.seriesNewUsers')}:{' '}
          <strong>{formatAdminNumber(activePoint.new_users, lang)}</strong>
        </span>
        <span className="tabular-nums text-vn-jade-ink">
          {ta('admin.overview.chart.seriesTrips')}:{' '}
          <strong>{formatAdminNumber(activePoint.trips, lang)}</strong>
        </span>
      </>
    ) : null;

  return (
    <ChartCard
      title={ta('admin.overview.chart.activityTitle')}
      description={ta('admin.overview.chart.activityDesc')}
      legend={legend}
      readout={readout}
      loading={loading}
    >
      {series.length === 0 ? (
        <p className="py-12 text-center text-sm text-vn-muted">{ta('admin.overview.chart.noData')}</p>
      ) : (
        <>
          <figure ref={chartRef} className="m-0">
            <svg
              viewBox={`0 0 ${geom.width} ${geom.height}`}
              role="img"
              aria-labelledby={titleId}
              className="h-auto w-full overflow-visible"
            >
              <title id={titleId}>{ta('admin.overview.chart.activityTitle')}</title>

              {geom.yTicks.map((tick) => (
                <g key={tick.value}>
                  <line
                    x1={geom.padding.left}
                    y1={tick.y}
                    x2={geom.width - geom.padding.right}
                    y2={tick.y}
                    stroke="#D6CBB8"
                    strokeDasharray={tick.value === 0 ? undefined : '3 3'}
                    strokeWidth="1"
                  />
                  <text
                    x={geom.padding.left - 8}
                    y={tick.y + 4}
                    textAnchor="end"
                    fill="#5C5046"
                    fontSize="12"
                  >
                    {formatCompactNumber(tick.value, lang)}
                  </text>
                </g>
              ))}

              {geom.xTicks.map((tick) => (
                <text
                  key={`${tick.index}-${tick.date}`}
                  x={tick.x}
                  y={geom.height - 8}
                  textAnchor="middle"
                  fill="#5C5046"
                  fontSize="12"
                >
                  {formatAdminShortDate(tick.date, lang)}
                </text>
              ))}

              {geom.lines.trips?.path ? (
                <path
                  d={geom.lines.trips.path}
                  fill="none"
                  stroke="#1F5E4D"
                  strokeWidth="2.25"
                  strokeDasharray="5 3"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ) : null}

              {geom.lines.new_users?.path ? (
                <path
                  d={geom.lines.new_users.path}
                  fill="none"
                  stroke="#C0392B"
                  strokeWidth="2.5"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ) : null}

              {geom.lines.new_users?.points.map((pt, idx) => {
                const tripPt = geom.lines.trips?.points[idx];
                const isActive = activeIndex === idx;
                return (
                  <g
                    key={pt.date || idx}
                    tabIndex={0}
                    role="button"
                    aria-label={`${formatAdminDate(pt.date, lang)}: ${ta('admin.overview.chart.seriesNewUsers')} ${formatAdminNumber(pt.value, lang)}, ${ta('admin.overview.chart.seriesTrips')} ${formatAdminNumber(tripPt?.value ?? 0, lang)}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseLeave={() => setActiveIndex(null)}
                    onFocus={() => setActiveIndex(idx)}
                    onBlur={() => setActiveIndex(null)}
                    className="cursor-pointer outline-none"
                  >
                    {isActive ? (
                      <line
                        x1={pt.x}
                        y1={geom.padding.top}
                        x2={pt.x}
                        y2={geom.height - geom.padding.bottom}
                        stroke="#8E2A20"
                        strokeWidth="1"
                        strokeDasharray="2 2"
                      />
                    ) : null}
                    <rect
                      x={pt.x - 8}
                      y={geom.padding.top}
                      width="16"
                      height={geom.plotH}
                      fill="transparent"
                    />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isActive ? 5 : series.length <= 15 ? 3.2 : 0}
                      fill="#C0392B"
                      stroke="#FAF6EE"
                      strokeWidth="1.5"
                    />
                    {tripPt ? (
                      <circle
                        cx={tripPt.x}
                        cy={tripPt.y}
                        r={isActive ? 5 : series.length <= 15 ? 3.2 : 0}
                        fill="#1F5E4D"
                        stroke="#FAF6EE"
                        strokeWidth="1.5"
                      />
                    ) : null}
                  </g>
                );
              })}
            </svg>
          </figure>

          <div className="mt-3 flex justify-end">
            <button
              type="button"
              aria-expanded={showTable}
              onClick={() => setShowTable((prev) => !prev)}
              className="text-xs font-semibold text-vn-lacquer-deep underline-offset-2 hover:underline"
            >
              {ta('admin.overview.chart.viewTable')}
            </button>
          </div>

          <div className={showTable ? 'mt-3 max-h-56 overflow-y-auto rounded-xl border border-vn-rule' : 'sr-only'}>
            <table className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">{ta('admin.overview.chart.activityTitle')}</caption>
              <thead className="border-b border-vn-rule bg-vn-paper font-semibold text-vn-ink-2">
                <tr>
                  <th scope="col" className="px-3 py-2">{ta('admin.overview.chart.colDate')}</th>
                  <th scope="col" className="px-3 py-2 text-right">{ta('admin.overview.chart.seriesNewUsers')}</th>
                  <th scope="col" className="px-3 py-2 text-right">{ta('admin.overview.chart.seriesTrips')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-vn-rule/70">
                {series.map((row) => (
                  <tr key={row.date}>
                    <td className="px-3 py-1.5">{formatAdminDate(row.date, lang)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatAdminNumber(row.new_users, lang)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatAdminNumber(row.trips, lang)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </ChartCard>
  );
}

export function RevenueBarChart({ series = [], loading = false }) {
  const { ta, lang } = useAdminI18n();
  const titleId = useId();
  const [activeIndex, setActiveIndex] = useState(null);
  const [showTable, setShowTable] = useState(false);
  const [chartRef, chartWidth] = useChartWidth(640);

  const geom = useMemo(
    () =>
      buildBarChartGeometry(series, 'revenue_vnd', {
        width: chartWidth,
        height: 224,
        padding: { top: 16, right: 16, bottom: 32, left: 56 }
      }),
    [series, chartWidth]
  );

  const activeBar =
    activeIndex !== null && geom.bars[activeIndex]
      ? geom.bars[activeIndex]
      : geom.bars[geom.bars.length - 1] || null;

  const readout =
    !loading && activeBar ? (
      <>
        <span className="font-bold text-vn-ink">{formatAdminDate(activeBar.date, lang)}</span>
        <span className="tabular-nums text-vn-jade-ink">
          {ta('admin.overview.chart.seriesRevenue')}:{' '}
          <strong>{formatAdminCurrency(activeBar.value, lang)}</strong>
        </span>
      </>
    ) : null;

  return (
    <ChartCard
      title={ta('admin.overview.chart.revenueTitle')}
      description={ta('admin.overview.chart.revenueDesc')}
      readout={readout}
      loading={loading}
    >
      {series.length === 0 ? (
        <p className="py-12 text-center text-sm text-vn-muted">{ta('admin.overview.chart.noData')}</p>
      ) : (
        <>
          <figure ref={chartRef} className="m-0">
            <svg
              viewBox={`0 0 ${geom.width} ${geom.height}`}
              role="img"
              aria-labelledby={titleId}
              className="h-auto w-full overflow-visible"
            >
              <title id={titleId}>{ta('admin.overview.chart.revenueTitle')}</title>

              {geom.yTicks.map((tick) => (
                <g key={tick.value}>
                  <line
                    x1={geom.padding.left}
                    y1={tick.y}
                    x2={geom.width - geom.padding.right}
                    y2={tick.y}
                    stroke="#D6CBB8"
                    strokeDasharray={tick.value === 0 ? undefined : '3 3'}
                    strokeWidth="1"
                  />
                  <text
                    x={geom.padding.left - 8}
                    y={tick.y + 4}
                    textAnchor="end"
                    fill="#5C5046"
                    fontSize="12"
                  >
                    {formatCompactNumber(tick.value, lang)}
                  </text>
                </g>
              ))}

              {geom.xTicks.map((tick) => (
                <text
                  key={`${tick.index}-${tick.date}`}
                  x={tick.x}
                  y={geom.height - 8}
                  textAnchor="middle"
                  fill="#5C5046"
                  fontSize="12"
                >
                  {formatAdminShortDate(tick.date, lang)}
                </text>
              ))}

              {geom.bars.map((bar, idx) => {
                const isActive = activeIndex === idx;
                return (
                  <g
                    key={bar.date || idx}
                    tabIndex={0}
                    role="button"
                    aria-label={`${formatAdminDate(bar.date, lang)}: ${formatAdminCurrency(bar.value, lang)}`}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseLeave={() => setActiveIndex(null)}
                    onFocus={() => setActiveIndex(idx)}
                    onBlur={() => setActiveIndex(null)}
                    className="cursor-pointer outline-none"
                  >
                    <rect
                      x={bar.x}
                      y={geom.padding.top}
                      width={Math.max(bar.width, 8)}
                      height={geom.plotH}
                      fill="transparent"
                    />
                    <rect
                      x={bar.x}
                      y={bar.y}
                      width={bar.width}
                      height={Math.max(bar.height, bar.value > 0 ? 2 : 0)}
                      rx="3"
                      fill={isActive ? '#C0392B' : '#2E8B72'}
                    />
                  </g>
                );
              })}
            </svg>
          </figure>

          <div className="mt-3 flex justify-end">
            <button
              type="button"
              aria-expanded={showTable}
              onClick={() => setShowTable((prev) => !prev)}
              className="text-xs font-semibold text-vn-lacquer-deep underline-offset-2 hover:underline"
            >
              {ta('admin.overview.chart.viewTable')}
            </button>
          </div>

          <div className={showTable ? 'mt-3 max-h-56 overflow-y-auto rounded-xl border border-vn-rule' : 'sr-only'}>
            <table className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">{ta('admin.overview.chart.revenueTitle')}</caption>
              <thead className="border-b border-vn-rule bg-vn-paper font-semibold text-vn-ink-2">
                <tr>
                  <th scope="col" className="px-3 py-2">{ta('admin.overview.chart.colDate')}</th>
                  <th scope="col" className="px-3 py-2 text-right">{ta('admin.overview.chart.seriesRevenue')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-vn-rule/70">
                {series.map((row) => (
                  <tr key={row.date}>
                    <td className="px-3 py-1.5">{formatAdminDate(row.date, lang)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {formatAdminCurrency(row.revenue_vnd, lang)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </ChartCard>
  );
}

export function AiSourceChart({ sourceMap = {}, loading = false }) {
  const { ta, lang } = useAdminI18n();
  const titleId = useId();
  const [showTable, setShowTable] = useState(false);
  const [chartRef, chartWidth] = useChartWidth(560);

  const dist = useMemo(() => buildSourceDistribution(sourceMap), [sourceMap]);
  const rowHeight = 36;
  const svgHeight = dist.items.length * rowHeight + 12;

  return (
    <ChartCard
      title={ta('admin.overview.chart.aiSourceTitle')}
      description={ta('admin.overview.chart.aiSourceDesc')}
      legend={
        !loading && dist.total > 0 ? (
          <span className="rounded-full border border-vn-rule bg-vn-paper px-2.5 py-0.5 text-xs font-semibold tabular-nums text-vn-ink-2">
            {ta('admin.overview.chart.totalTrips', { count: formatAdminNumber(dist.total, lang) })}
          </span>
        ) : null
      }
      loading={loading}
    >
      {dist.items.length === 0 ? (
        <p className="py-10 text-center text-sm text-vn-muted">{ta('admin.overview.chart.noData')}</p>
      ) : (
        <>
          <figure ref={chartRef} className="m-0">
            <svg
              viewBox={`0 0 ${chartWidth} ${svgHeight}`}
              role="img"
              aria-labelledby={titleId}
              className="h-auto w-full"
            >
              <title id={titleId}>{ta('admin.overview.chart.aiSourceTitle')}</title>
              {dist.items.map((item, idx) => {
                const y = idx * rowHeight + 8;
                const barTrackX = Math.min(128, Math.round(chartWidth * 0.36));
                const barTrackW = Math.max(24, chartWidth - barTrackX - 104);
                const barW = Math.max(4, Math.round(item.barRatio * barTrackW));
                const color = SOURCE_PALETTE[idx % SOURCE_PALETTE.length];
                return (
                  <g key={item.source}>
                    <text
                      x={barTrackX - 10}
                      y={y + 16}
                      textAnchor="end"
                      fill="#1D1915"
                      fontSize="12"
                      fontWeight="600"
                    >
                      {item.source}
                    </text>
                    <rect
                      x={barTrackX}
                      y={y + 4}
                      width={barTrackW}
                      height="16"
                      rx="6"
                      fill="#EAE1D0"
                    />
                    <rect
                      x={barTrackX}
                      y={y + 4}
                      width={barW}
                      height="16"
                      rx="6"
                      fill={color}
                    />
                    <text
                      x={barTrackX + barTrackW + 10}
                      y={y + 16}
                      textAnchor="start"
                      fill="#463C34"
                      fontSize="12"
                      fontWeight="600"
                    >
                      {`${formatAdminNumber(item.count, lang)} (${item.percent}%)`}
                    </text>
                  </g>
                );
              })}
            </svg>
          </figure>

          <div className="mt-3 flex justify-end">
            <button
              type="button"
              aria-expanded={showTable}
              onClick={() => setShowTable((prev) => !prev)}
              className="text-xs font-semibold text-vn-lacquer-deep underline-offset-2 hover:underline"
            >
              {ta('admin.overview.chart.viewTable')}
            </button>
          </div>

          <div className={showTable ? 'mt-3 overflow-x-auto rounded-xl border border-vn-rule' : 'sr-only'}>
            <table className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">{ta('admin.overview.chart.aiSourceTitle')}</caption>
              <thead className="border-b border-vn-rule bg-vn-paper font-semibold text-vn-ink-2">
                <tr>
                  <th scope="col" className="px-3 py-2">{ta('admin.overview.chart.colSource')}</th>
                  <th scope="col" className="px-3 py-2 text-right">{ta('admin.overview.chart.colCount')}</th>
                  <th scope="col" className="px-3 py-2 text-right">{ta('admin.overview.chart.colShare')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-vn-rule/70">
                {dist.items.map((item) => (
                  <tr key={item.source}>
                    <td className="px-3 py-1.5 font-medium">{item.source}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{formatAdminNumber(item.count, lang)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{`${item.percent}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </ChartCard>
  );
}
