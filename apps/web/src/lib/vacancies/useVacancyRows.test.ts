import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { fakeVacancy } from '@/test/msw/handlers';
import { VACANCY_ACTION, type VacancyListItem } from './types';
import { useVacancyRows } from './useVacancyRows';

const row: VacancyListItem = {
  ...fakeVacancy(),
  companyMatchCount: 1,
  hasAnalysis: true,
  hasText: true,
  application: null,
};

describe('useVacancyRows', () => {
  // The page tests drive the dialogs through the DOM, where an open modal blocks the
  // table — so only here can a second request arrive while one dialog is open.
  it('keeps one dialog open: a second request replaces the first', async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const { result } = renderHook(
      () => useVacancyRows(['dialogs'], async () => ({ items: [row], total: 1, nextCursor: null })),
      { wrapper },
    );
    await waitFor(() => expect(result.current.items).toHaveLength(1));

    act(() => result.current.requestActionChange(row.id, VACANCY_ACTION.DECLINED));
    expect(result.current.dialog?.kind).toBe(VACANCY_ACTION.DECLINED);

    act(() => result.current.requestAddTag(row));
    expect(result.current.dialog).toEqual({ kind: 'tag', row });
  });
});
