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
 * asked for" is checked after anything that could have asked. Turns of the event loop, not
 * one long wait: on a busy machine that can end before the work queued behind it. */
const settle = () =>
  act(async () => {
    for (let turn = 0; turn < 10; turn++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 2));
    }
  });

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

/** The same, beside a row write that waits until the test finishes it. */
async function setupWithWrite(count: number) {
  const fake = fakeServer(count);
  const { server, fetchPage } = fake;
  let finish = () => {};
  const { wrapper } = queryWrapper();
  const { result } = renderHook(
    () => {
      const list = useInfiniteList(KEY, fetchPage);
      const { rowMutation } = useRowMutation<Row>(KEY);
      const write = useMutation(
        rowMutation({
          mutationFn: ({ id, label }: Row) =>
            new Promise<void>((resolve) => {
              finish = () => {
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
  await fake.answerLast();
  return {
    ...fake,
    rows: () => result.current.list.items.map(({ id, label }) => `${id} ${label}`),
    loadMore: () => {
      act(() => result.current.list.loadMore());
      return settle();
    },
    write: (row: Row) => {
      act(() => result.current.write.mutate(row));
      return settle();
    },
    finishWrite: () => {
      finish();
      return settle();
    },
  };
}

function List({ fetchPage }: { fetchPage: Parameters<typeof useInfiniteList<Row>>[1] }) {
  const { items, loading, loadMore } = useInfiniteList(KEY, fetchPage);
  return createElement(Table<Row>, {
    columns: [{ header: 'Id', cell: ({ id }) => id, skeleton: null }],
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
    const { cursors, answerLast, loadMore, write, finishWrite, rows } = await setupWithWrite(6);

    await loadMore();
    await write({ id: 1, label: 'new' });
    // Asked again while the write is still on its way, on top of the optimistic row.
    expect(cursors()).toEqual([undefined, 2, 2]);
    expect(rows()).toEqual(['1 new', '2 old']);

    await finishWrite();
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

  it('loads the next page when a row write cancels the retry of a failed one', async () => {
    const { cursors, answerLast, failLast, loadMore, write, finishWrite, rows } =
      await setupWithWrite(6);

    await loadMore();
    await failLast();
    await loadMore();
    await write({ id: 1, label: 'new' });
    expect(cursors()).toEqual([undefined, 2, 2, 2]);

    await finishWrite();
    await answerLast();
    await answerLast();
    expect(cursors()).toEqual([undefined, 2, 2, 2, undefined, 2]);
    expect(rows()).toEqual(['1 new', '2 old', '3 old', '4 old']);
  });

  it.each([
    ['one page, its last', 2],
    ['two pages loaded, more to come', 6],
  ])('asks only for the first page of a new filter, after a list with %s', async (_, count) => {
    const before = fakeServer(count);
    const after = fakeServer(6);
    const { wrapper } = queryWrapper();
    const { result, rerender } = renderHook(
      ({ filter, fetchPage }) => useInfiniteList([...KEY, filter], fetchPage),
      { wrapper, initialProps: { filter: 'before', fetchPage: before.fetchPage } },
    );
    await settle();
    await before.answerLast();
    act(() => result.current.loadMore());
    await settle();
    await before.answerLast();

    rerender({ filter: 'after', fetchPage: after.fetchPage });
    await settle();
    await after.answerLast();
    expect(result.current.items.map(({ id }) => id)).toEqual([1, 2]);
    expect(after.cursors()).toEqual([undefined]);
  });

  it('asks for nothing after the last page', async () => {
    const { cursors, answerLast, ids, loadMore, refetch } = await setup(2);

    await loadMore();
    await refetch();
    await answerLast();
    expect(ids()).toEqual([1, 2]);
    expect(cursors()).toEqual([undefined, undefined]);
  });

  it('loads a next page that a refetch finds, when the end was reached during it', async () => {
    const { server, cursors, answerLast, ids, loadMore, refetch } = await setup(2);

    await refetch();
    await loadMore();
    server.rows.push({ id: 3, label: 'old' });
    await answerLast();
    expect(cursors()).toEqual([undefined, undefined, 2]);
    await answerLast();
    expect(ids()).toEqual([1, 2, 3]);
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
