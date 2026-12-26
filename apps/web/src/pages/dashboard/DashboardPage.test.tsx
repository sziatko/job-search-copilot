import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRouter,
  RouterContextProvider,
  RouterProvider,
} from '@tanstack/react-router';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { createElement } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import type { RecentMove, Stats } from '@/lib/stats/types';
import { routeTree } from '@/router';
import {
  API_URL,
  buildHandlers,
  fakeStats,
  fakeVacancy,
  holdGet,
  statsHandler,
} from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';
import { expectLoadedPage, expectSkeletonPage } from '@/test/skeleton';
import { RecentActivityCard } from './RecentActivityCard';

// The server counts (ADR-0031); what is left here is how the numbers are shown — the
// funnel's labels and conversions, the response rate — and that the review queue is
// asked of the server in its order.

function renderIndex() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })));
}

function renderDashboard(stats: Stats = fakeStats(), vacancies = [fakeVacancy()]) {
  mswServer.use(...buildHandlers(vacancies), statsHandler(stats));
  renderIndex();
}

/** Each funnel row's text: label, value, conversion. */
async function funnelRows() {
  await screen.findByRole('heading', { name: /pipeline funnel/i });
  return screen
    .getAllByTestId('funnel-row')
    .map((row) => Array.from(row.children).map((cell) => cell.textContent));
}

/** Each "Dropped out" row's text: label, value. */
async function droppedRows() {
  await screen.findByRole('heading', { name: /dropped out/i });
  return screen
    .getAllByTestId('fact-row')
    .map((row) => Array.from(row.children).map((cell) => cell.textContent));
}

describe('DashboardPage', () => {
  afterEach(() => {
    mswServer.events.removeAllListeners();
  });

  it('draws the funnel Logged → Interview, each stage against the one above', async () => {
    renderDashboard(
      fakeStats({ logged: 200, recommended: 150, applied: 30, responded: 10, interview: 4 }),
    );

    expect(await funnelRows()).toEqual([
      ['Logged', '', '200', 'baseline'],
      ['Recommended', '', '150', '75% of logged'],
      ['Applied', '', '30', '20% of recommended'],
      ['Got a response', '', '10', '33% of applied'],
      ['Interview', '', '4', '40% of got a response'],
    ]);
  });

  it('lists what dropped out under the funnel', async () => {
    // Not `logged − recommended`: that counted the 100 still awaiting analysis too.
    const stats = fakeStats({
      logged: 1248,
      awaitingAnalysis: 100,
      recommended: 524,
      notRecommended: 624,
      declined: 40,
      unavailable: 12,
    });
    stats.pipeline.byStatus.REJECTED = 90;
    stats.pipeline.timedOut = 70;
    renderDashboard(stats);

    expect(await droppedRows()).toEqual([
      ['Not recommended by the analyzer', '624'],
      ['Declined by you', '40'],
      ['No longer accepting applications', '12'],
      ['Rejected', '90'],
      ['Timed out (no move for 30+ days)', '70'],
    ]);
  });

  it('shows how many vacancies await their analysis', async () => {
    renderDashboard(fakeStats({ logged: 30, awaitingAnalysis: 12 }));

    await screen.findByRole('heading', { name: /pipeline funnel/i });
    const tile = screen
      .getAllByTestId('kpi-tile')
      .find((t) => within(t).queryByText('Awaiting analysis'));
    expect(tile).toHaveTextContent('12');
    expect(tile).toHaveTextContent('in the inbox, not yet scored');
  });

  it('shows a dash, not NaN or Infinity, below an empty stage', async () => {
    renderDashboard(fakeStats({ logged: 5 }));

    const rows = await funnelRows();
    expect(rows[1][3]).toBe('0% of logged');
    expect(rows[2][3]).toBe('—');
  });

  it('shows a response rate of 0 before the first application', async () => {
    renderDashboard();
    expect(await screen.findByText('0% response rate')).toBeInTheDocument();
  });

  it('rounds the response rate to one decimal', async () => {
    renderDashboard(fakeStats({ applied: 3, responded: 1, actionNeeded: 1 }));
    expect(await screen.findByText('33.3% response rate')).toBeInTheDocument();
    expect(screen.getByText('1 need your reply')).toBeInTheDocument();
  });

  it('asks the server for the top ten untriaged, recommended first, and keeps its order', async () => {
    const requests: URLSearchParams[] = [];
    mswServer.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/vacancies')) requests.push(url.searchParams);
    });
    renderDashboard(fakeStats(), [
      fakeVacancy({ id: 1, title: 'Skip me', recommendation: 'SKIP', matchScore: 99 }),
      fakeVacancy({ id: 2, title: 'Apply me', recommendation: 'APPLY', matchScore: 70 }),
      fakeVacancy({ id: 3, title: 'Triaged', status: 'DECLINED', matchScore: 100 }),
    ]);

    await screen.findByText('Apply me');
    const queue = screen.getByRole('list', { name: 'Needs your review' });
    const links = within(queue).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Apply me', 'Skip me']);
    const rows = within(queue).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('#2');
    expect(rows[1]).toHaveTextContent('#1');
    expect(within(queue).queryByRole('link', { name: /^Review / })).not.toBeInTheDocument();
    expect(requests.map((q) => Object.fromEntries(q))).toEqual([
      { status: 'NOT_REVIEWED', sort: 'recommended', limit: '10' },
    ]);
  });

  it('lists ten of a longer queue', async () => {
    // Ten fill the funnel card's height on a desktop; the card scrolls past that.
    renderDashboard(
      fakeStats(),
      Array.from({ length: 12 }, (_, i) => fakeVacancy({ id: i + 1, title: `Role ${i + 1}` })),
    );

    await screen.findByText('Role 12');
    const queue = screen.getByRole('list', { name: 'Needs your review' });
    expect(within(queue).getAllByRole('listitem')).toHaveLength(10);
  });

  it('lists recent moves from the stats', async () => {
    renderDashboard(
      fakeStats({
        recent: [
          {
            id: 9,
            vacancyId: 1,
            status: 'INTERVIEW',
            createdAt: new Date().toISOString(),
            company: 'Acme',
            title: 'Backend Engineer',
          },
        ],
      }),
      [],
    );

    await screen.findByRole('heading', { name: 'Recent activity' });
    expect(screen.getByText('Status changes in the last 48 hours')).toBeInTheDocument();
    const activity = screen.getByRole('list', { name: 'Recent activity' });
    const row = within(activity).getByRole('listitem');
    // The row's one link leads to the vacancy's page.
    const links = within(row).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName('Backend Engineer');
    expect(links[0]).toHaveAttribute('href', '/vacancies/1');
    expect(row).toHaveTextContent('Acme #1');
    expect(row).toHaveTextContent('Interview');
    expect(row).not.toHaveTextContent('Interview scheduled');
  });

  it('lists triage moves with their status', async () => {
    const at = new Date().toISOString();
    renderDashboard(
      fakeStats({
        recent: [
          {
            id: 3,
            vacancyId: 1,
            status: 'DECLINED',
            createdAt: at,
            company: 'Acme',
            title: 'Backend Engineer',
          },
          {
            id: 2,
            vacancyId: 2,
            status: 'SAVED_FOR_LATER',
            createdAt: at,
            company: 'Acme',
            title: 'Backend Engineer',
          },
          {
            id: 1,
            vacancyId: 3,
            status: 'UNAVAILABLE',
            createdAt: at,
            company: 'Acme',
            title: 'Backend Engineer',
          },
        ],
      }),
      [],
    );

    const activity = await screen.findByRole('list', { name: 'Recent activity' });
    const rows = within(activity).getAllByRole('listitem');
    for (const [row, label] of [
      [rows[0], 'Declined'],
      [rows[1], 'Saved for later'],
      [rows[2], 'Unavailable'],
    ] as const) {
      expect(within(row).getAllByText(label)).toHaveLength(1);
    }
    expect(activity).not.toHaveTextContent('Marked unavailable');
  });

  it('says there were no status changes in the last 48 hours', async () => {
    renderDashboard(fakeStats({ recent: [] }), []);

    expect(await screen.findByText('No status changes in the last 48 hours.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Recent activity' })).not.toBeInTheDocument();
  });

  it('says everything is triaged when the review queue is empty', async () => {
    renderDashboard(fakeStats(), []);

    expect(await screen.findByText('Everything is triaged. Nice.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Needs your review' })).not.toBeInTheDocument();
  });

  it('filters Recent activity by a status chip', async () => {
    const user = userEvent.setup();
    const at = new Date().toISOString();
    renderDashboard(
      fakeStats({
        recent: [
          { id: 3, vacancyId: 1, status: 'DECLINED', createdAt: at, company: 'Acme', title: 'One' },
          {
            id: 2,
            vacancyId: 2,
            status: 'INTERVIEW',
            createdAt: at,
            company: 'Acme',
            title: 'Two',
          },
          {
            id: 1,
            vacancyId: 3,
            status: 'DECLINED',
            createdAt: at,
            company: 'Acme',
            title: 'Three',
          },
        ],
      }),
      [],
    );

    const chips = await screen.findByRole('group', { name: 'Filter by status' });
    expect(
      within(chips)
        .getAllByRole('button')
        .map((chip) => chip.getAttribute('aria-label')),
    ).toEqual(['All: 3', 'Interview: 1', 'Declined: 2']);

    await user.click(within(chips).getByRole('button', { name: 'Declined: 2' }));

    const activity = screen.getByRole('list', { name: 'Recent activity' });
    expect(within(activity).getAllByRole('listitem')).toHaveLength(2);
    expect(within(chips).getByRole('button', { name: 'Declined: 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(chips).getByRole('button', { name: 'All: 3' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(within(chips).getByRole('button', { name: 'Interview: 1' })).toBeInTheDocument();

    await user.click(within(chips).getByRole('button', { name: 'All: 3' }));
    expect(within(activity).getAllByRole('listitem')).toHaveLength(3);
  });

  it('switches a chip from the keyboard', async () => {
    const user = userEvent.setup();
    renderDashboard(
      fakeStats({
        recent: [
          {
            id: 1,
            vacancyId: 1,
            status: 'OFFER',
            createdAt: new Date().toISOString(),
            company: 'Acme',
            title: 'One',
          },
        ],
      }),
      [],
    );

    const chips = await screen.findByRole('group', { name: 'Filter by status' });
    const offer = within(chips).getByRole('button', { name: 'Offer: 1' });
    await user.click(within(chips).getByRole('button', { name: 'All: 1' }));
    await user.tab();
    expect(offer).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(offer).toHaveAttribute('aria-pressed', 'true');
  });

  it('goes back to All when the chosen status leaves the feed', async () => {
    const user = userEvent.setup();
    const at = new Date().toISOString();
    const declined: RecentMove = {
      id: 2,
      vacancyId: 2,
      status: 'DECLINED',
      createdAt: at,
      company: 'Acme',
      title: 'Two',
    };
    const applied: RecentMove = { ...declined, id: 1, vacancyId: 1, status: 'APPLIED' };
    const router = createRouter({ routeTree, history: createMemoryHistory() });
    const card = (items: RecentMove[]) => (
      <RouterContextProvider router={router}>
        <RecentActivityCard items={items} />
      </RouterContextProvider>
    );
    const { rerender } = render(card([declined, applied]));

    await user.click(screen.getByRole('button', { name: 'Declined: 1' }));
    rerender(card([applied]));
    expect(screen.getByRole('button', { name: 'All: 1' })).toHaveAttribute('aria-pressed', 'true');

    rerender(card([declined, applied]));
    expect(screen.getByRole('button', { name: 'All: 2' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('has no chips for an empty feed', async () => {
    renderDashboard(fakeStats({ recent: [] }), []);

    await screen.findByText('No status changes in the last 48 hours.');
    expect(screen.queryByRole('group', { name: 'Filter by status' })).not.toBeInTheDocument();
  });

  it('draws skeleton tiles while it loads, the numbers after', async () => {
    const at = new Date().toISOString();
    const hold = holdGet('/stats');
    mswServer.use(
      hold.handler,
      ...buildHandlers([fakeVacancy()]),
      statsHandler(
        fakeStats({
          recent: [
            { id: 2, vacancyId: 1, status: 'APPLIED', createdAt: at, company: 'Acme', title: 'A' },
            { id: 1, vacancyId: 2, status: 'DECLINED', createdAt: at, company: 'Acme', title: 'B' },
          ],
        }),
      ),
    );
    renderIndex();

    const page = await expectSkeletonPage();
    const tiles = within(page).getAllByTestId('kpi-tile').length;
    hold.release();

    expect(await screen.findByRole('heading', { name: /pipeline funnel/i })).toBeInTheDocument();
    expectLoadedPage();
    // A skeleton for each tile the page draws, so a new one is not missed. The chips
    // are data, not tiles. The boxes' places and heights are compared in
    // `e2e/dashboard.spec.ts`.
    const chips = screen.getByRole('group', { name: 'Filter by status' });
    const loaded = screen.getAllByTestId('kpi-tile').filter((tile) => !chips.contains(tile));
    expect(loaded).toHaveLength(tiles);
  });

  it('shows the texts that need no data while the numbers load, hidden from a reader', async () => {
    const hold = holdGet('/stats');
    mswServer.use(hold.handler, ...buildHandlers([]), statsHandler());
    renderIndex();

    const page = await expectSkeletonPage();
    for (const text of [
      // Tiles; "Logged" and "Recommended" are funnel stages too.
      'Awaiting analysis',
      'Awaiting triage',
      'Applications sent',
      'Interviews',
      'postings seen, deduped by URL',
      'in the inbox, not yet scored',
      'scored, not yet decided',
      'analyzer says apply',
      // Sections.
      'Pipeline funnel',
      'From logged to interview',
      'Dropped out',
      'Where the rest went',
      'Needs your review',
      'Top recommended, not yet triaged',
      'Recent activity',
      'Status changes in the last 48 hours',
      // Funnel.
      'Applied',
      'Got a response',
      'Interview',
      // Dropped out.
      'Not recommended by the analyzer',
      'Declined by you',
      'No longer accepting applications',
      'Rejected',
      'Timed out (no move for 30+ days)',
    ]) {
      expect(within(page).getByText(text)).toBeInTheDocument();
    }
    for (const both of ['Logged', 'Recommended']) {
      expect(within(page).getAllByText(both)).toHaveLength(2);
    }
    expect(within(page).queryByRole('heading')).not.toBeInTheDocument();
    // Without the hidden parts, only "Loading…" is left.
    const heard = page.cloneNode(true) as HTMLElement;
    for (const hidden of heard.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
    expect(heard).toHaveTextContent(/^Loading…$/);
    hold.release();
    await screen.findByRole('heading', { name: /pipeline funnel/i });
  });

  it('surfaces a load error instead of throwing', async () => {
    mswServer.use(
      http.get(`${API_URL}/stats`, () => HttpResponse.json(null, { status: 500 })),
      ...buildHandlers([]),
    );
    renderIndex();

    expect(
      await screen.findByText(/failed to load the dashboard: .*HTTP 500/i),
    ).toBeInTheDocument();
  });
});
