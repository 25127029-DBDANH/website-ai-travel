import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Inbox,
  RefreshCw
} from 'lucide-react';
import { useId } from 'react';
import { cn } from '../../lib/cn.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import {
  computePaginationMeta,
  formatAdminNumber,
  getAriaSortForColumn,
  nextSortValue,
  PAGE_SIZE_OPTIONS
} from '../lib/adminFormat.js';

export default function DataTable({
  caption,
  columns = [],
  rows = [],
  rowKey = (row, idx) => row?.id ?? idx,
  loading = false,
  error = null,
  onRetry = null,
  emptyTitle = null,
  emptyBody = null,
  onResetFilters = null,
  page = 1,
  pageSize = 20,
  total = 0,
  onPageChange = null,
  onPageSizeChange = null,
  sort = '',
  onSortChange = null,
  showPagination = true,
  minWidthClass = 'min-w-[680px]'
}) {
  const { ta, lang } = useAdminI18n();
  const captionId = useId();
  const pageSizeId = useId();

  const meta = computePaginationMeta({ page, pageSize, total });
  const activeSortColumn = columns.find((col) => col.sortKey && getAriaSortForColumn(sort, col.sortKey));

  const renderSortIcon = (ariaSort) => {
    if (ariaSort === 'ascending') {
      return <ArrowUp className="h-3.5 w-3.5 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />;
    }
    if (ariaSort === 'descending') {
      return <ArrowDown className="h-3.5 w-3.5 shrink-0 text-vn-lacquer-deep" aria-hidden="true" />;
    }
    return <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-vn-muted" aria-hidden="true" />;
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-vn-rule bg-vn-paper-hi">
      <div
        role="status"
        aria-live="polite"
        className="sr-only"
      >
        {activeSortColumn ? ta('admin.table.sortedBy', { column: activeSortColumn.header }) : ''}
      </div>

      {error ? (
        <div role="alert" className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-vn-lacquer/10 text-vn-lacquer-deep">
            <AlertCircle className="h-5 w-5" aria-hidden="true" />
          </span>
          <p className="max-w-md text-sm font-medium text-vn-ink">
            {typeof error === 'string' ? error : ta('admin.loadError')}
          </p>
          {onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-vn-rule bg-vn-paper px-4 text-sm font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2 active:scale-[0.98]"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{ta('admin.retry')}</span>
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={captionId}
            className="relative scrollbar-thin overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-vn-lacquer"
          >
            <table className={cn('w-full border-collapse text-left text-sm', minWidthClass)}>
              <caption id={captionId} className="sr-only">
                {caption}
              </caption>
              <thead className="border-b border-vn-rule bg-vn-paper text-xs font-bold uppercase tracking-[0.06em] text-vn-ink-2">
                <tr>
                  {columns.map((col) => {
                    const sortable = Boolean(col.sortKey && onSortChange);
                    const ariaSort = sortable ? getAriaSortForColumn(sort, col.sortKey) : undefined;
                    return (
                      <th
                        key={col.key}
                        scope="col"
                        aria-sort={ariaSort}
                        className={cn(
                          'whitespace-nowrap',
                          sortable ? 'p-0' : 'px-4 py-3',
                          col.align === 'right' && 'text-right',
                          col.headerClassName
                        )}
                      >
                        {sortable ? (
                          <button
                            type="button"
                            aria-description={ta('admin.table.sortable')}
                            onClick={() => onSortChange(nextSortValue(sort, col.sortKey))}
                            className={cn(
                              'inline-flex min-h-[44px] w-full items-center gap-1.5 px-4 py-2 text-xs font-bold uppercase tracking-[0.06em] text-vn-ink-2 transition-colors duration-150 hover:bg-vn-paper-2/70 hover:text-vn-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-vn-lacquer',
                              col.align === 'right' && 'justify-end'
                            )}
                          >
                            <span>{col.header}</span>
                            {renderSortIcon(ariaSort)}
                          </button>
                        ) : (
                          col.header
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody
                className="divide-y divide-vn-rule/80 bg-vn-paper-hi"
                aria-busy={loading ? 'true' : undefined}
              >
                {loading ? (
                  Array.from({ length: 5 }, (_, rowIdx) => (
                    <tr key={`skeleton-${rowIdx}`} aria-hidden="true">
                      {columns.map((col) => (
                        <td key={col.key} className="px-4 py-3.5">
                          <div className="h-4 w-24 max-w-full rounded bg-vn-paper-2 motion-safe:animate-pulse" />
                        </td>
                      ))}
                    </tr>
                  ))
                ) : rows.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(1, columns.length)} className="px-6 py-12 text-center">
                      <div className="mx-auto flex max-w-sm flex-col items-center gap-2">
                        <span className="grid h-11 w-11 place-items-center rounded-xl bg-vn-paper text-vn-muted">
                          <Inbox className="h-5 w-5" aria-hidden="true" />
                        </span>
                        <p className="text-sm font-bold text-vn-ink">
                          {emptyTitle || ta('admin.table.emptyTitle')}
                        </p>
                        <p className="text-xs leading-relaxed text-vn-muted">
                          {emptyBody || ta('admin.table.emptyBody')}
                        </p>
                        {onResetFilters ? (
                          <button
                            type="button"
                            onClick={onResetFilters}
                            className="mt-2 inline-flex min-h-[44px] items-center rounded-xl border border-vn-rule bg-vn-paper px-4 text-xs font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2 active:scale-[0.98]"
                          >
                            {ta('admin.resetFilters')}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ) : (
                  rows.map((row, idx) => (
                    <tr
                      key={rowKey(row, idx)}
                      className="transition-colors duration-150 [@media(hover:hover)_and_(pointer:fine)]:hover:bg-vn-paper/60"
                    >
                      {columns.map((col) => (
                        <td
                          key={col.key}
                          className={cn(
                            'px-4 py-3 align-middle text-vn-ink',
                            col.align === 'right' && 'text-right tabular-nums',
                            col.cellClassName
                          )}
                        >
                          {typeof col.render === 'function' ? col.render(row, idx) : row?.[col.key] ?? '—'}
                        </td>
                      ))}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {showPagination && (onPageChange || onPageSizeChange) ? (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-vn-rule bg-vn-paper/60 px-4 py-3 text-xs text-vn-ink-2">
              <p className="tabular-nums font-medium">
                {meta.total > 0
                  ? ta('admin.table.showing', {
                      start: formatAdminNumber(meta.start, lang),
                      end: formatAdminNumber(meta.end, lang),
                      total: formatAdminNumber(meta.total, lang)
                    })
                  : ta('admin.table.showingEmpty')}
              </p>

              <div className="flex flex-wrap items-center gap-3">
                {onPageSizeChange ? (
                  <label htmlFor={pageSizeId} className="inline-flex items-center gap-2">
                    <span className="sr-only sm:not-sr-only">{ta('admin.table.perPage')}</span>
                    <select
                      id={pageSizeId}
                      aria-label={ta('admin.table.perPage')}
                      value={meta.pageSize}
                      onChange={(event) => onPageSizeChange(Number(event.target.value))}
                      className="min-h-[36px] rounded-lg border border-vn-rule bg-vn-paper-hi px-2 py-1 text-xs font-semibold text-vn-ink focus:border-vn-lacquer focus:outline-none"
                    >
                      {PAGE_SIZE_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {onPageChange ? (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={loading || !meta.canPrev}
                      onClick={() => onPageChange(meta.page - 1)}
                      aria-label={ta('admin.table.prev')}
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 text-xs font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                      <span className="hidden sm:inline">{ta('admin.table.prev')}</span>
                    </button>
                    <span className="px-2 tabular-nums font-semibold text-vn-ink">
                      {ta('admin.table.pageOf', {
                        page: formatAdminNumber(meta.page, lang),
                        totalPages: formatAdminNumber(meta.totalPages, lang)
                      })}
                    </span>
                    <button
                      type="button"
                      disabled={loading || !meta.canNext}
                      onClick={() => onPageChange(meta.page + 1)}
                      aria-label={ta('admin.table.next')}
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-xl border border-vn-rule bg-vn-paper-hi px-3 text-xs font-semibold text-vn-ink transition-colors duration-150 hover:border-vn-ink-2 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <span className="hidden sm:inline">{ta('admin.table.next')}</span>
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
