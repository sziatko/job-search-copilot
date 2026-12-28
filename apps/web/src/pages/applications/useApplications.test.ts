import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, HttpResponse, http } from 'msw';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplicationPage } from '@/lib/applications/api';
import type { Stats } from '@/lib/stats/types';
import { applyStatuses, filterChipTexts, openFilters } from '@/test/filters';
import {
  buildHandlers,
  type FakeVacancy,
  fakeStats,
  fakeVacancy,
  holdGet,
  statsHandler,
} from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';
import { renderAt } from '@/test/renderAt';
import { companyOrder } from '@/test/rows';
import { expectLoadedTable, expectSkeletonTable } from '@/test/skeleton';

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

/** A vacancy in the pipeline — the rows /applications lists. */
function application(overrides: Partial<FakeVacancy> = {}): FakeVacancy {
  // Dates are relative to now, not fixed: the KPI row's Active/Timeout tiles are
  // derived from them, so a literal date would make these tests rot on the calendar.
  const applied = daysAgo(10);
  return fakeVacancy({
    status: 'APPLIED',
    // Applying is the last move until the status changes again.
    appliedAt: applied,
    statusChangedAt: applied,
    ...overrides,
  });
}

/** The fake table plus `/stats` — the strip reads the server's counts, not the rows. */
function serve(rows: FakeVacancy[], stats: Stats = fakeStats()) {
  mswServer.use(...buildHandlers(rows), statsHandler(stats));
}

/** `GET /applications` answering one fixed page, for the tests that shadow the fake. */
function onePage(...items: (FakeVacancy & { timedOut?: boolean })[]) {
  return http.get('http://localhost:3000/api/v1/applications', () =>
    HttpResponse.json({
      // The two fields the list derives (the fake derives them, `FakeVacancy` has none).
      items: items.map((item) => ({ timedOut: false, companyMatchCount: 1, ...item })),
      total: items.length,
      nextCursor: null,
    }),
  );
}

/** Every cached row under the list prefix — the pages of every key. */
function cachedRows(client: QueryClient) {
  return client
    .getQueriesData<InfiniteData<ApplicationPage>>({ queryKey: ['applications'] })
    .flatMap(([, data]) => data?.pages.flatMap((page) => page.items) ?? []);
}

function renderApplications(path = '/applications') {
  return renderAt(path);
}

/** The one row's pipeline select. */
const rowSelect = () =>
  within(screen.getByRole('table')).getByRole('combobox', { name: /^Status/ });

afterEach(() => {
  vi.restoreAllMocks();
  mswServer.events.removeAllListeners();
});

describe('ApplicationsPage / useApplications', () => {
  it("shows a row's tags, and no list on a row without any", async () => {
    serve([
      application({ id: 1, company: 'Acme', tags: [{ id: 1, name: 'Remote', tone: 'GREEN' }] }),
      application({ id: 2, company: 'Beta Corp' }),
    ]);
    renderApplications();
    await screen.findByText('Acme');

    const row = (company: string) => within(screen.getByText(company).closest('tr') as HTMLElement);
    expect(
      within(row('Acme').getByRole('list', { name: 'Tags' })).getByText('Remote'),
    ).toBeInTheDocument();
    expect(row('Beta Corp').queryByRole('list', { name: 'Tags' })).not.toBeInTheDocument();
  });

  it('holds the status select and Edit during a tag write', async () => {
    serve([
      application({ id: 1, company: 'Acme', tags: [{ id: 1, name: 'Remote', tone: 'GREEN' }] }),
    ]);
    mswServer.use(
      http.post('http://localhost:3000/api/v1/vacancies/tags', async () => {
        await delay(300);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderApplications();
    await screen.findByText('Acme');

    await userEvent.click(screen.getByRole('button', { name: 'Remove tag Remote' }));

    await waitFor(() => {
      expect(rowSelect()).toBeDisabled();
      expect(screen.getByRole('button', { name: /^Edit / })).toBeDisabled();
    });
    await waitFor(() => expect(rowSelect()).toBeEnabled());
  });

  it('adds a tag to a row and removes one', async () => {
    const rows = [
      application({ id: 1, company: 'Acme', tags: [{ id: 1, name: 'Remote', tone: 'GREEN' }] }),
    ];
    mswServer.use(
      ...buildHandlers(rows, [{ id: 2, name: 'Contract', tone: 'AMBER' }]),
      statsHandler(),
    );
    renderApplications();
    await screen.findByText('Acme');
    const user = userEvent.setup();
    const row = () => within(screen.getByText('Acme').closest('tr') as HTMLElement);
    const chips = () =>
      within(row().getByRole('list', { name: 'Tags' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);

    await user.click(row().getByRole('button', { name: 'Add tag' }));
    const modal = within(await screen.findByRole('dialog', { name: 'Add a tag' }));
    await user.click(await modal.findByRole('button', { name: 'Contract' }));

    await waitFor(() => expect(chips()).toEqual(['Contract', 'Remote']));
    await waitFor(() =>
      expect(rows[0].tags.map((tag) => tag.name)).toEqual(['Contract', 'Remote']),
    );
    await waitFor(() => expect(rowSelect()).toBeEnabled());

    await user.click(row().getByRole('button', { name: 'Remove tag Remote' }));

    await waitFor(() => expect(chips()).toEqual(['Contract']));
    await waitFor(() => expect(rows[0].tags.map((tag) => tag.name)).toEqual(['Contract']));
  });

  it('sends the picked tags', async () => {
    serve([
      application({ id: 1, company: 'Acme', tags: [{ id: 1, name: 'Remote', tone: 'GREEN' }] }),
      application({ id: 2, company: 'Beta Corp' }),
    ]);
    const sent: (string | null)[] = [];
    mswServer.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/applications')) sent.push(url.searchParams.get('tag'));
    });
    renderApplications();
    await screen.findByText('Beta Corp');
    const user = userEvent.setup();

    const modal = await openFilters(user);
    await user.click(await modal.findByRole('checkbox', { name: 'Remote' }));
    await user.click(modal.getByRole('button', { name: 'Apply' }));

    await waitFor(() => expect(screen.queryByText('Beta Corp')).not.toBeInTheDocument());
    expect(sent.at(-1)).toBe('1');
    expect(screen.getByText('Acme')).toBeInTheDocument();

    // A row whose picked tag is taken off leaves the list.
    await user.click(screen.getByRole('button', { name: 'Remove tag Remote' }));
    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument());
  });

  it('lists applications', async () => {
    serve([
      application({ id: 1, company: 'Acme', title: 'Backend Engineer' }),
      application({ id: 2, company: 'Beta Corp', title: 'Frontend Lead' }),
    ]);
    renderApplications();
    await screen.findByText('Acme');
    expect(screen.getByText('Beta Corp')).toBeInTheDocument();
  });

  it('draws skeleton rows under its header while the first page loads', async () => {
    serve([application({ id: 1, company: 'Acme', title: 'Backend Engineer' })]);
    const hold = holdGet('/applications');
    mswServer.use(hold.handler);
    renderApplications();

    const table = await expectSkeletonTable('Role', 3);
    // The skeleton stands in for the empty state too, until there is data to judge.
    expect(screen.queryByText('No applications recorded yet.')).not.toBeInTheDocument();
    hold.release();
    await expectLoadedTable(table, 'Backend Engineer');
  });

  it("draws eight tile placeholders in the page's order while the stats load", async () => {
    serve([application({ id: 1 })]);
    const hold = holdGet('/stats');
    mswServer.use(hold.handler);
    renderApplications();

    const [first] = await screen.findAllByTestId('kpi-tile');
    const part = first.closest('[aria-busy="true"]') as HTMLElement;
    expect(
      within(part)
        .getAllByTestId('kpi-tile')
        .map((tile) => tile.textContent),
    ).toEqual(['Total', 'Active', 'Timeout', '', '', '', 'Applied', 'Rejected']);
    expect(within(part).getAllByText('Loading…')).toHaveLength(1);
    expect(within(part).queryByRole('button', { hidden: true })).not.toBeInTheDocument();
    // Nothing in the placeholder takes the focus.
    expect(first.closest('[inert]')).not.toBeNull();

    hold.release();
    expect(await screen.findByRole('button', { name: /^Total: / })).toBeInTheDocument();
    expect(part).not.toBeInTheDocument();
  });

  it("opens the company's history from the duplicates button", async () => {
    serve([
      application({ id: 1, company: 'Acme', title: 'Backend Engineer' }),
      // Never applied to: off this table, still one of Acme's vacancies.
      fakeVacancy({ id: 2, company: 'Acme', title: 'Data Engineer', status: 'DECLINED' }),
      application({ id: 3, company: 'Beta Corp', title: 'Frontend Lead' }),
    ]);
    renderApplications();
    await screen.findByText('Backend Engineer');
    expect(screen.queryByText('Data Engineer')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /other vacancies? at Beta Corp/i }),
    ).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '1 other vacancy at Acme' }));

    const modal = within(await screen.findByRole('dialog'));
    expect(modal.getByText('All vacancies at Acme')).toBeInTheDocument();
    expect(await modal.findByText('Data Engineer')).toBeInTheDocument();
    expect(modal.getByText('Backend Engineer')).toBeInTheDocument();
    expect(modal.getByText('Current')).toBeInTheDocument();
  });

  it('orders rows by the last status move, newest first — not by the applied date', async () => {
    serve([
      application({ id: 1, company: 'Older Co', statusChangedAt: daysAgo(40) }),
      // Applied long ago, but moved yesterday: the move is what counts.
      application({
        id: 2,
        company: 'Newest Co',
        appliedAt: daysAgo(90),
        statusChangedAt: daysAgo(1),
        status: 'INTERVIEW',
      }),
      application({ id: 3, company: 'Middle Co', statusChangedAt: daysAgo(20) }),
    ]);
    renderApplications();
    await screen.findByText('Newest Co');
    expect(companyOrder()).toEqual(['Newest Co', 'Middle Co', 'Older Co']);
  });

  it('moves a row to the top as soon as its status changes', async () => {
    serve([
      application({ id: 1, company: 'Older Co', statusChangedAt: daysAgo(40) }),
      application({ id: 2, company: 'Newer Co', statusChangedAt: daysAgo(1) }),
    ]);
    renderApplications();
    await screen.findByText('Older Co');
    expect(companyOrder()).toEqual(['Newer Co', 'Older Co']);

    const user = userEvent.setup();
    const olderRow = screen.getAllByRole('row').find((r) => r.textContent?.includes('Older Co'));
    await user.selectOptions(
      within(olderRow as HTMLElement).getByRole('combobox', { name: /^Status/ }),
      'ACTION_NEEDED',
    );

    await waitFor(() => expect(companyOrder()).toEqual(['Older Co', 'Newer Co']));
  });

  it('sorts by Date, Score and Status through the server, the order in the URL', async () => {
    const sorts: (string | null)[] = [];
    mswServer.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/applications')) sorts.push(url.searchParams.get('sort'));
    });
    serve([
      application({ id: 1, company: 'Offer Co', status: 'OFFER', matchScore: 60 }),
      application({ id: 2, company: 'Applied Co', matchScore: 95, statusChangedAt: daysAgo(3) }),
      application({
        id: 3,
        company: 'Unscored Co',
        status: 'INTERVIEW',
        matchScore: null,
        statusChangedAt: daysAgo(1),
      }),
    ]);
    const { router } = renderApplications();
    await screen.findByText('Offer Co');
    const user = userEvent.setup();
    const header = (name: string) => screen.getByRole('columnheader', { name });
    const click = (name: string) => user.click(within(header(name)).getByRole('button', { name }));
    expect(header('Date')).toHaveAttribute('aria-sort', 'descending');
    expect(companyOrder()).toEqual(['Unscored Co', 'Applied Co', 'Offer Co']);

    await click('Date');
    await waitFor(() => expect(companyOrder()).toEqual(['Offer Co', 'Applied Co', 'Unscored Co']));
    expect(header('Date')).toHaveAttribute('aria-sort', 'ascending');
    expect(router.state.location.search).toEqual({ sort: 'oldest' });

    await click('Score');
    await waitFor(() => expect(companyOrder()).toEqual(['Applied Co', 'Offer Co', 'Unscored Co']));
    expect(header('Date')).not.toHaveAttribute('aria-sort');

    // The lifecycle from its start.
    await click('Status');
    await waitFor(() => expect(companyOrder()).toEqual(['Applied Co', 'Unscored Co', 'Offer Co']));
    expect(header('Status')).toHaveAttribute('aria-sort', 'ascending');
    expect(router.state.location.search).toEqual({ sort: 'statusAsc' });

    expect([...new Set(sorts)]).toEqual(['newest', 'oldest', 'highestScore', 'statusAsc']);
  });

  it('keeps a moved row in its place under a sort by score', async () => {
    serve([
      application({ id: 1, company: 'High Co', matchScore: 90 }),
      application({ id: 2, company: 'Low Co', matchScore: 60 }),
    ]);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mswServer.use(
      http.patch('http://localhost:3000/api/v1/vacancies/:id/status', async () => {
        await held;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderApplications('/applications?sort=highestScore');
    await screen.findByText('Low Co');
    const select = () => screen.getByRole('combobox', { name: /^Status of .* at Low Co$/ });

    await userEvent.setup().selectOptions(select(), 'OFFER');

    await waitFor(() => expect(select()).toHaveValue('OFFER'));
    expect(companyOrder()).toEqual(['High Co', 'Low Co']);
    release();
  });

  it('keeps the old rows in their order until the default one arrives', async () => {
    serve([
      application({ id: 1, company: 'High Co', matchScore: 90, statusChangedAt: daysAgo(5) }),
      application({ id: 2, company: 'Low Co', matchScore: 60, statusChangedAt: daysAgo(1) }),
    ]);
    renderApplications('/applications?sort=highestScore');
    await screen.findByText('Low Co');
    const hold = holdGet('/applications');
    mswServer.use(hold.handler);

    await userEvent.setup().click(screen.getByRole('button', { name: 'Date' }));
    await waitFor(() =>
      expect(screen.getByRole('columnheader', { name: 'Date' })).toHaveAttribute(
        'aria-sort',
        'descending',
      ),
    );
    expect(companyOrder()).toEqual(['High Co', 'Low Co']);
    hold.release();
    await waitFor(() => expect(companyOrder()).toEqual(['Low Co', 'High Co']));
  });

  it('falls back to the last move first on a ?sort= it does not offer', async () => {
    serve([application({ id: 1, company: 'Acme' })]);
    // An order of /vacancies, with no column here.
    renderApplications('/applications?sort=recommended');
    await screen.findByText('Acme');
    expect(screen.getByRole('columnheader', { name: 'Date' })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
  });

  it('filters by status', async () => {
    serve([
      application({ id: 1, company: 'Acme', status: 'APPLIED' }),
      application({ id: 2, company: 'Beta Corp', status: 'REJECTED' }),
    ]);
    renderApplications();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await applyStatuses(user, ['Rejected']);

    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument());
    expect(screen.getByText('Beta Corp')).toBeInTheDocument();
  });

  it('lists the pipeline only with no filter: its endpoint is the context, so no status goes', async () => {
    const lists: URL[] = [];
    mswServer.events.on('request:start', ({ request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/applications')) lists.push(url);
    });
    serve([application({ id: 1, company: 'Acme' }), fakeVacancy({ id: 2, company: 'Triage Co' })]);
    renderApplications();

    await screen.findByText('Acme');
    expect(filterChipTexts()).toEqual([]);
    expect(screen.queryByText('Triage Co')).not.toBeInTheDocument();
    expect(lists.at(-1)?.searchParams.has('status')).toBe(false);
    mswServer.events.removeAllListeners();
  });

  /** `stats.pipeline` with these counts; the rest zero. */
  const pipeline = (counts: Partial<Stats['pipeline']['byStatus']>, active = 0, timedOut = 0) => {
    const byStatus = { ...fakeStats().pipeline.byStatus, ...counts };
    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
    return fakeStats({ pipeline: { byStatus, active, timedOut, total } });
  };

  it('reads the KPI strip from /stats, not from the loaded rows', async () => {
    // One row loaded; the server counts a pipeline of seven.
    serve([application({ id: 1 })], pipeline({ APPLIED: 3, REJECTED: 2, OFFER: 2 }, 1, 2));
    renderApplications();
    // Each tile is a button labelled "<label>: <value>".
    expect(await screen.findByRole('button', { name: 'Total: 7' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Active: 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Timeout: 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Offer: 2' })).toBeInTheDocument(); // non-zero, so shown
    // Zero, not shown.
    expect(screen.queryByRole('button', { name: /^Interview: / })).not.toBeInTheDocument();
    // Total + Active + Timeout (always) + Applied + Rejected (always) + Offer = 6 tiles.
    expect(screen.getAllByTestId('kpi-tile')).toHaveLength(6);
  });

  it('filters from a KPI tile through the server, and gives its chip', async () => {
    const requests: string[] = [];
    mswServer.events.on('request:start', ({ request }) => {
      if (request.url.includes('/applications')) requests.push(request.url);
    });
    serve(
      [
        application({ id: 1, company: 'Fresh Co', statusChangedAt: daysAgo(5) }),
        application({ id: 2, company: 'Stale Co', statusChangedAt: daysAgo(60) }),
      ],
      pipeline({ APPLIED: 2 }, 1, 1),
    );
    renderApplications();
    await screen.findByText('Fresh Co');
    // The ⏳ is the server's `timedOut`, not a date sum in the browser.
    const rowText = (company: string) =>
      screen.getAllByRole('row').find((r) => r.textContent?.includes(company))?.textContent;
    expect(rowText('Stale Co')).toContain('⏳');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Timeout: 1' }));

    await waitFor(() => expect(screen.queryByText('Fresh Co')).not.toBeInTheDocument());
    expect(screen.getByText('Stale Co')).toBeInTheDocument();
    expect(filterChipTexts()).toEqual(['Status: Timeout']);
    expect(requests.at(-1)).toMatch(/[?&]state=timedOut/);
    expect(requests.at(-1)).not.toMatch(/[?&]status=/);

    await user.click(screen.getByRole('button', { name: 'Active: 1' }));
    await waitFor(() => expect(requests.at(-1)).toMatch(/[?&]state=active/));
    mswServer.events.removeAllListeners();
  });

  it('shows an Awaiting tile that filters by AWAITING', async () => {
    serve(
      [
        application({ id: 1, company: 'Waiting Co', status: 'AWAITING' }),
        application({ id: 2, company: 'Fresh Co' }),
      ],
      pipeline({ AWAITING: 1, APPLIED: 1 }, 2),
    );
    renderApplications();
    await screen.findByText('Waiting Co');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Awaiting: 1' }));

    await waitFor(() => expect(screen.queryByText('Fresh Co')).not.toBeInTheDocument());
    expect(screen.getByText('Waiting Co')).toBeInTheDocument();
    expect(filterChipTexts()).toEqual(['Status: Awaiting']);
  });

  describe('the filters', () => {
    const open = async (path?: string) => {
      const asked: URLSearchParams[] = [];
      mswServer.events.on('request:start', ({ request }) => {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/applications')) asked.push(url.searchParams);
      });
      serve(
        [
          application({ id: 1, company: 'Fresh Co', matchScore: 90, statusChangedAt: daysAgo(1) }),
          application({ id: 2, company: 'Low Co', matchScore: 40, statusChangedAt: daysAgo(2) }),
          application({
            id: 3,
            company: 'Offer Co',
            status: 'OFFER',
            matchScore: 80,
            recommendation: 'APPLY_WITH_CAVEATS',
            statusChangedAt: daysAgo(3),
          }),
          application({ id: 4, company: 'Stale Co', matchScore: 95, statusChangedAt: daysAgo(60) }),
          application({
            id: 5,
            company: 'Rejected Co',
            status: 'REJECTED',
            matchScore: null,
            recommendation: null,
            statusChangedAt: daysAgo(70),
          }),
        ],
        pipeline({ APPLIED: 3, OFFER: 1, REJECTED: 1 }, 2, 1),
      );
      const { router } = renderApplications(path);
      await screen.findByRole('button', { name: 'Total: 5' });
      return {
        user: userEvent.setup(),
        search: () => router.state.location.search,
        lastAsked: () => Object.fromEntries(asked.at(-1) ?? []),
      };
    };
    const button = (name: string) => screen.getByRole('button', { name });
    const shows = (...companies: string[]) =>
      waitFor(() => expect(companyOrder()).toEqual(companies));
    /** The labels of the tiles that are pressed. */
    const pressed = () =>
      screen
        .getAllByTestId('kpi-tile')
        .filter((tile) => tile.getAttribute('aria-pressed') === 'true')
        .map((tile) => tile.getAttribute('aria-label'));

    it('a tile sets the status alone: the score filter and the order stay, and Total clears only it', async () => {
      const { user, search, lastAsked } = await open('/applications?minScore=60&sort=highestScore');
      await shows('Stale Co', 'Fresh Co', 'Offer Co');
      expect(pressed()).toEqual(['Total: 5']);

      await user.click(button('Applied: 3'));
      await shows('Stale Co', 'Fresh Co');
      expect(filterChipTexts()).toEqual(['Status: Applied', 'Score: from 60']);
      expect(pressed()).toEqual(['Applied: 3']);
      expect(lastAsked()).toMatchObject({ status: 'APPLIED', minScore: '60' });

      await user.click(button('Active: 2'));
      await shows('Fresh Co');
      expect(search()).toEqual({ status: 'ACTIVE', minScore: 60, sort: 'highestScore' });

      await user.click(button('Total: 5'));
      await shows('Stale Co', 'Fresh Co', 'Offer Co');
      expect(filterChipTexts()).toEqual(['Score: from 60']);
      expect(search()).toEqual({ minScore: 60, sort: 'highestScore' });
      expect(pressed()).toEqual(['Total: 5']);
    });

    it('two statuses press no tile', async () => {
      const { user, search, lastAsked } = await open();
      await applyStatuses(user, ['Offer', 'Rejected']);

      await shows('Offer Co', 'Rejected Co');
      expect(search()).toEqual({ status: ['OFFER', 'REJECTED'] });
      expect(lastAsked()).toMatchObject({ status: 'OFFER,REJECTED' });
      expect(pressed()).toEqual([]);
    });

    it('Active clears the status checkboxes in the modal, and the reverse', async () => {
      const { user, search } = await open('/applications?status=["APPLIED","OFFER"]');
      const modal = await openFilters(user);
      const box = (name: string) => modal.getByRole('checkbox', { name });
      const status = within(modal.getByRole('group', { name: 'Status' }));
      const checked = () =>
        status
          .getAllByRole<HTMLInputElement>('checkbox')
          .filter((input) => input.checked)
          .map((input) => input.parentElement?.textContent);
      expect(checked()).toEqual(['Applied', 'Offer']);

      await user.click(box('Active'));
      expect(checked()).toEqual(['Active']);
      await user.click(box('Timeout'));
      expect(checked()).toEqual(['Timeout']);
      await user.click(box('Rejected'));
      expect(checked()).toEqual(['Rejected']);
      await user.click(box('Active'));
      await user.click(modal.getByRole('button', { name: 'Apply' }));

      await shows('Fresh Co', 'Low Co');
      expect(search()).toEqual({ status: 'ACTIVE' });
      expect(pressed()).toEqual(['Active: 2']);
    });

    it('an old ?status=ACTIVE link goes out as the state', async () => {
      const { lastAsked } = await open('/applications?status=ACTIVE');
      await shows('Fresh Co', 'Low Co');
      expect(lastAsked()).toMatchObject({ state: 'active' });
      expect(lastAsked()).not.toHaveProperty('status');
    });

    it('filters by the last change and by recommendation', async () => {
      const { user, search, lastAsked } = await open();
      const modal = await openFilters(user);
      const change = within(modal.getByRole('group', { name: 'Last change' }));
      await user.click(change.getByRole('radio', { name: '7 days' }));
      await user.click(modal.getByRole('checkbox', { name: 'Consider' }));
      await user.click(modal.getByRole('button', { name: 'Apply' }));

      // Applied 10 days ago, moved 3 days ago: the move counts.
      await shows('Offer Co');
      expect(filterChipTexts()).toEqual(['Recommendation: Consider', 'Last change: 7 days']);
      expect(search()).toEqual({ recommendation: 'APPLY_WITH_CAVEATS', added: '7d' });
      expect(lastAsked()).toHaveProperty('movedFrom');

      await user.click(button('Remove filter Last change'));
      await waitFor(() => expect(filterChipTexts()).toEqual(['Recommendation: Consider']));
      await user.click(button('Reset'));
      await shows('Fresh Co', 'Low Co', 'Offer Co', 'Stale Co', 'Rejected Co');
      expect(search()).toEqual({});
    });

    it('sorts from the modal, by the last change and never by recommendation', async () => {
      const { user, search, lastAsked } = await open();
      const modal = await openFilters(user);
      expect(modal.getAllByRole('option').map((option) => option.textContent)).toEqual([
        'Last change, newest first',
        'Last change, oldest first',
        'Score, highest first',
        'Score, lowest first',
        'Status, earliest first',
        'Status, latest first',
      ]);
      await user.selectOptions(
        modal.getByRole('combobox', { name: 'Sort by' }),
        'Last change, oldest first',
      );
      await user.click(modal.getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(search()).toEqual({ sort: 'oldest' }));
      expect(lastAsked()).toMatchObject({ sort: 'oldest' });
    });

    it('says outside the table that nothing matches the filter', async () => {
      const { user } = await open('/applications?maxScore=10');
      expect(await screen.findByText('No applications match this filter.')).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();

      await user.click(button('Remove filter Score'));
      await screen.findByText('Fresh Co');
    });

    it('does not call the pipeline empty while the list without the filter loads', async () => {
      serve([application({ id: 1, company: 'Acme', matchScore: 70 })]);
      renderApplications('/applications?maxScore=10');
      await screen.findByText('No applications match this filter.');
      const hold = holdGet('/applications');
      mswServer.use(hold.handler);

      await userEvent.setup().click(screen.getByRole('button', { name: 'Remove filter Score' }));
      await waitFor(() => expect(filterChipTexts()).toEqual([]));
      expect(screen.queryByText('No applications recorded yet.')).not.toBeInTheDocument();
      expect(screen.queryByText('Showing 0 of 0')).not.toBeInTheDocument();
      hold.release();
      expect(await screen.findByText('Acme')).toBeInTheDocument();
    });

    it('says outside the table that nothing is recorded, without a filter', async () => {
      serve([]);
      renderApplications();
      expect(await screen.findByText('No applications recorded yet.')).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });
  });

  it('loads the next page when the table scrolls to the last loaded row', async () => {
    serve(
      Array.from({ length: 130 }, (_, i) =>
        application({ id: i + 1, company: `Co ${i + 1}`, statusChangedAt: daysAgo(i / 100) }),
      ),
    );
    renderApplications();
    await screen.findByText('Showing 100 of 130');

    // jsdom lays nothing out: set the offset the virtualizer reads, then tell it.
    const scroller = screen.getByRole('region', { name: 'Applications' });
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 10_000_000,
    });
    fireEvent.scroll(scroller);

    expect(await screen.findByText('Showing 130 of 130')).toBeInTheDocument();
  });

  // The move goes through the one status route, which answers 204: the toast's title
  // and company come from the row, not from a response.
  it('optimistically changes a status through /vacancies/:id/status, and says so', async () => {
    const success = vi.spyOn(toast, 'success');
    serve([application({ id: 1, company: 'Acme', title: 'Data Engineer', status: 'APPLIED' })]);
    const writes: string[] = [];
    mswServer.events.on('request:start', ({ request }) => {
      if (request.method === 'PATCH') writes.push(new URL(request.url).pathname);
    });
    renderApplications();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.selectOptions(rowSelect(), 'INTERVIEW');

    await waitFor(() => expect(rowSelect()).toHaveValue('INTERVIEW'));
    await waitFor(() =>
      expect(success).toHaveBeenCalledWith('Moved to Interview', {
        description: 'Data Engineer — Acme',
      }),
    );
    expect(writes).toEqual(['/api/v1/vacancies/1/status']);
  });

  it('rolls the status back and shows a row error when the save fails', async () => {
    const success = vi.spyOn(toast, 'success');
    mswServer.use(
      statsHandler(),
      onePage(application({ id: 1, status: 'APPLIED' })),
      http.patch('http://localhost:3000/api/v1/vacancies/:id/status', () =>
        HttpResponse.json(null, { status: 500 }),
      ),
    );
    renderApplications();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.selectOptions(rowSelect(), 'INTERVIEW');

    await screen.findByText(/failed to save|HTTP 500/i);
    expect(rowSelect()).toHaveValue('APPLIED');
    expect(success).not.toHaveBeenCalledWith('Moved to Interview', expect.anything());
  });

  it('shows a friendly error when the list response has the wrong shape', async () => {
    mswServer.use(
      statsHandler(),
      http.get('http://localhost:3000/api/v1/applications', () =>
        HttpResponse.json({ items: 'not-an-array' }),
      ),
    );
    renderApplications();
    expect(await screen.findByText(/unexpected format/i)).toBeInTheDocument();
  });

  it('renders an applyUrl that fails the scheme gate as text, not a link', async () => {
    // `applyUrl` is scraped, so it is untrusted input that reaches an href. The table
    // runs every value through the scheme gate: a real link stays a link, everything
    // else becomes plain text.
    serve([
      application({ id: 1, title: 'Ordinary Role', applyUrl: 'https://acme.com/jobs/1' }),
      application({
        id: 2,
        title: 'Synthetic Role',
        applyUrl: 'tracker://acme/synthetic-role/2026-09-01',
      }),
      application({ id: 3, title: 'Hostile Role', applyUrl: 'javascript:alert(1)' }),
    ]);
    renderApplications();
    await screen.findByText('Ordinary Role');

    expect(screen.getByRole('link', { name: 'Ordinary Role' })).toHaveAttribute(
      'href',
      'https://acme.com/jobs/1',
    );
    // Not links — but the posting is still named on the row rather than hidden.
    expect(screen.queryByRole('link', { name: 'Synthetic Role' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Hostile Role' })).toBeNull();
    expect(screen.getByText('Synthetic Role')).toBeInTheDocument();
    expect(screen.getByText('Hostile Role')).toBeInTheDocument();
  });

  it('shows the last-move stamp on a row only once it has actually moved', async () => {
    serve([
      // Freshly recorded: applying is the last move, so a second date line would
      // just repeat the one above it.
      application({ id: 1, title: 'Untouched Role' }),
      application({ id: 2, title: 'Moved Role', statusChangedAt: daysAgo(2) }),
    ]);
    renderApplications();
    await screen.findByText('Untouched Role');

    const rowText = (title: string) =>
      screen.getAllByRole('row').find((r) => r.textContent?.includes(title))?.textContent ?? '';
    expect(rowText('Untouched Role')).not.toMatch(/upd:/);
    expect(rowText('Moved Role')).toMatch(/upd:/);
  });

  it('marks a row that has gone quiet for more than thirty days', async () => {
    serve([
      application({ id: 1, title: 'Stale Role', statusChangedAt: daysAgo(45) }),
      application({ id: 2, title: 'Live Role', statusChangedAt: daysAgo(1) }),
    ]);
    renderApplications();
    await screen.findByText('Stale Role');

    const rowText = (title: string) =>
      screen.getAllByRole('row').find((r) => r.textContent?.includes(title))?.textContent ?? '';
    expect(rowText('Stale Role')).toContain('⏳');
    expect(rowText('Live Role')).not.toContain('⏳');

    // The explanation is a hover bubble like everywhere else, not a native `title`.
    const staleRow = screen.getAllByRole('row').find((r) => r.textContent?.includes('Stale Role'));
    expect(
      within(staleRow as HTMLElement).getByText('45 days since last update'),
    ).toBeInTheDocument();
  });

  it('writes the new last-move stamp into the cache optimistically', async () => {
    // writeStatus() restamps statusChangedAt server-side, which restarts the timeout
    // clock. Without the mirror in useApplications, a changed row would keep its old
    // place and its ⏳ until the refetch landed. The PATCH is delayed so the refetch
    // cannot be the one that moved it — otherwise the assertion would pass with the
    // mirror deleted.
    mswServer.use(
      statsHandler(),
      onePage({
        ...application({ id: 1, status: 'APPLIED', statusChangedAt: daysAgo(45) }),
        timedOut: true,
      }),
      http.patch('http://localhost:3000/api/v1/vacancies/:id/status', async () => {
        await delay(500);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { client } = renderApplications();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.selectOptions(rowSelect(), 'INTERVIEW');
    // Let onMutate's `await cancelQueries` settle — and nothing else, since the
    // response is still half a second away.
    await act(async () => {});

    const row = cachedRows(client).find((i) => i.id === 1);
    expect(row?.status).toBe('INTERVIEW');
    expect(row?.statusChangedAt).not.toBe(row?.appliedAt);
    expect(row?.timedOut).toBe(false);
  });

  it('writes a new applied date when a row is moved back to APPLIED', async () => {
    // The server journals a new APPLIED row, and appliedAt is the latest one — so
    // the cache must not keep the old date (and an "upd:" line) until the refetch.
    mswServer.use(
      statsHandler(),
      onePage(application({ id: 1, status: 'REJECTED', statusChangedAt: daysAgo(3) })),
      http.patch('http://localhost:3000/api/v1/vacancies/:id/status', async () => {
        await delay(500);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const { client } = renderApplications();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.selectOptions(rowSelect(), 'APPLIED');
    await act(async () => {});

    const row = cachedRows(client).find((i) => i.id === 1);
    expect(row?.status).toBe('APPLIED');
    expect(row?.appliedAt).toBe(row?.statusChangedAt);
  });

  it('refetches the stats and marks the /vacancies lists stale after a status move', async () => {
    let statsRequests = 0;
    mswServer.use(
      ...buildHandlers([application({ id: 1, status: 'APPLIED' })]),
      http.get('http://localhost:3000/api/v1/stats', () => {
        statsRequests += 1;
        return HttpResponse.json(fakeStats());
      }),
    );
    const { client } = renderApplications();
    await screen.findByText('Acme');
    await waitFor(() => expect(statsRequests).toBe(1));
    // /vacancies tags the same rows with their pipeline status.
    client.setQueryData(['vacancies', ''], { items: [], total: 0 });

    const user = userEvent.setup();
    await user.selectOptions(rowSelect(), 'INTERVIEW');

    await waitFor(() => expect(statsRequests).toBe(2));
    expect(client.getQueryState(['vacancies', ''])?.isInvalidated).toBe(true);
  });

  describe('the Action column', () => {
    it('has only Copy and Edit', async () => {
      serve([application({ id: 1 })]);
      renderApplications();
      await screen.findByText('Acme');

      const row = within(screen.getByRole('table')).getAllByRole('row')[1];
      const action = within(row).getAllByRole('cell')[6];
      expect(
        within(action)
          .getAllByRole('button')
          .map((b) => b.textContent),
      ).toEqual(['Copy', 'Edit']);
    });

    it('re-opens the apply dialog pre-filled, with an empty comment that is added to the row', async () => {
      const success = vi.spyOn(toast, 'success');
      serve([
        application({
          id: 1,
          salaryInApplication: '100 PLN/h',
          comments: [
            { id: 7, createdAt: '2026-09-01T10:00:00Z', body: 'First note', source: 'USER' },
          ],
        }),
      ]);
      renderApplications();
      await screen.findByText('Acme');

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /edit backend engineer at acme/i }));
      const dialog = screen.getByRole('dialog', { name: /edit application/i });
      const salary = within(dialog).getByLabelText(/salary/i);
      expect(salary).toHaveValue('100 PLN/h');
      // Comments are append-only: the field is a new one, never the old one to edit.
      const comment = within(dialog).getByLabelText('Add a comment');
      expect(comment).toHaveValue('');
      const letter = within(dialog).getByLabelText('Sent a cover letter');
      expect(letter).not.toBeChecked();

      await user.clear(salary);
      await user.type(salary, '120 PLN/h');
      await user.click(letter);
      await user.type(comment, 'Went well.');
      await user.click(within(dialog).getByRole('button', { name: 'OK' }));

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      const table = screen.getByRole('table');
      expect(await within(table).findByText('120 PLN/h')).toBeInTheDocument();
      expect(within(table).getByText('— / ✓')).toBeInTheDocument();
      expect(
        [...table.querySelectorAll('[data-source="USER"]')].map((el) => el.lastChild?.textContent),
      ).toEqual(['First note', 'Went well.']);
      await waitFor(() =>
        expect(success).toHaveBeenCalledWith('Application updated', {
          description: 'Backend Engineer — Acme',
        }),
      );
    });

    it('rolls a failed edit back, comment included, and shows the row error', async () => {
      serve([application({ id: 1 })]);
      // A later use() is prepended, so this refusal shadows the fake's own handler.
      mswServer.use(
        http.patch('http://localhost:3000/api/v1/vacancies/:id', () =>
          HttpResponse.json({ message: 'Application 1 not found' }, { status: 404 }),
        ),
      );
      renderApplications();
      await screen.findByText('Acme');

      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: /edit backend engineer at acme/i }));
      const dialog = screen.getByRole('dialog', { name: /edit application/i });
      await user.type(within(dialog).getByLabelText('Add a comment'), 'Lost note{Enter}');

      expect(await screen.findByText('Application 1 not found')).toBeInTheDocument();
      expect(screen.queryByText('Lost note', { exact: false })).not.toBeInTheDocument();
    });
  });
});
