import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  buildNextSearchParams,
  DEFAULT_PAGE_SIZE,
  parsePositiveInt
} from '../lib/adminFormat.js';

export function useUrlTableState(filterKeys = [], { defaultSort = '' } = {}) {
  const [searchParams, setSearchParams] = useSearchParams();

  const state = useMemo(() => {
    const filters = {};
    for (const key of filterKeys) {
      filters[key] = searchParams.get(key) || '';
    }
    const page = parsePositiveInt(searchParams.get('page'), 1, { min: 1, max: 10_000 });
    const pageSize = parsePositiveInt(searchParams.get('page_size'), DEFAULT_PAGE_SIZE, {
      min: 1,
      max: 100
    });
    const sort = searchParams.get('sort') || defaultSort;
    return { filters, page, pageSize, sort };
  }, [searchParams, filterKeys, defaultSort]);

  const setFilters = useCallback(
    (patch) => {
      setSearchParams(
        (prev) => buildNextSearchParams(prev, patch, { resetPage: true }),
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const setPage = useCallback(
    (nextPage) => {
      setSearchParams(
        (prev) => buildNextSearchParams(prev, { page: nextPage }),
        { replace: false }
      );
    },
    [setSearchParams]
  );

  const setPageSize = useCallback(
    (nextSize) => {
      setSearchParams(
        (prev) => buildNextSearchParams(prev, { page_size: nextSize }, { resetPage: true }),
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const setSort = useCallback(
    (nextSort) => {
      const value = nextSort === defaultSort ? '' : nextSort;
      setSearchParams(
        (prev) => buildNextSearchParams(prev, { sort: value }, { resetPage: true }),
        { replace: true }
      );
    },
    [setSearchParams, defaultSort]
  );

  const resetAll = useCallback(() => {
    setSearchParams(new URLSearchParams(), { replace: true });
  }, [setSearchParams]);

  const hasActiveFilters = useMemo(
    () => filterKeys.some((key) => Boolean(state.filters[key])),
    [filterKeys, state.filters]
  );

  return {
    filters: state.filters,
    page: state.page,
    pageSize: state.pageSize,
    sort: state.sort,
    hasActiveFilters,
    setFilters,
    setPage,
    setPageSize,
    setSort,
    resetAll
  };
}
