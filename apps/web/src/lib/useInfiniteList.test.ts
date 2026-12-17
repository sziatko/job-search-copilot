import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { act, render, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { Table } from '@/components/ui/Table';
import type { CursorPage } from './api';
import { useInfiniteList } from './useInfiniteList';
import { useRowMutation } from './useRowMutation';

interface Row {
  id: number;
  label: string;
}

const KEY = ['rows'];

/** Lets the query's notifications, the render and its effects all run, so "nothing was
 * asked for" is checked after anything that could have asked. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

/** Rows 1..count, two per page. Each request waits until the test answers it. */
function fakeServer(count: number) {
  const server = {
    rows: Array.from({ length: count }, (_, i): Row => ({ id: i + 1, label: 'old' })),
    pageSize: 2,
  };
  const requests: { cursor: number | undefined; answer: () => void; fail: () => void }[] = [];

  const fetchPage = (cursor: number | undefined) =>
    new Promise<CursorPage<Row>>((resolve, reject) => {
      const start = cursor ?? 0;
      requests.push({
        cursor,
        answer: () => {
          const end = start + server.pageSize;
          resolve({
            items: server.rows.slice(start, end),
            total: server.rows.length,
            nextCursor: end < server.rows.length ? end : null,
          });
        },
        fail: () => reject(new Error('Server said no')),
      });
    });

  return {
    server,
    fetchPage,
    cursors: () => requests.map(({ cursor }) => cursor),
    answerLast: () => {
      requests.at(-1)?.answer();
      return settle();
    },
    failLast: () => {
      requests.at(-1)?.fail();
      return settle();
    },
  };
}

function queryWrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return { client, wrapper };
}

/** The hook with its first page loaded. */
async function setup(count: number) {
  const fake = fakeServer(count);
  const { client, wrapper } = queryWrapper();
  const { result } = renderHook(() => useInfiniteList(KEY, fake.fetchPage), { wrapper });
  await settle();
  await fake.answerLast();
  const ids = () => result.current.items.map(({ id }) => id);
  const loadMore = () => {
    act(() => result.current.loadMore());
    return settle();
  };
  const refetch = () => {
    act(() => void client.invalidateQueries({ queryKey: KEY }));
    return settle();
  };
  return { ...fake, ids, loadMore, refetch };
}

function List({ fetchPage }: { fetchPage: Parameters<typeof useInfiniteList<Row>>[1] }) {
  const { items, loading, loadMore } = useInfiniteList(KEY, fetchPage);
  return createElement(Table<Row>, {
    columns: [{ header: 'Id', cell: ({ id }) => id }],
    items,
    loading,
    virtual: { onEndReached: loadMore, resetKey: '' },
  });
}

describe('useInfiniteList', () => {
  it('asks for the next page once after a refetch, when the end was reached during it', async () => {
    const { cursors, answerLast, ids, loadMore, refetch } = await setup(6);

    await refetch();
    await loadMore();
    expect(cursors()).toEqual([undefined, undefined]);

    await answerLast();
    expect(cursors()).toEqual([undefined, undefined, 2]);
    await answerLast();
    expect(ids()).toEqual([1, 2, 3, 4]);
    expect(cursors()).toHaveLength(3);
  });

  it('asks again for a next page that a refetch replaced', async () => {
    const { cursors, answerLast, ids, loadMore, refetch } = await setup(6);

    await loadMore();
    await refetch();
    expect(cursors()).toEqual([undefined, 2, undefined]);

    await answerLast();
    expect(cursors()).toEqual([undefined, 2, undefined, 2]);
    await answerLast();
    expect(ids()).toEqual([1, 2, 3, 4]);
    expect(cursors()).toHaveLength(4);
  });

  it('loads the next page a row write cancelled, and the row keeps its new value', async () => {
    const { server, fetchPage, cursors, answerLast } = fakeServer(6);
    let finishWrite = () => {};
    const { wrapper } = queryWrapper();
    const { result } = renderHook(
      () => {
        const list = useInfiniteList(KEY, fetchPage);
        const { rowMutation } = useRowMutation<Row>(KEY);
        const write = useMutation(
          rowMutation({
            mutationFn: ({ id, label }: Row) =>
              new Promise<void>((resolve) => {
                finishWrite = () => {
                  server.rows = server.rows.map((row) => (row.id === id ? { id, label } : row));
                  resolve();
                };
              }),
            patch: (item, { label }) => ({ ...item, label }),
            invalidates: [KEY],
          }),
        );
        return { list, write };
      },
      { wrapper },
    );
    await settle();
    await answerLast();
    const rows = () => result.current.list.items.map(({ id, label }) => `${id} ${label}`);

    act(() => result.current.list.loadMore());
    await settle();
    act(() => result.current.write.mutate({ id: 1, label: 'new' }));
    await settle();
    // Asked again while the write is still on its way, on top of the optimistic row.
    expect(cursors()).toEqual([undefined, 2, 2]);
    expect(rows()).toEqual(['1 new', '2 old']);

    finishWrite();
    await settle();
    // The write's own refetch replaced that request too.
    expect(cursors()).toEqual([undefined, 2, 2, undefined]);
    await answerLast();
    expect(cursors()).toEqual([undefined, 2, 2, undefined, 2]);
    await answerLast();
    expect(rows()).toEqual(['1 new', '2 old', '3 old', '4 old']);
  });

  it('does not repeat a failed next page by itself, only on the next loadMore', async () => {
    const { cursors, answerLast, failLast, ids, loadMore, refetch } = await setup(6);

    await loadMore();
    await failLast();
    expect(cursors()).toEqual([undefined, 2]);
    // Nor after a later refetch: the failure dropped the mark.
    await refetch();
    await answerLast();
    expect(cursors()).toEqual([undefined, 2, undefined]);

    await loadMore();
    expect(cursors()).toEqual([undefined, 2, undefined, 2]);
    await answerLast();
    expect(ids()).toEqual([1, 2, 3, 4]);
  });

  it('asks for nothing after the last page', async () => {
    const { cursors, answerLast, ids, loadMore, refetch } = await setup(2);

    await loadMore();
    await refetch();
    await answerLast();
    expect(ids()).toEqual([1, 2]);
    expect(cursors()).toEqual([undefined, undefined]);
  });

  it('with Table: a refetch that changes the row count asks for one next page, not two', async () => {
    const { server, fetchPage, cursors, answerLast } = fakeServer(6);
    const { client, wrapper } = queryWrapper();
    render(createElement(List, { fetchPage }), { wrapper });
    await settle();
    // Two rows fit the window, so the table is at its end at once.
    await answerLast();
    expect(cursors()).toEqual([undefined, 2]);

    server.pageSize = 3;
    act(() => void client.invalidateQueries({ queryKey: KEY }));
    await settle();
    await answerLast();
    expect(cursors()).toEqual([undefined, 2, undefined, 3]);
  });
});
