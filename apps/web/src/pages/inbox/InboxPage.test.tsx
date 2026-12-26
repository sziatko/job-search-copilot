import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routeTree } from '@/router';
import { FILTERS_BUTTON, filterChipTexts, openFilters } from '@/test/filters';
import { buildHandlers, type FakeVacancy, fakeVacancy } from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';

function renderInbox(rows: FakeVacancy[], path = '/inbox') {
  mswServer.use(...buildHandlers(rows));
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })));
  return router;
}

/** The list requests the page sent, as their query strings. */
function recordListQueries(): Record<string, string>[] {
  const queries: Record<string, string>[] = [];
  mswServer.events.on('request:start', ({ request }) => {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname.endsWith('/vacancies')) {
      queries.push(Object.fromEntries(url.searchParams));
    }
  });
  return queries;
}

function rowOf(company: string) {
  const row = screen.getByText(company).closest('tr');
  if (!row) throw new Error(`No row for ${company}`);
  return within(row);
}

/** Every status button a row can carry, by its bubble — Copy and Details are not
 * status changes. */
const STATUS_VERBS = [
  'Apply',
  'Decline',
  'Save for later',
  'Mark unavailable',
  'Mark not reviewed',
  'Filter out',
  'Back to queue',
];
function offered(company: string) {
  return STATUS_VERBS.filter((name) => rowOf(company).queryByRole('button', { name }));
}

const unanalysed = { matchScore: null, recommendation: null, estimationComment: null } as const;

// A function, not a constant: the fake moves the rows it is given in place.
const inbox = () => [
  fakeVacancy({ id: 1, company: 'Queued Co', status: 'NEW', ...unanalysed }),
  fakeVacancy({ id: 2, company: 'Textless Co', status: 'NEW', fullText: null, ...unanalysed }),
  fakeVacancy({ id: 3, company: 'Mine Co', status: 'FILTERED_OUT', ...unanalysed }),
  fakeVacancy({ id: 4, company: 'Skipped Co', status: 'FILTERED_OUT', recommendation: 'SKIP' }),
  fakeVacancy({ id: 5, company: 'Triaged Co', status: 'NOT_REVIEWED' }),
];

describe('InboxPage tags', () => {
  it.each(['queue', 'no-text', 'filtered-out'])(
    'has the Tags field in every tab: %s',
    async (tab) => {
      const tags = [{ id: 1, name: 'Remote', tone: 'GREEN' } as const];
      const queries = recordListQueries();
      renderInbox(
        inbox().map((row) => ({ ...row, tags })),
        `/inbox?tab=${tab}`,
      );
      const user = userEvent.setup();

      await screen.findByRole('button', { name: FILTERS_BUTTON });
      const modal = await openFilters(user);
      await user.click(await modal.findByRole('checkbox', { name: 'Remote' }));
      await user.click(modal.getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(queries.at(-1)?.tag).toBe('1'));
      expect(filterChipTexts()).toEqual(['Tags: Remote']);
    },
  );

  it('adds a tag to a row from its dialog, and removes it by its ×', async () => {
    const rows = [fakeVacancy({ id: 1, company: 'Acme', status: 'NEW', tags: [] })];
    renderInbox(rows);
    const user = userEvent.setup();

    await screen.findByText('Acme');
    await user.click(rowOf('Acme').getByRole('button', { name: 'Add tag' }));
    const modal = within(await screen.findByRole('dialog', { name: 'Add a tag' }));
    await user.type(modal.getByRole('textbox', { name: 'Tag name' }), 'Contract');
    await user.click(await modal.findByRole('button', { name: 'Create “Contract”' }));

    await rowOf('Acme').findByRole('button', { name: 'Remove tag Contract' });
    await waitFor(() => expect(rows[0].tags.map((tag) => tag.name)).toEqual(['Contract']));
    await waitFor(() =>
      expect(rowOf('Acme').getByRole('button', { name: 'Remove tag Contract' })).toHaveAttribute(
        'aria-disabled',
        'false',
      ),
    );

    await user.click(rowOf('Acme').getByRole('button', { name: 'Remove tag Contract' }));

    await waitFor(() => expect(rows[0].tags).toEqual([]));
  });
});

describe('InboxPage', () => {
  afterEach(() => {
    mswServer.events.removeAllListeners();
    vi.restoreAllMocks();
  });

  it('opens on the Queue: NEW with posting text, asked of the server', async () => {
    const queries = recordListQueries();
    renderInbox(inbox());

    expect(await screen.findByText('Queued Co')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Queue', pressed: true })).toBeInTheDocument();
    for (const other of ['Textless Co', 'Mine Co', 'Skipped Co', 'Triaged Co']) {
      expect(screen.queryByText(other)).not.toBeInTheDocument();
    }
    expect(rowOf('Queued Co').getByText('New')).toBeInTheDocument();
    expect(screen.getByText('Showing 1 of 1')).toBeInTheDocument();
    expect(queries).toEqual([{ limit: '100', status: 'NEW', hasText: 'true', sort: 'newest' }]);
  });

  it('switches to No text and Filtered out, keeping the tab in the URL', async () => {
    const queries = recordListQueries();
    const router = renderInbox(inbox());
    await screen.findByText('Queued Co');
    const user = userEvent.setup();

    await user.click(screen.getByRole('button', { name: 'No text' }));
    expect(await screen.findByText('Textless Co')).toBeInTheDocument();
    expect(screen.queryByText('Queued Co')).not.toBeInTheDocument();
    expect(router.state.location.search).toEqual({ tab: 'no-text' });

    // Both the user's and the analyzer's.
    await user.click(screen.getByRole('button', { name: 'Filtered out' }));
    expect(await screen.findByText('Mine Co')).toBeInTheDocument();
    expect(rowOf('Mine Co').getByText('Filtered out')).toBeInTheDocument();
    expect(screen.getByText('Skipped Co')).toBeInTheDocument();
    expect(screen.queryByText('Textless Co')).not.toBeInTheDocument();
    expect(router.state.location.search).toEqual({ tab: 'filtered-out' });

    expect(queries.slice(1)).toEqual([
      { limit: '100', status: 'NEW', hasText: 'false', sort: 'newest' },
      { limit: '100', status: 'FILTERED_OUT', sort: 'newest' },
    ]);
  });

  it('opens the tab the URL names', async () => {
    renderInbox(inbox(), '/inbox?tab=no-text');
    expect(await screen.findByText('Textless Co')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'No text', pressed: true })).toBeInTheDocument();
  });

  it('falls back to the Queue on a junk ?tab=', async () => {
    renderInbox(inbox(), '/inbox?tab=BOGUS');
    expect(await screen.findByText('Queued Co')).toBeInTheDocument();
  });

  describe('sorting by the headers', () => {
    const table = () => within(screen.getByRole('table'));
    const sortable = () =>
      ['Added', 'Score', 'Rec.', 'Status'].filter((name) =>
        table().queryByRole('button', { name }),
      );
    const tab = (name: string) => screen.getByRole('button', { name });

    it('offers Added in every tab, Score and Rec. in Filtered out only', async () => {
      const router = renderInbox(inbox());
      await screen.findByText('Queued Co');
      const user = userEvent.setup();
      expect(sortable()).toEqual(['Added']);
      expect(table().getByRole('columnheader', { name: 'Added' })).toHaveAttribute(
        'aria-sort',
        'descending',
      );

      await user.click(tab('No text'));
      await screen.findByText('Textless Co');
      expect(sortable()).toEqual(['Added']);

      await user.click(tab('Filtered out'));
      await screen.findByText('Mine Co');
      expect(sortable()).toEqual(['Added', 'Score', 'Rec.']);

      await user.click(table().getByRole('button', { name: 'Score' }));
      await waitFor(() =>
        expect(router.state.location.search).toEqual({ tab: 'filtered-out', sort: 'highestScore' }),
      );
    });

    it('a tab switch keeps an order the new tab offers, and drops another', async () => {
      const router = renderInbox(inbox(), '/inbox?sort=oldest');
      await screen.findByText('Queued Co');
      const user = userEvent.setup();

      await user.click(tab('Filtered out'));
      await screen.findByText('Mine Co');
      expect(router.state.location.search).toEqual({ tab: 'filtered-out', sort: 'oldest' });

      await user.click(table().getByRole('button', { name: 'Rec.' }));
      await waitFor(() =>
        expect(router.state.location.search).toEqual({ tab: 'filtered-out', sort: 'recommended' }),
      );
      await user.click(tab('Queue'));
      await screen.findByText('Queued Co');
      expect(router.state.location.search).toEqual({});
    });

    it('ignores an order the URL names and the tab does not offer', async () => {
      const queries = recordListQueries();
      renderInbox(inbox(), '/inbox?sort=highestScore');
      await screen.findByText('Queued Co');
      expect(queries.map((query) => query.sort)).toEqual(['newest']);
      expect(table().getByRole('columnheader', { name: 'Added' })).toHaveAttribute(
        'aria-sort',
        'descending',
      );
    });
  });

  describe('the filters', () => {
    const groups = (modal: Awaited<ReturnType<typeof openFilters>>) =>
      modal.getAllByRole('group').map((group) => group.querySelector('legend')?.textContent);
    const orders = (modal: Awaited<ReturnType<typeof openFilters>>) =>
      modal.getAllByRole('option').map((option) => option.textContent);

    it('offers Added in every tab, Recommendation and Score in Filtered out only, and their orders', async () => {
      renderInbox(inbox());
      await screen.findByText('Queued Co');
      const user = userEvent.setup();
      const modal = await openFilters(user);
      expect(groups(modal)).toEqual(['Added', 'Sort']);
      expect(orders(modal)).toEqual(['Added, newest first', 'Added, oldest first']);
      await user.click(modal.getByRole('button', { name: 'Cancel' }));

      await user.click(screen.getByRole('button', { name: 'Filtered out' }));
      const filteredOut = await openFilters(user);
      expect(groups(filteredOut)).toEqual(['Recommendation', 'Score', 'Added', 'Sort']);
      expect(orders(filteredOut)).toEqual([
        'Added, newest first',
        'Added, oldest first',
        'Recommendation, Apply first',
        'Recommendation, Pass first',
        'Score, highest first',
        'Score, lowest first',
      ]);
    });

    it('a tab switch keeps the date and drops what the new tab does not offer', async () => {
      const queries = recordListQueries();
      const router = renderInbox(
        inbox(),
        '/inbox?tab=filtered-out&from=2026-08-31&minScore=50&recommendation=SKIP',
      );
      await screen.findByText('Skipped Co');
      expect(screen.queryByText('Mine Co')).not.toBeInTheDocument();
      expect(filterChipTexts()).toEqual([
        'Recommendation: Pass',
        'Score: from 50',
        'Added: from 31 Aug 2026',
      ]);
      expect(queries[0]).toEqual({
        limit: '100',
        status: 'FILTERED_OUT',
        recommendation: 'SKIP',
        minScore: '50',
        addedFrom: new Date(2026, 7, 31).toISOString(),
        sort: 'newest',
      });

      await userEvent.setup().click(screen.getByRole('button', { name: 'Queue' }));
      await screen.findByText('Queued Co');
      expect(router.state.location.search).toEqual({ from: '2026-08-31' });
      expect(filterChipTexts()).toEqual(['Added: from 31 Aug 2026']);
    });

    it('ignores a filter the URL names and the tab does not offer', async () => {
      const queries = recordListQueries();
      const router = renderInbox(inbox(), '/inbox?minScore=50&recommendation=SKIP');
      await screen.findByText('Queued Co');
      expect(filterChipTexts()).toEqual([]);
      expect(queries).toEqual([{ limit: '100', status: 'NEW', hasText: 'true', sort: 'newest' }]);

      // Nor does it wake up in a tab that offers it.
      await userEvent.setup().click(screen.getByRole('button', { name: 'Filtered out' }));
      await screen.findByText('Mine Co');
      expect(router.state.location.search).toEqual({ tab: 'filtered-out' });
    });

    it("says a filter matches nothing, and the tab's own line without one", async () => {
      renderInbox([], '/inbox?from=2026-08-31');
      expect(await screen.findByText('No vacancies match this filter.')).toBeInTheDocument();

      await userEvent.setup().click(screen.getByRole('button', { name: 'Remove filter Added' }));
      expect(await screen.findByText('Nothing is waiting for an analysis.')).toBeInTheDocument();
      expect(screen.queryByText('No vacancies match this filter.')).not.toBeInTheDocument();
    });
  });

  it('says so when a tab is empty', async () => {
    renderInbox([], '/inbox?tab=filtered-out');
    expect(await screen.findByText('Nothing has been filtered out.')).toBeInTheDocument();
  });

  it('offers Filter out on a NEW row, and on a FILTERED_OUT one Back to queue or, analysed, triage', async () => {
    renderInbox(inbox());
    await screen.findByText('Queued Co');
    expect(offered('Queued Co')).toEqual(['Filter out']);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Filtered out' }));
    await screen.findByText('Mine Co');
    expect(offered('Mine Co')).toEqual(['Back to queue']);
    // The server refuses NEW on an analysed row, so it is not offered.
    expect(offered('Skipped Co')).toEqual(['Apply', 'Save for later', 'Mark not reviewed']);
  });

  it('filters a NEW row out, says so, and the row leaves the queue', async () => {
    const success = vi.spyOn(toast, 'success');
    const rows = inbox();
    renderInbox(rows);
    await screen.findByText('Queued Co');

    await userEvent.setup().click(rowOf('Queued Co').getByRole('button', { name: 'Filter out' }));

    await waitFor(() => expect(screen.queryByText('Queued Co')).not.toBeInTheDocument());
    expect(rows[0].status).toBe('FILTERED_OUT');
    expect(success).toHaveBeenCalledWith('Moved to Filtered out', {
      description: 'Backend Engineer — Queued Co',
    });
  });

  it('puts an unanalysed filtered-out row back in the queue', async () => {
    const success = vi.spyOn(toast, 'success');
    const rows = inbox();
    renderInbox(rows, '/inbox?tab=filtered-out');
    await screen.findByText('Mine Co');

    await userEvent.setup().click(rowOf('Mine Co').getByRole('button', { name: 'Back to queue' }));

    await waitFor(() => expect(screen.queryByText('Mine Co')).not.toBeInTheDocument());
    expect(rows[2].status).toBe('NEW');
    expect(success).toHaveBeenCalledWith('Moved to New', {
      description: 'Backend Engineer — Mine Co',
    });
  });

  it('moves an analysed filtered-out row to Not reviewed at once, and it leaves the tab', async () => {
    const rows = inbox();
    renderInbox(rows, '/inbox?tab=filtered-out');
    await screen.findByText('Skipped Co');

    await userEvent
      .setup()
      .click(rowOf('Skipped Co').getByRole('button', { name: 'Mark not reviewed' }));

    await waitFor(() => expect(screen.queryByText('Skipped Co')).not.toBeInTheDocument());
    expect(rows[3].status).toBe('NOT_REVIEWED');
    expect(screen.getByText('Mine Co')).toBeInTheDocument();
  });

  it('saves an analysed filtered-out row for later through its dialog', async () => {
    const rows = inbox();
    renderInbox(rows, '/inbox?tab=filtered-out');
    await screen.findByText('Skipped Co');
    const user = userEvent.setup();

    await user.click(rowOf('Skipped Co').getByRole('button', { name: 'Save for later' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(rows[3].status).toBe('FILTERED_OUT');
    await user.type(dialog.getByRole('textbox', { name: 'Comment' }), 'Worth a look.');
    await user.click(dialog.getByRole('button', { name: 'Save for later' }));

    await waitFor(() => expect(screen.queryByText('Skipped Co')).not.toBeInTheDocument());
    expect(rows[3].status).toBe('SAVED_FOR_LATER');
    expect(rows[3].comments.at(-1)?.body).toBe('Worth a look.');
  });

  it('applies to an analysed filtered-out row through its dialog', async () => {
    const rows = inbox();
    renderInbox(rows, '/inbox?tab=filtered-out');
    await screen.findByText('Skipped Co');
    const user = userEvent.setup();

    await user.click(rowOf('Skipped Co').getByRole('button', { name: 'Apply' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(rows[3].status).toBe('FILTERED_OUT');
    await user.click(dialog.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(screen.queryByText('Skipped Co')).not.toBeInTheDocument());
    expect(rows[3].status).toBe('APPLIED');
  });
});
