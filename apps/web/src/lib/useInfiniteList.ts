import { keepPreviousData, type QueryKey, useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import type { CursorPage } from './api';

/**
 * A server-paged table (ADR-0030): one `useInfiniteQuery` over cursor pages, the rows
 * flattened, and `loadMore` for `useVirtualRows`' `onEndReached`. The key carries the
 * filters, so a new filter is a new list that starts again from the first page.
 */
export function useInfiniteList<T>(
  queryKey: QueryKey,
  fetchPage: (cursor: number | undefined) => Promise<CursorPage<T>>,
) {
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => fetchPage(pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => last.nextCursor,
    // The old rows stay on screen while a new filter loads, instead of a blank table.
    placeholderData: keepPreviousData,
  });

  const {
    data,
    hasNextPage,
    isFetching,
    isFetchNextPageError,
    isPending,
    isPlaceholderData,
    fetchNextPage,
  } = query;
  const items = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  // An old list with no rows is nothing to keep on screen, and says nothing about the new one.
  const loading = isPending || (isPlaceholderData && items.length === 0);
  // The newest page's count: the one fetched last covers the most recent writes.
  const total = data?.pages.at(-1)?.total ?? 0;

  // How many pages were loaded when the table last reached its end. The table says so once,
  // and the page it asks for can be lost: a refetch is running, or a row write cancels it.
  // While the count is still the same, that page is due.
  const pageCount = data?.pages.length ?? 0;
  const endReachedAt = useRef<number | null>(null);
  const loadMore = () => {
    // Nothing is due after the last page, unless a running fetch finds that there is more.
    if (!hasNextPage && !isFetching) return;
    endReachedAt.current = pageCount;
    // Joins a running fetch rather than cancelling it: the effect below asks after it.
    if (hasNextPage) void fetchNextPage({ cancelRefetch: false });
  };
  useEffect(() => {
    if (isFetching) return;
    // A failed page waits for the next `loadMore`: asked for here, it would loop. A page that
    // came, or a list with no more, is done with the mark: kept, it would match a new filter's.
    if (isFetchNextPageError || !hasNextPage || endReachedAt.current !== pageCount) {
      endReachedAt.current = null;
      return;
    }
    void fetchNextPage({ cancelRefetch: false });
  }, [isFetching, isFetchNextPageError, hasNextPage, pageCount, fetchNextPage]);

  return { query, loading, items, total, loadMore };
}
