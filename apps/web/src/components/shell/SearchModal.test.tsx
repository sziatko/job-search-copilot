import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { routeTree } from '@/router';
import { buildHandlers, type FakeVacancy, fakeVacancy, statsHandler } from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';

const DAY = 86_400_000;

/** Every status but FILTERED_OUT — the context box off and Hide Filtered out on, the default. */
const ALL_BUT_FILTERED_OUT =
  'NEW,NOT_REVIEWED,SAVED_FOR_LATER,DECLINED,UNAVAILABLE,APPLIED,ACTION_NEEDED,INTERVIEW,AWAITING,OFFER,REJECTED';
const EVERY_STATUS =
  'NEW,NOT_REVIEWED,SAVED_FOR_LATER,DECLINED,UNAVAILABLE,FILTERED_OUT,APPLIED,ACTION_NEEDED,INTERVIEW,AWAITING,OFFER,REJECTED';

/** Every GET the page and the modal send, by path and query. */
function recordRequests() {
  const requests: URL[] = [];
  mswServer.events.on('request:start', ({ request }) => {
    if (request.method === 'GET') requests.push(new URL(request.url));
  });
  return requests;
}

/** The modal's own list requests: the page tables never send a `search`. */
const searches = (requests: URL[]) =>
  requests.filter((url) => url.pathname.endsWith('/vacancies') && url.searchParams.has('search'));

function renderAt(path: string, rows: FakeVacancy[]) {
  mswServer.use(...buildHandlers(rows), statsHandler());
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })));
  return router;
}

/** The top bar's Search: the page's own toolbar has none. */
async function topbarSearch() {
  return within(await screen.findByRole('banner')).getByRole('button', { name: 'Search' });
}

async function openSearch() {
  const user = userEvent.setup();
  await user.click(await topbarSearch());
  const dialog = await screen.findByRole('dialog', { name: 'Search vacancies' });
  return { user, modal: within(dialog) };
}

afterEach(() => mswServer.events.removeAllListeners());

describe('SearchModal', () => {
  it('focuses the search field on open', async () => {
    renderAt('/vacancies', [fakeVacancy()]);
    const { modal } = await openSearch();
    expect(modal.getByRole('searchbox')).toHaveFocus();
  });

  it.each([
    ['/vacancies', 'NOT_REVIEWED,SAVED_FOR_LATER,DECLINED,UNAVAILABLE'],
    ['/applications', 'APPLIED,ACTION_NEEDED,INTERVIEW,AWAITING,OFFER,REJECTED'],
    ['/inbox', 'NEW,FILTERED_OUT'],
  ])(
    "opens from the top bar on %s; the context box sends that page's statuses",
    async (path, context) => {
      const requests = recordRequests();
      renderAt(path, [fakeVacancy()]);
      const { user, modal } = await openSearch();

      await user.type(
        modal.getByRole('searchbox', { name: /search company, role or #id/i }),
        'acme',
      );
      await waitFor(() =>
        expect(searches(requests).at(-1)?.searchParams.get('status')).toBe(ALL_BUT_FILTERED_OUT),
      );
      expect(searches(requests).at(-1)?.searchParams.get('search')).toBe('acme');

      // Every status of the page, whatever its own filter shows (/vacancies' is NOT_REVIEWED).
      await user.click(modal.getByRole('checkbox', { name: 'Search in context' }));
      await waitFor(() =>
        expect(searches(requests).at(-1)?.searchParams.get('status')).toBe(context),
      );
    },
  );

  it.each(['/', '/vacancies/1', '/profile', '/settings'])(
    'has no context box on %s',
    async (path) => {
      const requests = recordRequests();
      renderAt(path, [fakeVacancy({ id: 1 })]);
      const { user, modal } = await openSearch();

      expect(modal.queryByRole('checkbox', { name: 'Search in context' })).not.toBeInTheDocument();
      await user.type(modal.getByRole('searchbox'), 'acme');
      await waitFor(() =>
        expect(searches(requests).at(-1)?.searchParams.get('status')).toBe(ALL_BUT_FILTERED_OUT),
      );
    },
  );

  it.each(['/inbox', '/vacancies', '/applications'])(
    'has the Search button in the top bar, not in the page, on %s',
    async (path) => {
      renderAt(path, [fakeVacancy()]);
      const banner = within(await screen.findByRole('banner'));
      expect(banner.getAllByRole('button', { name: 'Search' })).toHaveLength(1);
      expect(banner.getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
      expect(within(screen.getByRole('main')).queryByRole('button', { name: 'Search' })).toBeNull();
    },
  );

  it('closes when the path changes, not when the search params do', async () => {
    const router = renderAt('/', [fakeVacancy()]);
    await screen.findByRole('banner');
    await router.navigate({ to: '/inbox' });
    const { modal } = await openSearch();
    expect(modal.getByRole('checkbox', { name: 'Search in context' })).toBeInTheDocument();

    await router.navigate({ to: '/inbox', search: { tab: 'no-text' } });
    expect(screen.getByRole('dialog', { name: 'Search vacancies' })).toBeInTheDocument();

    router.history.back();
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(screen.getByRole('dialog', { name: 'Search vacancies' })).toBeInTheDocument();

    router.history.back();
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    router.history.forward();
    router.history.forward();
    await waitFor(() => expect(router.state.location.pathname).toBe('/inbox'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Hide Filtered out applies only while the context box is off', async () => {
    const requests = recordRequests();
    renderAt('/vacancies', [fakeVacancy()]);
    const { user, modal } = await openSearch();

    const context = modal.getByRole('checkbox', { name: 'Search in context' });
    expect(context).not.toBeChecked();
    const hide = modal.getByRole('checkbox', { name: 'Hide Filtered out' });
    expect(hide).toBeChecked();
    expect(hide).toBeEnabled();

    await user.type(modal.getByRole('searchbox'), 'acme');
    await waitFor(() =>
      expect(searches(requests).at(-1)?.searchParams.get('status')).toBe(ALL_BUT_FILTERED_OUT),
    );
    await user.click(hide);
    await waitFor(() =>
      expect(searches(requests).at(-1)?.searchParams.get('status')).toBe(EVERY_STATUS),
    );

    await user.click(context);
    expect(hide).toBeDisabled();
    await user.click(context);
    expect(hide).toBeEnabled();
  });

  it("shows its results in the company modal's rows, and leaves the page's table alone", async () => {
    renderAt('/vacancies', [
      fakeVacancy({ id: 1, company: 'Acme', title: 'Backend Engineer' }),
      fakeVacancy({ id: 2, company: 'Beta Corp', title: 'Frontend Lead' }),
      // Off the page's filter, and quiet for 45 days: the ⏳ and the CV come from the
      // applications join.
      fakeVacancy({
        id: 3,
        company: 'Acme',
        title: 'Data Engineer',
        status: 'INTERVIEW',
        statusChangedAt: new Date(Date.now() - 45 * DAY).toISOString(),
        usedTailoredResume: true,
        sentCoverLetter: true,
        tags: [{ id: 1, name: 'Remote', tone: 'GREEN' }],
      }),
    ]);
    await screen.findByText('Beta Corp');
    const { user, modal } = await openSearch();
    await user.type(modal.getByRole('searchbox'), 'acme');

    await modal.findByText('Data Engineer');
    expect(modal.getByText('2 vacancies, newest first')).toBeInTheDocument();
    expect(modal.queryByText('Frontend Lead')).not.toBeInTheDocument();
    const row = (title: string) => within(modal.getByText(title).closest('tr') as HTMLElement);
    expect(row('Data Engineer').getByText('Interview')).toBeInTheDocument();
    expect(
      within(row('Data Engineer').getByRole('list', { name: 'Tags' })).getByText('Remote'),
    ).toBeInTheDocument();
    expect(row('Backend Engineer').queryByRole('list', { name: 'Tags' })).not.toBeInTheDocument();
    expect(
      row('Backend Engineer').getByRole('button', { name: /copy backend engineer/i }),
    ).toBeInTheDocument();
    expect(
      row('Backend Engineer').getByRole('link', { name: /open vacancy details/i }),
    ).toHaveAttribute('target', '_blank');
    expect(
      within(await row('Data Engineer').findByText('⏳')).getByText('45 days since last update'),
    ).toBeInTheDocument();
    // Date, Vacancy, Score, Status, Salary, CV / CL, Actions.
    const flags = (title: string) =>
      (modal.getByText(title).closest('tr') as HTMLTableRowElement).cells[5];
    expect(flags('Data Engineer')).toHaveTextContent('✓ / ✓');
    expect(flags('Backend Engineer')).toHaveTextContent('— / —');

    // The page's table still lists its own NOT_REVIEWED rows, Beta Corp included.
    const page = within(screen.getByRole('region', { name: 'Vacancies' }));
    expect(page.getByText('Beta Corp')).toBeInTheDocument();
    expect(page.queryByText('Data Engineer')).not.toBeInTheDocument();
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
  });

  it('asks nothing for an empty or blank term', async () => {
    const requests = recordRequests();
    renderAt('/vacancies', [fakeVacancy()]);
    await screen.findByText('Showing 1 of 1');
    const before = requests.length;

    const { user, modal } = await openSearch();
    expect(modal.getByText('Type a company, role or #id.')).toBeInTheDocument();
    await user.type(modal.getByRole('searchbox'), '   ');
    await user.click(modal.getByRole('checkbox', { name: 'Search in context' }));
    await user.click(modal.getByRole('checkbox', { name: 'Search in context' }));
    // Past the box's 200 ms debounce: absence needs a wait, there is no event to await.
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(requests.slice(before)).toEqual([]);
    expect(modal.queryByRole('table')).not.toBeInTheDocument();
    // The table's place holds an empty state, not nothing.
    expect(modal.getByText('Type a company, role or #id.')).toBeInTheDocument();
  });

  it('shows an empty state for no match, and the table once rows come back', async () => {
    renderAt('/vacancies', [fakeVacancy({ company: 'Acme' })]);
    const { user, modal } = await openSearch();
    const box = modal.getByRole('searchbox');

    await user.type(box, 'zzz');
    expect(await modal.findByText('No vacancies match.')).toBeInTheDocument();
    expect(modal.queryByRole('table')).not.toBeInTheDocument();

    await user.clear(box);
    await user.type(box, 'acme');
    expect(await modal.findByRole('table')).toBeInTheDocument();
    expect(modal.getByText('1 vacancy, newest first')).toBeInTheDocument();
    expect(modal.queryByText('No vacancies match.')).not.toBeInTheDocument();
  });
});
