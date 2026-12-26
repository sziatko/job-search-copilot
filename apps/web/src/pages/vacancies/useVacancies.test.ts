import { type InfiniteData, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, HttpResponse, http } from 'msw';
import { createElement } from 'react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VacancyListItem } from '@/lib/vacancies/types';
import { routeTree } from '@/router';
import { applyStatuses, FILTERS_BUTTON, filterChipTexts, openFilters } from '@/test/filters';
import {
  buildHandlers,
  type FakeVacancy,
  fakeVacancy,
  holdGet,
  vacanciesResolver,
} from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';
import { companyOrder } from '@/test/rows';
import { expectLoadedTable, expectSkeletonTable } from '@/test/skeleton';

const vacancy = fakeVacancy;

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY).toISOString();

/**
 * Page-level, not `renderHook`: the filters live in the route's search
 * params, so `useVacancies` reads them through `getRouteApi` and throws without a
 * router above it. Same shape as `renderApplications` in /applications' test.
 */
function renderVacancies(path = '/vacancies') {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    client,
    router,
    ...render(
      createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })),
    ),
  };
}

/** One row's own controls, scoped by company: the toolbar has buttons too, and
 * every row carries the same four buttons. */
function rowOf(company: string) {
  const row = screen.getByText(company).closest('tr');
  if (!row) throw new Error(`No row for ${company}`);
  return within(row);
}

/** The status buttons a row offers, by their bubbles, in the order the row renders
 * them. Copy and Details are not status changes, so they are not in the list. */
const STATUS_VERBS = [
  'Apply',
  'Decline',
  'Save for later',
  'Mark unavailable',
  'Mark not reviewed',
];
function offered(company: string) {
  return STATUS_VERBS.filter((name) => rowOf(company).queryByRole('button', { name }));
}

/** Save for later through its dialog: the row button opens it, OK (or Enter in the
 * comment) sends it. */
async function saveForLater(user: ReturnType<typeof userEvent.setup>, company: string) {
  await user.click(rowOf(company).getByRole('button', { name: 'Save for later' }));
  await user.click(
    within(screen.getByRole('dialog')).getByRole('button', { name: 'Save for later' }),
  );
}

/** The bodies of the PATCH /status requests sent, in order. */
function recordStatusBodies(): unknown[] {
  const bodies: unknown[] = [];
  mswServer.events.on('request:start', async ({ request }) => {
    if (request.method === 'PATCH' && request.url.endsWith('/status')) {
      bodies.push(await request.clone().json());
    }
  });
  return bodies;
}

/** What `ALL` sends on /vacancies — the page's context. */
const CONTEXT_STATUSES = 'NOT_REVIEWED,SAVED_FOR_LATER,DECLINED,UNAVAILABLE';

/** A promise a test releases by hand — one held request, no timer to race. */
function gate() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release: () => release() };
}

/** The cache key of the page's list, filtered by these statuses only. */
const listKey = (...status: string[]) => [
  'vacancies',
  { status, recommendation: [], tag: [] },
  'recommended',
];

/** Row #1's cached status, out of an infinite query's `pages[]`. */
function cachedStatus(client: QueryClient, key: readonly unknown[]) {
  return client
    .getQueryData<InfiniteData<{ items: VacancyListItem[] }>>(key)
    ?.pages.flatMap((page) => page.items)
    .find((item) => item.id === 1)?.status;
}

// The toast spies below are file-scoped: a spy that outlives the test it belongs
// to makes the next one's assertion meaningless.
afterEach(() => {
  vi.restoreAllMocks();
  mswServer.events.removeAllListeners();
});

describe('VacanciesPage / useVacancies', () => {
  it("shows a row's tags, and no list on a row without any", async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({
          id: 1,
          company: 'Acme',
          tags: [
            { id: 1, name: 'LinkedIn', tone: 'GREY' },
            { id: 2, name: 'Remote', tone: 'GREEN' },
          ],
        }),
        vacancy({ id: 2, company: 'Beta Corp' }),
      ]),
    );
    renderVacancies();
    await screen.findByText('Acme');

    const tags = within(rowOf('Acme').getByRole('list', { name: 'Tags' }));
    expect(tags.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'LinkedIn',
      'Remote',
    ]);
    expect(rowOf('Beta Corp').queryByRole('list', { name: 'Tags' })).not.toBeInTheDocument();
  });

  describe('adding and removing a tag', () => {
    const REMOTE = { id: 1, name: 'Remote', tone: 'GREEN' } as const;
    const LINKEDIN = { id: 2, name: 'LinkedIn', tone: 'GREY' } as const;
    const TAGS_URL = 'http://localhost:3000/api/v1/vacancies/tags';

    /** The bodies of the POST /vacancies/tags requests sent, in order. */
    function recordTagWrites() {
      const bodies: unknown[] = [];
      mswServer.events.on('request:start', async ({ request }) => {
        if (request.method === 'POST' && request.url === TAGS_URL) {
          bodies.push(await request.clone().json());
        }
      });
      return bodies;
    }

    const chips = (company: string) =>
      within(rowOf(company).getByRole('list', { name: 'Tags' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);

    async function openAddTag(user: ReturnType<typeof userEvent.setup>, company: string) {
      await user.click(rowOf(company).getByRole('button', { name: 'Add tag' }));
      return within(await screen.findByRole('dialog', { name: 'Add a tag' }));
    }

    it('adds a picked tag to its row at once, and returns focus to the button', async () => {
      const writes = recordTagWrites();
      mswServer.use(...buildHandlers([vacancy({ id: 7, company: 'Acme' })], [REMOTE]));
      // This answer writes nothing to the fake, so a chip on screen can only be the optimistic one.
      mswServer.use(
        http.post(TAGS_URL, async () => {
          await delay(300);
          return new HttpResponse(null, { status: 204 });
        }),
      );
      renderVacancies();
      await screen.findByText('Acme');
      const user = userEvent.setup();

      const modal = await openAddTag(user, 'Acme');
      await user.click(await modal.findByRole('button', { name: 'Remote' }));

      await waitFor(() => expect(chips('Acme')).toEqual(['Remote']));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      await waitFor(() => expect(writes).toEqual([{ items: [{ vacancyId: 7, add: ['Remote'] }] }]));
      expect(rowOf('Acme').getByRole('button', { name: 'Add tag' })).toHaveFocus();
    });

    it("holds the row's controls during the write, Add tag included", async () => {
      mswServer.use(
        ...buildHandlers([vacancy({ id: 1, company: 'Acme', tags: [LINKEDIN] })], [REMOTE]),
      );
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      mswServer.use(
        http.post(TAGS_URL, async () => {
          await held;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      renderVacancies();
      await screen.findByText('Acme');
      const user = userEvent.setup();

      const modal = await openAddTag(user, 'Acme');
      await user.click(await modal.findByRole('button', { name: 'Remote' }));

      await waitFor(() => {
        expect(rowOf('Acme').getByRole('button', { name: 'Apply' })).toBeDisabled();
        expect(rowOf('Acme').getByRole('button', { name: 'Remove tag Remote' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
        expect(rowOf('Acme').getByRole('button', { name: 'Add tag' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });
      await user.click(rowOf('Acme').getByRole('button', { name: 'Add tag' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      release();
      await waitFor(() =>
        expect(rowOf('Acme').getByRole('button', { name: 'Apply' })).toBeEnabled(),
      );
    });

    it('moves focus from a removed tag to the next ×, then the previous, then Add tag', async () => {
      const THIRD = { id: 3, name: 'Zurich', tone: 'BLUE' } as const;
      mswServer.use(
        ...buildHandlers([vacancy({ id: 7, company: 'Acme', tags: [LINKEDIN, REMOTE, THIRD] })]),
      );
      renderVacancies();
      await screen.findByText('Acme');
      const user = userEvent.setup();
      const button = (name: string | RegExp) => rowOf('Acme').getByRole('button', { name });
      const settled = (name: string) =>
        waitFor(() => expect(button(name)).toHaveAttribute('aria-disabled', 'false'));

      await user.click(button('Remove tag LinkedIn'));
      expect(button('Remove tag Remote')).toHaveFocus();
      await settled('Remove tag Remote');

      await user.click(button('Remove tag Zurich'));
      expect(button('Remove tag Remote')).toHaveFocus();
      await settled('Remove tag Remote');

      await user.click(button('Remove tag Remote'));
      expect(button('Add tag')).toHaveFocus();
    });

    it('sends no second write for a × clicked while one runs', async () => {
      const writes = recordTagWrites();
      mswServer.use(
        ...buildHandlers([vacancy({ id: 7, company: 'Acme', tags: [LINKEDIN, REMOTE] })]),
      );
      let release = () => {};
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      mswServer.use(
        http.post(TAGS_URL, async () => {
          await held;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      renderVacancies();
      await screen.findByText('Acme');
      const user = userEvent.setup();

      await user.click(rowOf('Acme').getByRole('button', { name: 'Remove tag LinkedIn' }));
      const next = rowOf('Acme').getByRole('button', { name: 'Remove tag Remote' });
      await waitFor(() => expect(next).toHaveAttribute('aria-disabled', 'true'));
      expect(next).toHaveFocus();
      await user.click(next);

      await waitFor(() => expect(writes).toHaveLength(1));
      expect(writes).toEqual([{ items: [{ vacancyId: 7, remove: ['LinkedIn'] }] }]);
      expect(chips('Acme')).toEqual(['Remote']);
      release();
      await waitFor(() => expect(next).toHaveAttribute('aria-disabled', 'false'));
    });

    it('leaves focus on a live control when the write fails', async () => {
      mswServer.use(...buildHandlers([vacancy({ id: 7, company: 'Acme', tags: [REMOTE] })]));
      mswServer.use(
        http.post(TAGS_URL, () =>
          HttpResponse.json({ message: 'That vacancy is gone' }, { status: 404 }),
        ),
      );
      renderVacancies();
      await screen.findByText('Acme');
      const user = userEvent.setup();

      await user.click(rowOf('Acme').getByRole('button', { name: 'Remove tag Remote' }));

      await rowOf('Acme').findByText(/That vacancy is gone/);
      await waitFor(() => expect(chips('Acme')).toEqual(['Remote']));
      const addTag = rowOf('Acme').getByRole('button', { name: 'Add tag' });
      expect(addTag).toHaveFocus();
      await waitFor(() => expect(addTag).toHaveAttribute('aria-disabled', 'false'));
    });

    it('creates a new toned tag, then links it, and the row shows it', async () => {
      const writes = recordTagWrites();
      mswServer.use(...buildHandlers([vacancy({ id: 7, company: 'Acme' })]));
      renderVacancies();
      await screen.findByText('Acme');
      const user = userEvent.setup();

      const modal = await openAddTag(user, 'Acme');
      await modal.findByText(/no tags to add yet/i);
      await user.type(modal.getByRole('textbox', { name: 'Tag name' }), 'Contract');
      await user.click(modal.getByRole('radio', { name: 'Blue' }));
      await user.click(modal.getByRole('button', { name: 'Create “Contract”' }));

      await waitFor(() => expect(chips('Acme')).toEqual(['Contract']));
      expect(writes).toEqual([{ items: [{ vacancyId: 7, add: ['Contract'] }] }]);
    });

    it('removes a tag through its ×', async () => {
      const writes = recordTagWrites();
      mswServer.use(
        ...buildHandlers([vacancy({ id: 7, company: 'Acme', tags: [LINKEDIN, REMOTE] })]),
      );
      renderVacancies();
      await screen.findByText('Acme');

      await userEvent.click(rowOf('Acme').getByRole('button', { name: 'Remove tag LinkedIn' }));

      await waitFor(() => expect(chips('Acme')).toEqual(['Remote']));
      expect(writes).toEqual([{ items: [{ vacancyId: 7, remove: ['LinkedIn'] }] }]);
    });

    it("rolls the row back and quotes the server when it refuses, and offers only what's free", async () => {
      mswServer.use(
        ...buildHandlers([vacancy({ id: 1, company: 'Acme', tags: [LINKEDIN] })], [REMOTE]),
      );
      mswServer.use(
        http.post(TAGS_URL, () =>
          HttpResponse.json({ message: 'A vacancy holds at most 20 tags' }, { status: 422 }),
        ),
      );
      renderVacancies();
      await screen.findByText('Acme');
      const user = userEvent.setup();

      const modal = await openAddTag(user, 'Acme');
      expect(modal.queryByRole('button', { name: 'LinkedIn' })).not.toBeInTheDocument();
      await user.click(await modal.findByRole('button', { name: 'Remote' }));

      expect(await rowOf('Acme').findByText('A vacancy holds at most 20 tags')).toBeInTheDocument();
      expect(chips('Acme')).toEqual(['LinkedIn']);
    });

    it('Cancel writes nothing and returns focus to the button', async () => {
      const writes = recordTagWrites();
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })], [REMOTE]));
      renderVacancies();
      await screen.findByText('Acme');
      const user = userEvent.setup();

      const modal = await openAddTag(user, 'Acme');
      await user.click(modal.getByRole('button', { name: 'Cancel' }));

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(rowOf('Acme').getByRole('button', { name: 'Add tag' })).toHaveFocus();
      expect(writes).toEqual([]);
    });

    it('the search modal shows chips with no ×', async () => {
      mswServer.use(
        ...buildHandlers([
          vacancy({ id: 1, company: 'Acme', tags: [REMOTE] }),
          vacancy({ id: 2, company: 'acme', title: 'Other', tags: [LINKEDIN] }),
        ]),
      );
      renderVacancies();
      const user = userEvent.setup();
      await user.click(
        within(await screen.findByRole('banner')).getByRole('button', { name: 'Search' }),
      );
      const dialog = within(await screen.findByRole('dialog', { name: 'Search vacancies' }));

      await user.type(dialog.getByRole('searchbox'), 'acme');

      await dialog.findAllByRole('list', { name: 'Tags' });
      expect(dialog.queryByRole('button', { name: /^Remove tag/ })).not.toBeInTheDocument();
      expect(dialog.queryByRole('button', { name: 'Add tag' })).not.toBeInTheDocument();
    });
  });

  it('defaults to the NOT_REVIEWED filter and hides everything else', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Acme' }),
        vacancy({ id: 2, company: 'Declined Co', status: 'DECLINED' }),
        vacancy({ id: 3, company: 'Applied Co', status: 'APPLIED' }),
      ]),
    );
    renderVacancies();

    await screen.findByText('Acme');
    expect(screen.queryByText('Declined Co')).not.toBeInTheDocument();
    expect(screen.queryByText('Applied Co')).not.toBeInTheDocument();
  });

  it("offers only the page's own statuses, and none checked lists only those", async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Fresh Co' }),
        vacancy({ id: 2, company: 'Saved Co', status: 'SAVED_FOR_LATER' }),
        vacancy({ id: 3, company: 'Declined Co', status: 'DECLINED' }),
        vacancy({ id: 4, company: 'Closed Co', status: 'UNAVAILABLE' }),
        // /inbox's and /applications' rows, never this page's.
        vacancy({ id: 5, company: 'Queued Co', status: 'NEW', recommendation: null }),
        vacancy({ id: 6, company: 'Screened Co', status: 'FILTERED_OUT', recommendation: null }),
        vacancy({ id: 7, company: 'Applied Co', status: 'APPLIED' }),
        vacancy({ id: 8, company: 'Interview Co', status: 'INTERVIEW' }),
      ]),
    );
    renderVacancies();
    await screen.findByText('Fresh Co');

    const user = userEvent.setup();
    const modal = await openFilters(user);
    const status = within(modal.getByRole('group', { name: 'Status' }));
    // No Applied: the pipeline is /applications'.
    expect(status.getAllByRole('checkbox').map((box) => box.parentElement?.textContent)).toEqual([
      'Not reviewed',
      'Saved for later',
      'Declined',
      'Unavailable',
    ]);
    await user.click(modal.getByRole('button', { name: 'Cancel' }));

    const companies = () => companyOrder().sort();
    await applyStatuses(user, []);
    await screen.findByText('Closed Co');
    expect(companies()).toEqual(['Closed Co', 'Declined Co', 'Fresh Co', 'Saved Co']);

    await applyStatuses(user, ['Saved for later']);
    await waitFor(() => expect(companies()).toEqual(['Saved Co']));
    await applyStatuses(user, ['Declined']);
    await waitFor(() => expect(companies()).toEqual(['Declined Co']));
  });

  it('sorts by recommendation (APPLY first) then by match score descending', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Skip Co', recommendation: 'SKIP', matchScore: 90 }),
        vacancy({ id: 2, company: 'Low Co', recommendation: 'APPLY', matchScore: 60 }),
        vacancy({ id: 3, company: 'High Co', recommendation: 'APPLY', matchScore: 95 }),
        vacancy({ id: 4, company: 'Caveats Co', recommendation: 'APPLY_WITH_CAVEATS' }),
      ]),
    );
    renderVacancies();
    await screen.findByText('Skip Co');

    const user = userEvent.setup();
    await applyStatuses(user, []);

    await waitFor(() =>
      expect(companyOrder()).toEqual(['High Co', 'Low Co', 'Caveats Co', 'Skip Co']),
    );
  });

  describe('sorting by the headers', () => {
    const sortable = () => [
      vacancy({ id: 1, company: 'Low Co', matchScore: 60, createdAt: daysAgo(1) }),
      vacancy({ id: 2, company: 'High Co', matchScore: 95, createdAt: daysAgo(3) }),
      vacancy({
        id: 3,
        company: 'Caveats Co',
        matchScore: 70,
        recommendation: 'APPLY_WITH_CAVEATS',
        createdAt: daysAgo(2),
      }),
      vacancy({
        id: 4,
        company: 'Blank Co',
        matchScore: null,
        recommendation: null,
        createdAt: daysAgo(4),
      }),
    ];
    const sorted = () =>
      screen
        .getAllByRole('columnheader')
        .filter((th) => th.hasAttribute('aria-sort'))
        .map((th) => [th.textContent, th.getAttribute('aria-sort')]);

    it('asks the server, keeps the order in the URL, and drops the default from it', async () => {
      const sorts: (string | null)[] = [];
      mswServer.events.on('request:start', ({ request }) => {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/vacancies')) sorts.push(url.searchParams.get('sort'));
      });
      mswServer.use(...buildHandlers(sortable()));
      const { router } = renderVacancies();
      await screen.findByText('Low Co');
      expect(sorted()).toEqual([['Rec.', 'descending']]);
      expect(companyOrder()).toEqual(['High Co', 'Low Co', 'Caveats Co', 'Blank Co']);

      const user = userEvent.setup();
      const click = (name: string) => user.click(screen.getByRole('button', { name }));
      const search = () => router.state.location.search;

      await click('Score');
      await waitFor(() =>
        expect(companyOrder()).toEqual(['High Co', 'Caveats Co', 'Low Co', 'Blank Co']),
      );
      expect(sorted()).toEqual([['Score', 'descending']]);
      expect(search()).toEqual({ sort: 'highestScore' });

      await click('Score');
      await waitFor(() =>
        expect(companyOrder()).toEqual(['Low Co', 'Caveats Co', 'High Co', 'Blank Co']),
      );
      expect(sorted()).toEqual([['Score', 'ascending']]);
      expect(search()).toEqual({ sort: 'lowestScore' });

      await click('Score');
      await waitFor(() => expect(search()).toEqual({}));
      expect(sorted()).toEqual([['Rec.', 'descending']]);

      await click('Added');
      await waitFor(() =>
        expect(companyOrder()).toEqual(['Low Co', 'Caveats Co', 'High Co', 'Blank Co']),
      );
      // Distinct: the third click may be answered from the cache, with a refetch behind it.
      expect([...new Set(sorts)]).toEqual(['recommended', 'highestScore', 'lowestScore', 'newest']);
    });

    it('takes the order from the URL, and a filter change keeps it', async () => {
      mswServer.use(...buildHandlers(sortable()));
      const { router } = renderVacancies('/vacancies?sort=oldest');
      await screen.findByText('Low Co');
      expect(companyOrder()).toEqual(['Blank Co', 'High Co', 'Caveats Co', 'Low Co']);
      expect(sorted()).toEqual([['Added', 'ascending']]);

      await applyStatuses(userEvent.setup(), []);
      await waitFor(() =>
        expect(router.state.location.search).toEqual({ status: 'ALL', sort: 'oldest' }),
      );
    });

    it('falls back to the default on a junk ?sort=', async () => {
      mswServer.use(...buildHandlers(sortable()));
      renderVacancies('/vacancies?sort=BOGUS');
      await screen.findByText('Low Co');
      expect(sorted()).toEqual([['Rec.', 'descending']]);
    });

    it('keeps a row in its place while its status is written under a sort by score', async () => {
      const patch = gate();
      mswServer.use(...buildHandlers(sortable()));
      mswServer.use(
        http.patch('http://localhost:3000/api/v1/vacancies/:id/status', async () => {
          await patch.held;
          return new HttpResponse(null, { status: 204 });
        }),
      );
      renderVacancies('/vacancies?status=ALL&sort=highestScore');
      await screen.findByText('Low Co');

      await userEvent
        .setup()
        .click(rowOf('Low Co').getByRole('button', { name: 'Mark unavailable' }));

      expect(await rowOf('Low Co').findByText('Unavailable')).toBeInTheDocument();
      expect(companyOrder()).toEqual(['High Co', 'Caveats Co', 'Low Co', 'Blank Co']);
      patch.release();
    });
  });

  it("sends the status filter to the server, none checked as the page's statuses", async () => {
    const lists: URLSearchParams[] = [];
    const onRequest = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      if (request.method === 'GET' && url.pathname.endsWith('/vacancies')) {
        lists.push(url.searchParams);
      }
    };
    mswServer.events.on('request:start', onRequest);
    try {
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
      renderVacancies();
      await screen.findByText('Acme');
      expect(lists.at(-1)?.get('status')).toBe('NOT_REVIEWED');
      expect(lists.at(-1)?.get('sort')).toBe('recommended');

      const user = userEvent.setup();
      await applyStatuses(user, ['Declined']);
      await waitFor(() => expect(lists.at(-1)?.get('status')).toBe('DECLINED'));
      await applyStatuses(user, []);
      await waitFor(() => expect(lists.at(-1)?.get('status')).toBe(CONTEXT_STATUSES));
    } finally {
      mswServer.events.removeListener('request:start', onRequest);
    }
  });

  it('takes the status filter from the URL', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Acme' }),
        vacancy({ id: 2, company: 'Declined Co', status: 'DECLINED' }),
      ]),
    );
    renderVacancies('/vacancies?status=DECLINED');

    await screen.findByText('Declined Co');
    expect(screen.queryByText('Acme')).not.toBeInTheDocument();
    expect(filterChipTexts()).toEqual(['Status: Declined']);
  });

  it('falls back to Not reviewed on a bookmarked ?status=APPLIED', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Acme' }),
        vacancy({ id: 2, company: 'Applied Co', status: 'APPLIED' }),
      ]),
    );
    renderVacancies('/vacancies?status=APPLIED');

    // The filter's old pipeline entry: the default, not an error page.
    await screen.findByText('Acme');
    expect(screen.queryByText('Applied Co')).not.toBeInTheDocument();
    expect(filterChipTexts()).toEqual(['Status: Not reviewed']);
  });

  describe('the filters', () => {
    const filterable = () => [
      vacancy({ id: 1, company: 'Low Co', matchScore: 60, createdAt: daysAgo(0) }),
      vacancy({ id: 2, company: 'High Co', matchScore: 95, createdAt: daysAgo(20) }),
      vacancy({
        id: 3,
        company: 'Caveats Co',
        matchScore: 70,
        recommendation: 'APPLY_WITH_CAVEATS',
        createdAt: daysAgo(3),
      }),
      vacancy({ id: 4, company: 'Skip Co', matchScore: 20, recommendation: 'SKIP' }),
      vacancy({ id: 5, company: 'Blank Co', matchScore: null, recommendation: null }),
      vacancy({ id: 6, company: 'Declined Co', status: 'DECLINED' }),
    ];
    const open = async (path?: string) => {
      mswServer.use(...buildHandlers(filterable()));
      const { router } = renderVacancies(path);
      await screen.findByRole('button', { name: FILTERS_BUTTON });
      return {
        user: userEvent.setup(),
        search: () => router.state.location.search,
        history: router.history,
      };
    };
    const button = (name: string | RegExp) => screen.getByRole('button', { name });
    const shows = (...companies: string[]) =>
      waitFor(() => expect(companyOrder()).toEqual(companies));

    it('shows the default as a chip; its × gives every status, and Reset brings it back', async () => {
      const { user, search } = await open('/vacancies?sort=oldest');
      await screen.findByText('Low Co');
      expect(filterChipTexts()).toEqual(['Status: Not reviewed']);
      expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();

      await user.click(button('Remove filter Status'));
      await screen.findByText('Declined Co');
      expect(filterChipTexts()).toEqual([]);
      expect(search()).toEqual({ status: 'ALL', sort: 'oldest' });

      await user.click(button('Reset'));
      await waitFor(() => expect(screen.queryByText('Declined Co')).not.toBeInTheDocument());
      expect(filterChipTexts()).toEqual(['Status: Not reviewed']);
      // The order is not a filter.
      expect(search()).toEqual({ sort: 'oldest' });
      expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
      expect(button(FILTERS_BUTTON)).toHaveFocus();
    });

    it('applies all four at once, on Apply only: the rows, the chips, the URL', async () => {
      const { user, search } = await open();
      await screen.findByText('Low Co');
      const modal = await openFilters(user);
      await user.click(modal.getByRole('checkbox', { name: 'Declined' }));
      // Clicked out of order: the URL and the chip keep the options' order.
      await user.click(modal.getByRole('checkbox', { name: 'Consider' }));
      await user.click(modal.getByRole('checkbox', { name: 'Apply' }));
      const score = within(modal.getByRole('group', { name: 'Score' }));
      await user.type(score.getByLabelText('From'), '65');
      await user.type(score.getByLabelText('To'), '99');
      await user.click(modal.getByRole('radio', { name: '7 days' }));
      expect(search()).toEqual({});

      await user.click(modal.getByRole('button', { name: 'Apply' }));
      await shows('Caveats Co');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(filterChipTexts()).toEqual([
        'Status: Not reviewed, Declined',
        'Recommendation: Apply, Consider',
        'Score: 65 – 99',
        'Added: 7 days',
      ]);
      expect(search()).toEqual({
        status: ['NOT_REVIEWED', 'DECLINED'],
        recommendation: ['APPLY', 'APPLY_WITH_CAVEATS'],
        minScore: 65,
        maxScore: 99,
        added: '7d',
      });
    });

    it('takes a custom range from the URL into the modal, and Any time drops it', async () => {
      const { user, search } = await open('/vacancies?from=2026-08-31&to=2026-09-02');
      await shows('Skip Co', 'Blank Co');
      expect(filterChipTexts()).toEqual([
        'Status: Not reviewed',
        'Added: 31 Aug 2026 – 02 Sept 2026',
      ]);

      await user.click(button('Added: 31 Aug 2026 – 02 Sept 2026'));
      const modal = within(await screen.findByRole('dialog', { name: 'Filters' }));
      const added = within(modal.getByRole('group', { name: 'Added' }));
      expect(added.getByLabelText('From')).toHaveValue('2026-08-31');
      expect(added.getByLabelText('To')).toHaveValue('2026-09-02');
      await user.click(added.getByRole('radio', { name: 'Any time' }));
      await user.click(modal.getByRole('button', { name: 'Apply' }));

      await screen.findByText('Low Co');
      expect(search()).toEqual({});
      expect(button(FILTERS_BUTTON)).toHaveFocus();
    });

    it('refuses a reversed range, of scores or of days, and says which', async () => {
      const { user, search } = await open();
      const modal = await openFilters(user);
      const score = within(modal.getByRole('group', { name: 'Score' }));
      await user.type(score.getByLabelText('From'), '70');
      await user.type(score.getByLabelText('To'), '9');
      expect(modal.queryByRole('alert')).not.toBeInTheDocument();
      await user.click(modal.getByRole('button', { name: 'Apply' }));
      expect(modal.getByRole('alert')).toHaveTextContent('The lowest score is above the highest.');

      await user.type(score.getByLabelText('To'), '9');
      await user.click(modal.getByRole('radio', { name: 'Custom range' }));
      const added = within(modal.getByRole('group', { name: 'Added' }));
      fireEvent.change(added.getByLabelText('From'), { target: { value: '2026-09-02' } });
      fireEvent.change(added.getByLabelText('To'), { target: { value: '2026-09-01' } });
      await user.click(modal.getByRole('button', { name: 'Apply' }));
      expect(modal.getByRole('alert')).toHaveTextContent('The first day is after the last one.');
      expect(search()).toEqual({});

      fireEvent.change(added.getByLabelText('To'), { target: { value: '2026-09-02' } });
      await user.click(modal.getByRole('button', { name: 'Apply' }));
      await waitFor(() =>
        expect(search()).toEqual({
          minScore: 70,
          maxScore: 99,
          from: '2026-09-02',
          to: '2026-09-02',
        }),
      );
    });

    it('ignores junk and a reversed range in the URL', async () => {
      await open('/vacancies?minScore=90&maxScore=10&added=BOGUS&recommendation=MAYBE&from=soon');
      await screen.findByText('Low Co');
      expect(filterChipTexts()).toEqual(['Status: Not reviewed']);
      expect(screen.queryByText(/something went wrong/i)).not.toBeInTheDocument();
    });

    // What only a narrow screen shows (CSS, so jsdom shows it too).
    it('counts the chips on the button, the default one included', async () => {
      const { user } = await open('/vacancies?minScore=50');
      await screen.findByText('Low Co');
      expect(button(FILTERS_BUTTON)).toHaveTextContent('Filters (2)');
      await user.click(button('Remove filter Score'));
      await waitFor(() => expect(button(FILTERS_BUTTON)).toHaveTextContent('Filters (1)'));
      await user.click(button('Remove filter Status'));
      await waitFor(() => expect(button(FILTERS_BUTTON)).toHaveTextContent(/^Filters$/));
    });

    it('sorts from the modal, with the filters in one step of Back', async () => {
      const { user, search, history } = await open('/vacancies?sort=oldest');
      await screen.findByText('Low Co');
      let modal = await openFilters(user);
      const sort = () => modal.getByRole('combobox', { name: 'Sort by' });
      expect(sort()).toHaveDisplayValue('Added, oldest first');
      await user.type(
        within(modal.getByRole('group', { name: 'Score' })).getByLabelText('From'),
        '65',
      );
      await user.selectOptions(sort(), 'Score, highest first');
      expect(search()).toEqual({ sort: 'oldest' });
      await user.click(modal.getByRole('button', { name: 'Apply' }));
      await shows('High Co', 'Caveats Co');
      expect(search()).toEqual({ sort: 'highestScore', minScore: 65 });
      act(() => history.back());
      await waitFor(() => expect(search()).toEqual({ sort: 'oldest' }));
      act(() => history.forward());
      await waitFor(() => expect(search()).toEqual({ sort: 'highestScore', minScore: 65 }));

      // The page's own order is the absent value.
      modal = await openFilters(user);
      await user.selectOptions(sort(), 'Recommendation, Apply first');
      await user.click(modal.getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(search()).toEqual({ minScore: 65 }));
    });

    it('resets the filters in the modal, not the order, and only on Apply', async () => {
      const { user, search } = await open(
        '/vacancies?status=DECLINED&minScore=50&added=7d&sort=oldest',
      );
      let modal = await openFilters(user);
      await user.click(modal.getByRole('button', { name: 'Reset' }));
      expect(modal.getByRole('checkbox', { name: 'Not reviewed' })).toBeChecked();
      expect(modal.getByRole('checkbox', { name: 'Declined' })).not.toBeChecked();
      expect(modal.getByRole('radio', { name: 'Any time' })).toBeChecked();
      expect(modal.getByRole('button', { name: 'Reset' })).toHaveFocus();
      expect(search()).toMatchObject({ status: 'DECLINED', minScore: 50, added: '7d' });

      await user.click(modal.getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(search()).toEqual({ sort: 'oldest' }));
      modal = await openFilters(user);
      expect(modal.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
    });

    it('works by keyboard, and Escape returns focus to what opened the modal', async () => {
      const { user, search } = await open();
      await screen.findByText('Low Co');
      const chip = button('Status: Not reviewed');
      chip.focus();
      await user.keyboard('{Enter}');
      await screen.findByRole('dialog', { name: 'Filters' });
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(chip).toHaveFocus();

      button(FILTERS_BUTTON).focus();
      await user.keyboard('{Enter}');
      const modal = within(await screen.findByRole('dialog', { name: 'Filters' }));
      modal.getByRole('checkbox', { name: 'Not reviewed' }).focus();
      await user.keyboard(' ');
      modal.getByRole('button', { name: 'Apply' }).focus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(search()).toEqual({ status: 'ALL' }));
      expect(button(FILTERS_BUTTON)).toHaveFocus();
    });

    it('moves focus from a chip that goes to the next one, then to Filters', async () => {
      const { user } = await open('/vacancies?minScore=50&recommendation=APPLY');
      await screen.findByText('Low Co');

      await user.click(button('Remove filter Recommendation'));
      await waitFor(() =>
        expect(filterChipTexts()).toEqual(['Status: Not reviewed', 'Score: from 50']),
      );
      expect(button('Remove filter Score')).toHaveFocus();

      // An Apply that clears the chip the modal was opened from.
      await user.click(button('Status: Not reviewed'));
      const modal = within(await screen.findByRole('dialog', { name: 'Filters' }));
      await user.click(modal.getByRole('checkbox', { name: 'Not reviewed' }));
      await user.click(modal.getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(filterChipTexts()).toEqual(['Score: from 50']));
      expect(button('Score: from 50')).toHaveFocus();

      await user.click(button('Remove filter Score'));
      await waitFor(() => expect(filterChipTexts()).toEqual([]));
      expect(button(FILTERS_BUTTON)).toHaveFocus();
    });
  });

  describe('the tag filter', () => {
    const REMOTE_TAG = { id: 1, name: 'Remote', tone: 'GREEN' } as const;
    const CHASE_TAG = { id: 2, name: 'Chase', tone: 'AMBER' } as const;
    // Remote is on two vacancies, Chase on one: by use Remote goes first, by name Chase.
    const tagged = () => [
      vacancy({ id: 1, company: 'Acme', tags: [REMOTE_TAG] }),
      vacancy({ id: 2, company: 'Beta Corp', tags: [CHASE_TAG] }),
      vacancy({ id: 3, company: 'Gamma', tags: [REMOTE_TAG] }),
      vacancy({ id: 4, company: 'Delta' }),
    ];

    function listTagParams(): (string | null)[] {
      const params: (string | null)[] = [];
      mswServer.events.on('request:start', ({ request }) => {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/vacancies')) params.push(url.searchParams.get('tag'));
      });
      return params;
    }

    function open(path?: string, ...first: Parameters<typeof mswServer.use>) {
      mswServer.use(...first, ...buildHandlers(tagged()));
      const { router } = renderVacancies(path);
      return { user: userEvent.setup(), search: () => router.state.location.search };
    }

    const tagsGroup = (modal: Awaited<ReturnType<typeof openFilters>>) =>
      within(modal.getByRole('group', { name: 'Tags' }));
    const tagNames = (modal: Awaited<ReturnType<typeof openFilters>>) =>
      tagsGroup(modal)
        .queryAllByRole('checkbox')
        .map((box) => box.closest('label')?.textContent);

    it('filters by tag from the modal', async () => {
      const sent = listTagParams();
      const { user, search } = open();
      await screen.findByText('Acme');
      const modal = await openFilters(user);

      await user.type(await modal.findByRole('textbox', { name: 'Search tags' }), 'mot');
      await user.click(modal.getByRole('checkbox', { name: 'Remote' }));
      await user.click(modal.getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(companyOrder()).toEqual(['Gamma', 'Acme']));
      expect(sent.at(-1)).toBe('1');
      expect(search()).toEqual({ tag: 1 });
      expect(filterChipTexts()).toEqual(['Status: Not reviewed', 'Tags: Remote']);
      await user.click(screen.getByRole('button', { name: 'Remove filter Tags' }));
      await screen.findByText('Delta');
      expect(search()).toEqual({});
    });

    it('filters by any of several tags, and unchecks one', async () => {
      const sent = listTagParams();
      const { user, search } = open();
      await screen.findByText('Delta');
      let modal = await openFilters(user);

      // Picked against the id order: the URL and the request still go by id.
      await user.click(await modal.findByRole('checkbox', { name: 'Chase' }));
      await user.click(modal.getByRole('checkbox', { name: 'Remote' }));
      await user.click(modal.getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(companyOrder()).toEqual(['Gamma', 'Beta Corp', 'Acme']));
      expect(sent.at(-1)).toBe('1,2');
      expect(search()).toEqual({ tag: [1, 2] });
      expect(filterChipTexts()).toEqual(['Status: Not reviewed', 'Tags: Remote, Chase']);

      modal = await openFilters(user);
      await user.click(modal.getByRole('checkbox', { name: 'Chase' }));
      await user.click(modal.getByRole('button', { name: 'Apply' }));

      await waitFor(() => expect(companyOrder()).toEqual(['Gamma', 'Acme']));
      expect(sent.at(-1)).toBe('1');
      expect(search()).toEqual({ tag: 1 });
    });

    it("shows why a deleted tag's link is empty, and its chip clears it", async () => {
      const sent = listTagParams();
      const { user, search } = open('/vacancies?tag=999');

      await screen.findByText('No vacancies match this filter.');
      expect(sent).toEqual(['999']);
      // The chip says the same while the tags load, so wait until they are here.
      const modal = await openFilters(user);
      await modal.findByRole('checkbox', { name: 'Remote' });
      await user.click(modal.getByRole('button', { name: 'Cancel' }));
      expect(filterChipTexts()).toEqual(['Status: Not reviewed', 'Tags: +1']);

      await user.click(screen.getByRole('button', { name: 'Remove filter Tags' }));

      await screen.findByText('Delta');
      expect(search()).toEqual({});
    });

    it("sends a deleted tag's id and drops it on Apply", async () => {
      const sent = listTagParams();
      const { user, search } = open('/vacancies?tag=%5B1%2C999%5D');
      await waitFor(() => expect(companyOrder()).toEqual(['Gamma', 'Acme']));
      expect(sent).toEqual(['1,999']);
      await waitFor(() =>
        expect(filterChipTexts()).toEqual(['Status: Not reviewed', 'Tags: Remote, +1']),
      );

      const modal = await openFilters(user);
      await user.click(modal.getByRole('button', { name: 'Apply' }));
      await waitFor(() => expect(search()).toEqual({ tag: 1 }));
    });

    it('drops a row whose picked tag is taken off', async () => {
      const { user } = open('/vacancies?tag=1');
      await waitFor(() => expect(companyOrder()).toEqual(['Gamma', 'Acme']));

      await user.click(rowOf('Acme').getByRole('button', { name: 'Remove tag Remote' }));

      await waitFor(() => expect(companyOrder()).toEqual(['Gamma']));
    });

    it("shows the field's skeleton and its error", async () => {
      const sent = listTagParams();
      const hold = holdGet('/tags');
      const failed = http.get(
        'http://localhost:3000/api/v1/tags',
        () => new HttpResponse(null, { status: 500 }),
      );
      // Held, then falls through to the failure.
      const { user } = open('/vacancies?tag=1', hold.handler, failed);
      await screen.findByText('Acme');
      expect(sent).toEqual(['1']);

      const modal = await openFilters(user);
      expect(tagsGroup(modal).getByText('Loading…')).toBeInTheDocument();
      hold.release();
      expect(await tagsGroup(modal).findByRole('alert')).toHaveTextContent(
        'Failed to load tags: HTTP 500',
      );
    });

    it('lists the tags by use', async () => {
      const { user } = open();
      await screen.findByText('Acme');
      const modal = await openFilters(user);
      await modal.findByRole('checkbox', { name: 'Chase' });
      expect(tagNames(modal)).toEqual(['Remote', 'Chase']);
    });

    it('searches the tags and keeps a hidden pick', async () => {
      const { user } = open();
      await screen.findByText('Acme');
      const modal = await openFilters(user);
      await user.click(await modal.findByRole('checkbox', { name: 'Remote' }));
      const box = modal.getByRole('textbox', { name: 'Search tags' });

      await user.type(box, 'CHA');
      expect(tagNames(modal)).toEqual(['Chase']);
      await user.clear(box);
      await user.type(box, 'zzz');
      expect(tagNames(modal)).toEqual([]);
      expect(tagsGroup(modal).getByText('No matches')).toBeInTheDocument();
      await user.clear(box);
      expect(modal.getByRole('checkbox', { name: 'Remote' })).toBeChecked();
    });

    it('disables the tags not picked once 20 are, and says why', async () => {
      const tags = Array.from({ length: 21 }, (_, i) => ({
        id: i + 1,
        name: `Tag ${String(i + 1).padStart(2, '0')}`,
        tone: 'GREY' as const,
      }));
      const ids = tags.slice(0, 20).map(({ id }) => id);
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })], tags));
      renderVacancies(`/vacancies?tag=${encodeURIComponent(JSON.stringify(ids))}`);
      const user = userEvent.setup();
      await screen.findByRole('button', { name: FILTERS_BUTTON });
      const modal = await openFilters(user);
      const last = () => modal.getByRole('checkbox', { name: 'Tag 21' });
      const limit = () => tagsGroup(modal).queryByText('Up to 20 tags');

      await modal.findByRole('checkbox', { name: 'Tag 21' });
      expect(last()).toBeDisabled();
      expect(modal.getByRole('checkbox', { name: 'Tag 01' })).toBeEnabled();
      expect(tagsGroup(modal).getByRole('status')).toHaveTextContent('Up to 20 tags');

      const box = modal.getByRole('textbox', { name: 'Search tags' });
      await user.type(box, 'Tag 21');
      expect(last()).toBeDisabled();
      expect(limit()).toBeInTheDocument();
      await user.clear(box);
      await user.type(box, 'zzz');
      expect(tagsGroup(modal).getByText('No matches')).toBeInTheDocument();
      expect(limit()).toBeInTheDocument();

      await user.clear(box);
      await user.click(modal.getByRole('checkbox', { name: 'Tag 01' }));
      expect(last()).toBeEnabled();
      expect(limit()).not.toBeInTheDocument();
      expect(tagsGroup(modal).getByRole('status')).toBeEmptyDOMElement();
    });

    it('has no Tags field without tags', async () => {
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
      renderVacancies();
      const user = userEvent.setup();
      await screen.findByText('Acme');
      const modal = await openFilters(user);
      await waitFor(() =>
        expect(modal.queryByRole('group', { name: 'Tags' })).not.toBeInTheDocument(),
      );
    });
  });

  it('loads the next page on scroll, and an optimistic write reaches it', async () => {
    // 130 rows tied on recommendation and score: `id desc`, so the last is #1.
    mswServer.use(
      ...buildHandlers(
        Array.from({ length: 130 }, (_, i) =>
          vacancy({ id: i + 1, company: `Co ${i + 1}`, applyUrl: `https://example.com/${i + 1}` }),
        ),
      ),
    );
    const patch = gate();
    mswServer.use(
      http.patch('http://localhost:3000/api/v1/vacancies/:id/status', async () => {
        await patch.held;
        return HttpResponse.json(null, { status: 500 });
      }),
    );
    const { client } = renderVacancies();
    await screen.findByText('Showing 100 of 130');

    // jsdom lays nothing out: set the offset the virtualizer reads, then tell it.
    const scroller = screen.getByRole('region', { name: 'Vacancies' });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, value: 10_000_000 });
    fireEvent.scroll(scroller);
    await screen.findByText('Showing 130 of 130');

    const user = userEvent.setup();
    await saveForLater(user, 'Co 1');

    const secondPage = () =>
      client.getQueryData<InfiniteData<{ items: VacancyListItem[] }>>(listKey('NOT_REVIEWED'))
        ?.pages[1].items;
    await waitFor(() =>
      expect(secondPage()?.find((item) => item.id === 1)?.status).toBe('SAVED_FOR_LATER'),
    );
    patch.release();
  });

  it('shows one title and puts the count in the footer', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Acme' }),
        vacancy({ id: 2, company: 'Acme', title: 'Data Engineer' }),
        vacancy({ id: 3, company: 'Beta Corp', status: 'DECLINED' }),
      ]),
    );
    renderVacancies();
    await screen.findByText('Backend Engineer');

    // The title belongs to the shell's <h1>; the card does not repeat it.
    expect(
      screen.queryByRole('heading', { level: 2, name: 'Analyzed vacancies' }),
    ).not.toBeInTheDocument();
    // 2 of 2: the status filter is the server's now, so `total` counts it too.
    expect(screen.getByText('Showing 2 of 2')).toBeInTheDocument();
  });

  it('draws skeleton rows under its header while the first page loads', async () => {
    mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
    const hold = holdGet('/vacancies');
    mswServer.use(hold.handler);
    renderVacancies();

    const table = await expectSkeletonTable('Vacancy');
    hold.release();
    await expectLoadedTable(table, 'Backend Engineer');
  });

  it('shows — for a posting the analyzer never saw', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Acme', matchScore: 80 }),
        vacancy({
          id: 2,
          company: 'Acme',
          title: 'Imported Role',
          applyUrl: 'tracker://import/2',
          matchScore: null,
          recommendation: null,
          estimationComment: null,
        }),
      ]),
    );
    renderVacancies();
    await screen.findByText('Backend Engineer');

    // Scoped by title, since both rows share a company and `rowOf` matches any text
    // in the row.
    const imported = rowOf('Imported Role');
    expect(imported.queryByText('0%')).not.toBeInTheDocument();
    // Three dashes: the score, the verdict, and the Comment column, which has no
    // analyzer comment to show (`estimationComment: null`).
    expect(imported.getAllByText('—')).toHaveLength(3);
    // …and the analysed row keeps its pill: the dash is about the analysis, not
    // about the row being an import or its link being unusable.
    expect(rowOf('Backend Engineer').getByText('80%')).toBeInTheDocument();
  });

  it('shows the current status as a tag', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Acme', status: 'SAVED_FOR_LATER' }),
        vacancy({ id: 2, company: 'Beta Corp', status: 'DECLINED' }),
      ]),
    );
    renderVacancies();
    // No row is NOT_REVIEWED, so the default filter starts on the empty state.
    await screen.findByText(/no vacancies match this filter/i);

    const user = userEvent.setup();
    await applyStatuses(user, []);

    // Within the row only the Status column's tag says it: no row offers its own status.
    expect(rowOf('Acme').getByText('Saved for later')).toBeInTheDocument();
    expect(rowOf('Beta Corp').getByText('Declined')).toBeInTheDocument();
  });

  it('opens a dialog for Save for later; an empty one sends no comment, and says so', async () => {
    const success = vi.spyOn(toast, 'success');
    mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
    const bodies = recordStatusBodies();
    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.click(rowOf('Acme').getByRole('button', { name: 'Save for later' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByRole('textbox', { name: 'Comment' })).toHaveValue('');
    // Whitespace only counts as empty.
    await user.type(dialog.getByRole('textbox', { name: 'Comment' }), '   ');
    await user.click(dialog.getByRole('button', { name: 'Save for later' }));

    // NOT_REVIEWED filter still active -> the row drops out.
    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument());
    await waitFor(() => expect(bodies).toEqual([{ status: 'SAVED_FOR_LATER' }]));
    // The row is gone from view, so the toast names it.
    expect(success).toHaveBeenCalledWith('Moved to Saved for later', {
      description: 'Backend Engineer — Acme',
    });
  });

  it('sends the Save for later comment with the move', async () => {
    const items = [vacancy({ id: 1, company: 'Acme' })];
    mswServer.use(...buildHandlers(items));
    const bodies = recordStatusBodies();
    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.click(rowOf('Acme').getByRole('button', { name: 'Save for later' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'After the holidays.{Enter}');

    await waitFor(() =>
      expect(bodies).toEqual([{ status: 'SAVED_FOR_LATER', comment: 'After the holidays.' }]),
    );
    expect(items[0].comments.at(-1)).toMatchObject({ source: 'USER', body: 'After the holidays.' });
  });

  it('cancels a pending Save for later without saving it', async () => {
    mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
    const bodies = recordStatusBodies();
    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.click(rowOf('Acme').getByRole('button', { name: 'Save for later' }));
    await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'Never mind');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(rowOf('Acme').getByText('Not reviewed')).toBeInTheDocument();
    expect(bodies).toEqual([]);
  });

  it('sets Unavailable with no confirm, and filters by it', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Acme' }),
        vacancy({ id: 2, company: 'Beta Corp', status: 'DECLINED' }),
      ]),
    );
    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.click(rowOf('Acme').getByRole('button', { name: 'Mark unavailable' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument());

    await applyStatuses(user, ['Unavailable']);
    expect(await rowOf('Acme').findByText('Unavailable')).toBeInTheDocument();
    expect(screen.queryByText('Beta Corp')).not.toBeInTheDocument();
  });

  it('sets a reviewed row back to Not reviewed', async () => {
    mswServer.use(
      ...buildHandlers([vacancy({ id: 1, company: 'Acme', status: 'SAVED_FOR_LATER' })]),
    );
    renderVacancies();
    // The one row is SAVED_FOR_LATER, so the default filter starts on the empty state.
    await screen.findByText(/no vacancies match this filter/i);

    const user = userEvent.setup();
    await applyStatuses(user, []);
    expect(rowOf('Acme').getByText('Saved for later')).toBeInTheDocument();

    await user.click(rowOf('Acme').getByRole('button', { name: 'Mark not reviewed' }));

    await waitFor(() => expect(rowOf('Acme').getByText('Not reviewed')).toBeInTheDocument());
  });

  it('offers every status but the one the row already has', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Fresh Co' }),
        vacancy({ id: 2, company: 'Saved Co', status: 'SAVED_FOR_LATER' }),
        vacancy({ id: 3, company: 'Declined Co', status: 'DECLINED' }),
        vacancy({ id: 4, company: 'Closed Co', status: 'UNAVAILABLE' }),
      ]),
    );
    renderVacancies();
    await screen.findByText('Fresh Co');

    const user = userEvent.setup();
    await applyStatuses(user, []);
    await screen.findByText('Closed Co');

    // Four quick actions on every row: the server refuses a triage repeat.
    expect(offered('Fresh Co')).toEqual(['Apply', 'Decline', 'Save for later', 'Mark unavailable']);
    expect(offered('Saved Co')).toEqual([
      'Apply',
      'Decline',
      'Mark unavailable',
      'Mark not reviewed',
    ]);
    expect(offered('Declined Co')).toEqual([
      'Apply',
      'Save for later',
      'Mark unavailable',
      'Mark not reviewed',
    ]);
    expect(offered('Closed Co')).toEqual([
      'Apply',
      'Decline',
      'Save for later',
      'Mark not reviewed',
    ]);
  });

  it('locks the status controls of a row just applied to until the refetch drops it', async () => {
    mswServer.use(
      ...buildHandlers([
        vacancy({ id: 1, company: 'Acme' }),
        vacancy({ id: 2, company: 'Saved Co', status: 'SAVED_FOR_LATER' }),
      ]),
    );
    // The refetch after the apply is held: until it lands, the row is still on the page,
    // APPLIED, and no longer saving — the only way a pipeline row reaches this table.
    let holding = false;
    const hold = holdGet('/vacancies', () => holding);
    mswServer.use(hold.handler);
    renderVacancies('/vacancies?status=ALL');
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.click(rowOf('Acme').getByRole('button', { name: 'Apply' }));
    holding = true;
    await user.click(screen.getByRole('button', { name: 'OK' }));

    // Applied and no longer saving, in one render: before the POST lands the tag is
    // there too, with every control disabled by the save. Its status moves on
    // /applications; copying it is still useful here.
    await waitFor(() => {
      expect(rowOf('Acme').getByText('Applied')).toBeInTheDocument();
      expect(rowOf('Acme').getByRole('button', { name: /^Copy / })).toBeEnabled();
    });
    // A pipeline row counts as Applied.
    expect(offered('Acme')).toEqual([
      'Decline',
      'Save for later',
      'Mark unavailable',
      'Mark not reviewed',
    ]);
    for (const name of offered('Acme')) {
      expect(rowOf('Acme').getByRole('button', { name })).toBeDisabled();
    }
    // A triage row keeps all of them.
    expect(offered('Saved Co')).toHaveLength(4);
    for (const name of offered('Saved Co')) {
      expect(rowOf('Saved Co').getByRole('button', { name })).toBeEnabled();
    }

    hold.release();
    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument());
  });

  it('disables every control in a row while its save is in flight', async () => {
    const items = [vacancy({ id: 1, company: 'Acme' })];
    mswServer.use(...buildHandlers(items));
    // A slow PATCH, so the in-flight state is observable rather than a race.
    mswServer.use(
      http.patch('http://localhost:3000/api/v1/vacancies/:id/status', async () => {
        await delay(300);
        items[0].status = 'SAVED_FOR_LATER';
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await applyStatuses(user, []);
    await saveForLater(user, 'Acme');

    // All four in one `waitFor`: they come from the same `saving` flag, so they
    // have to agree on a single render — checking them one at a time can catch the
    // first disabled and the second already back. Only buttons both statuses offer:
    // the write is optimistic, so Save for later may already have left the row.
    await waitFor(() => {
      expect(rowOf('Acme').getByRole('button', { name: 'Apply' })).toBeDisabled();
      expect(rowOf('Acme').getByRole('button', { name: 'Decline' })).toBeDisabled();
      expect(rowOf('Acme').getByRole('button', { name: 'Mark unavailable' })).toBeDisabled();
      expect(rowOf('Acme').getByRole('button', { name: /^Copy / })).toBeDisabled();
    });

    await waitFor(() => expect(rowOf('Acme').getByText('Saved for later')).toBeInTheDocument());
  });

  it('requires confirmation before persisting DECLINED', async () => {
    const success = vi.spyOn(toast, 'success');
    mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.click(rowOf('Acme').getByRole('button', { name: 'Decline' }));

    expect(screen.getByText('Decline this vacancy?')).toBeInTheDocument();
    // Nothing saved yet — the row is still listed, and nothing announced.
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(success).not.toHaveBeenCalledWith('Moved to Declined', expect.anything());

    await user.click(screen.getByRole('button', { name: 'Yes, decline' }));
    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument());
    expect(success).toHaveBeenCalledWith('Moved to Declined', {
      description: 'Backend Engineer — Acme',
    });
  });

  it('cancels a pending decline without saving it', async () => {
    mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.click(rowOf('Acme').getByRole('button', { name: 'Decline' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByText('Decline this vacancy?')).not.toBeInTheDocument();
    expect(rowOf('Acme').getByText('Not reviewed')).toBeInTheDocument();
  });

  it('requires confirmation before persisting APPLIED, then records the application', async () => {
    const success = vi.spyOn(toast, 'success');
    const items = [vacancy({ id: 1, company: 'Acme' })];
    mswServer.use(...buildHandlers(items));

    let recorded: unknown;
    mswServer.use(
      http.post('http://localhost:3000/api/v1/vacancies/:id/apply', async ({ request }) => {
        recorded = { path: new URL(request.url).pathname, body: await request.json() };
        // The real POST moves the vacancy to APPLIED in the same transaction, so the
        // fake has to as well or the refetch after the mutation puts the row straight
        // back.
        const now = new Date().toISOString();
        Object.assign(items[0], { status: 'APPLIED', statusChangedAt: now, appliedAt: now });
        return new HttpResponse(null, { status: 204 });
      }),
    );

    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await user.click(rowOf('Acme').getByRole('button', { name: 'Apply' }));
    expect(screen.getByText('Mark as applied')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Salary / rate'), '90 PLN/h');
    // Checked by default: most applications go with a tailored resume.
    expect(screen.getByLabelText('Used a tailored resume')).toBeChecked();
    await user.click(screen.getByLabelText('Sent a cover letter'));
    await user.type(screen.getByLabelText('Comment'), 'Adapted CV.');
    await user.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() =>
      expect(recorded).toEqual({
        path: '/api/v1/vacancies/1/apply',
        body: {
          salaryInApplication: '90 PLN/h',
          usedTailoredResume: true,
          sentCoverLetter: true,
          comment: 'Adapted CV.',
        },
      }),
    );
    await waitFor(() => expect(screen.queryByText('Acme')).not.toBeInTheDocument());
    // The other half: a successful apply still says so, naming the row — the 204 has no
    // body to take it from. Against the spy, because the Toaster lives in main.tsx,
    // outside the route tree.
    expect(success).toHaveBeenCalledWith('Application submitted!', {
      description: 'Backend Engineer — Acme',
    });
  });

  it('reports a failed apply as a failure, quoting the server', async () => {
    // The success toast fires from the mutation's `onSuccess`; spying on it is the
    // assertion that survives the dialog unmounting — the page itself cannot be
    // asked, and the Toaster is mounted in main.tsx, not in the route tree.
    const success = vi.spyOn(toast, 'success');
    try {
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
      mswServer.use(
        http.post('http://localhost:3000/api/v1/vacancies/:id/apply', () =>
          // The API's own body shape for a refusal (apps/api's DomainExceptionFilter).
          HttpResponse.json(
            {
              statusCode: 422,
              error: 'AlreadyAppliedError',
              message: 'Already recorded.',
            },
            { status: 422 },
          ),
        ),
      );
      renderVacancies();
      await screen.findByText('Acme');

      const user = userEvent.setup();
      await user.click(rowOf('Acme').getByRole('button', { name: 'Apply' }));
      await user.click(screen.getByRole('button', { name: 'OK' }));

      // The row's own line, carrying the server's message rather than `HTTP 422`…
      await screen.findByText('Already recorded.');
      // …and the row is back where it was, not optimistically applied.
      expect(rowOf('Acme').getByText('Not reviewed')).toBeInTheDocument();
      expect(success).not.toHaveBeenCalledWith('Application submitted!', expect.anything());
    } finally {
      success.mockRestore();
    }
  });

  /**
   * Holds the list request for one `status` open until the test releases it, so a
   * test can act inside the window where `keepPreviousData` is showing the *older*
   * filter's page, and the filter just picked has no cache entry yet.
   *
   * The handler answers the held request itself rather than delegating — MSW's
   * `passthrough()` is not "try the next handler", it is "make the **real** request",
   * which here would hit the dev API on :3000 and fill the test with real vacancies.
   */
  function holdStatusRequest(status: string, items: FakeVacancy[]) {
    const held = gate();
    const state = { started: 0, release: held.release };
    // Everything but the held filter goes straight to the shared fake. The wrapper
    // must answer *every* list request, so delegating is what keeps it honest —
    // and it makes handler order irrelevant.
    const serve = vacanciesResolver(items);
    const handler = http.get('http://localhost:3000/api/v1/vacancies', async (info) => {
      if (new URL(info.request.url).searchParams.get('status') !== status) {
        return serve(info);
      }
      state.started += 1;
      await held.held;
      return serve(info);
    });
    return { handler, state };
  }

  it('writes an action into the cached page that exists while a filter loads', async () => {
    const items = [vacancy({ id: 1, company: 'Acme' }), vacancy({ id: 2, company: 'Beta Corp' })];
    const gate = holdStatusRequest(CONTEXT_STATUSES, items);
    mswServer.use(gate.handler, ...buildHandlers(items));
    const { client } = renderVacancies();
    await screen.findByText('Acme');

    // The page's own entry, NOT_REVIEWED, stays in the cache untouched by a refetch:
    // once the filter moves on, nothing observes it.
    const user = userEvent.setup();
    await applyStatuses(user, []);
    await waitFor(() => expect(gate.state.started).toBe(1));
    // Inside the window: the filter just picked has no cache entry, and the rows on
    // screen are the *older* filter's page, held by `keepPreviousData`.
    expect(client.getQueryData(listKey())).toBeUndefined();

    await saveForLater(user, 'Acme');

    // The optimistic write lands on the entry that exists — the exact-key write it
    // replaced hit the absent one and did nothing. Asserted on the cache, not the
    // screen: the screen cannot show it either way, because `keepPreviousData`
    // freezes the placeholder to the result it first produced and never re-reads the
    // entry underneath (see the comment in useVacancies.ts).
    await waitFor(() =>
      expect(cachedStatus(client, listKey('NOT_REVIEWED'))).toBe('SAVED_FOR_LATER'),
    );
    expect(client.getQueryData(listKey())).toBeUndefined();
    // …and the frozen page is still what is on screen, unchanged.
    expect(rowOf('Acme').getByText('Not reviewed')).toBeInTheDocument();

    gate.state.release();
  });

  it('restores the cached page it wrote when the save fails mid-filter-change', async () => {
    const items = [vacancy({ id: 1, company: 'Acme' }), vacancy({ id: 2, company: 'Beta Corp' })];
    const list = holdStatusRequest(CONTEXT_STATUSES, items);
    // The PATCH is held too: the point of this test is the state *between* the
    // optimistic write and the failure, and without a hold the 500 lands before the
    // patched value can be read — leaving an assertion that a rollback that never
    // ran would also satisfy.
    const patch = gate();
    const patchState = { started: 0 };
    mswServer.use(list.handler, ...buildHandlers(items));
    // A second `use()` call, not another entry in the same one: `use` prepends, so
    // a later call's handlers take priority — while within one call the first entry
    // wins. In the same call this override would lose to `buildHandlers`' PATCH.
    mswServer.use(
      http.patch('http://localhost:3000/api/v1/vacancies/:id/status', async () => {
        patchState.started += 1;
        await patch.held;
        return HttpResponse.json(null, { status: 500 });
      }),
    );
    const { client } = renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await applyStatuses(user, []);
    await waitFor(() => expect(list.state.started).toBe(1));

    await saveForLater(user, 'Acme');

    // Mid-flight: the optimistic write is *in* the cached page, which is what makes
    // the rollback below a real rollback rather than a no-op on an untouched entry.
    await waitFor(() => expect(patchState.started).toBe(1));
    const cached = () => cachedStatus(client, listKey('NOT_REVIEWED'));
    expect(cached()).toBe('SAVED_FOR_LATER');

    // Now let it fail: the row says so, and the page it wrote is back to what it held.
    patch.release();
    await screen.findByText(/Failed to update vacancy 1/);
    expect(cached()).toBe('NOT_REVIEWED');
    expect(client.getQueryData(listKey())).toBeUndefined();

    list.state.release();
  });

  it('surfaces a row error and rolls the row back when the save fails', async () => {
    const success = vi.spyOn(toast, 'success');
    mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
    mswServer.use(
      http.patch('http://localhost:3000/api/v1/vacancies/:id/status', () =>
        HttpResponse.json(null, { status: 500 }),
      ),
    );
    renderVacancies();
    await screen.findByText('Acme');

    const user = userEvent.setup();
    await saveForLater(user, 'Acme');

    // The optimistic write put the row out of the NOT_REVIEWED view; the rollback
    // has to bring it back, tag and all.
    await screen.findByText(/Failed to update vacancy 1/);
    expect(rowOf('Acme').getByText('Not reviewed')).toBeInTheDocument();
    expect(success).not.toHaveBeenCalledWith('Moved to Saved for later', expect.anything());
  });

  it('surfaces a friendly loadError when the list response has the wrong shape', async () => {
    mswServer.use(
      http.get('http://localhost:3000/api/v1/vacancies', () =>
        HttpResponse.json({ items: 'not-an-array' }),
      ),
    );
    renderVacancies();

    await screen.findByText(/unexpected format/i);
  });

  describe('the duplicates button and its modal', () => {
    /** Two Acme rows (so each offers one other) and a lone Beta row. */
    function companyFixtures() {
      return [
        vacancy({ id: 1, company: 'Acme', title: 'Backend Engineer' }),
        vacancy({ id: 2, company: 'Acme', title: 'Data Engineer' }),
        vacancy({ id: 3, company: 'Beta Corp', title: 'Frontend Lead' }),
      ];
    }

    it('offers the other matches only on rows whose company has siblings', async () => {
      mswServer.use(...buildHandlers(companyFixtures()));
      renderVacancies();
      await screen.findByText('Backend Engineer');

      // Acme has 2, so both Acme rows report the 1 *other* match; Beta has none.
      // (Scoped to the button's own wording: every row also has a Copy button,
      // whose label carries the company too.)
      const buttons = screen.getAllByRole('button', { name: /1 other vacancy at Acme/i });
      expect(buttons).toHaveLength(2);
      expect(
        screen.queryByRole('button', { name: /other vacancies? at Beta Corp/i }),
      ).not.toBeInTheDocument();

      // The sentence is a hover bubble like the Action column's, not a native
      // `title` — the count alone is what the button shows.
      expect(within(buttons[0]).getByText('1 other vacancy at Acme')).toBeInTheDocument();
      expect(buttons[0]).not.toHaveAttribute('title');
      // Exact, so it fails if the count stops being hidden: that name would then
      // read "1 1 other vacancy at Acme", which the regex above still matches.
      expect(buttons[0]).toHaveAccessibleName('1 other vacancy at Acme');
    });

    it('lists every vacancy of that company, with its status and row actions', async () => {
      const rows = companyFixtures();
      rows[1].status = 'INTERVIEW';
      mswServer.use(...buildHandlers(rows));
      renderVacancies();
      await screen.findByText('Backend Engineer');

      const user = userEvent.setup();
      await user.click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[0]);

      const modal = within(await screen.findByRole('dialog'));
      expect(modal.getByText('All vacancies at Acme')).toBeInTheDocument();
      expect(modal.getByText('Backend Engineer')).toBeInTheDocument();
      expect(modal.getByText('Data Engineer')).toBeInTheDocument();
      expect(modal.queryByText('Frontend Lead')).not.toBeInTheDocument();
      // The vacancy's own status, not a join against the applications query.
      const modalRow = (title: string) =>
        within(modal.getByText(title).closest('tr') as HTMLElement);
      expect(modalRow('Backend Engineer').getByText('Not reviewed')).toBeInTheDocument();
      expect(modalRow('Data Engineer').getByText('Interview')).toBeInTheDocument();
      expect(
        modalRow('Data Engineer').getByRole('link', { name: /open vacancy details/i }),
      ).toHaveAttribute('href', '/vacancies/2');
      expect(
        modalRow('Data Engineer').getByRole('button', { name: /copy data engineer/i }),
      ).toBeInTheDocument();
    });

    it('draws skeleton rows under its header while the company loads', async () => {
      mswServer.use(...buildHandlers(companyFixtures()));
      // The modal's request only: the page's own list carries no `sameCompanyAs`.
      const hold = holdGet('/vacancies', (url) => url.searchParams.has('sameCompanyAs'));
      mswServer.use(hold.handler);
      renderVacancies();
      await screen.findByText('Backend Engineer');

      await userEvent
        .setup()
        .click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[0]);
      const modal = within(await screen.findByRole('dialog'));
      const table = await expectSkeletonTable('Vacancy', modal);
      // The subtitle keeps its visible "Loading…" too, beside the table's hidden one.
      expect(modal.getAllByText('Loading…')).toHaveLength(2);
      hold.release();
      await expectLoadedTable(table, 'Data Engineer');
    });

    it('refetches on every open, so a status changed since shows', async () => {
      mswServer.use(...buildHandlers(companyFixtures()));
      // Every status, so the row stays in the table once it leaves NOT_REVIEWED.
      const { client } = renderVacancies('/vacancies?status=ALL');
      // The app's own 30s (lib/queryClient.ts), not the library's 0 — under which
      // any reopen refetches whatever the modal's options say.
      client.setDefaultOptions({ queries: { retry: false, staleTime: 30_000 } });
      await screen.findByText('Backend Engineer');
      const user = userEvent.setup();
      const openModal = async () => {
        await user.click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[0]);
        return within(await screen.findByRole('dialog'));
      };

      let modal = await openModal();
      await modal.findByText('Data Engineer');
      await user.click(modal.getByRole('button', { name: 'Close' }));

      await saveForLater(user, 'Backend Engineer');
      await waitFor(() =>
        expect(rowOf('Backend Engineer').getByText('Saved for later')).toBeInTheDocument(),
      );

      modal = await openModal();
      const row = within(modal.getByText('Backend Engineer').closest('tr') as HTMLElement);
      expect(await row.findByText('Saved for later')).toBeInTheDocument();
    });

    it('shows the statuses when the applications request fails', async () => {
      // First in the list, so the refusal shadows the fake's own /applications.
      mswServer.use(
        http.get('http://localhost:3000/api/v1/applications', () =>
          HttpResponse.json(null, { status: 500 }),
        ),
        ...buildHandlers(companyFixtures()),
      );
      renderVacancies();
      await screen.findByText('Backend Engineer');

      const user = userEvent.setup();
      await user.click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[0]);

      const modal = within(await screen.findByRole('dialog'));
      // That query only feeds the ⏳ mark; the status comes with the vacancy.
      expect(await modal.findAllByText('Not reviewed')).toHaveLength(2);
      expect(modal.queryByText(/load your applications/i)).not.toBeInTheDocument();
    });

    it('reports the server’s count when the page under it is short', async () => {
      // `limit=100` against 101 matching rows is the smallest case of what a big
      // employer's modal gets back: one page, under a count that says otherwise.
      mswServer.use(
        ...buildHandlers(
          Array.from({ length: 101 }, (_, i) =>
            vacancy({ id: i + 1, company: 'Acme', title: `Role ${i + 1}` }),
          ),
        ),
      );
      renderVacancies();
      // Role 101 first: the rows tie on recommendation and score, so `id desc` orders them.
      await screen.findByText('Role 101');

      const user = userEvent.setup();
      // Scoped to one row: a page-wide `getAllByRole` names every button in every
      // rendered row, ~1.5 s of this test in jsdom.
      const first = within(screen.getByText('Role 101').closest('tr') as HTMLElement);
      await user.click(first.getByRole('button', { name: /other vacancies at Acme/i }));

      const modal = within(await screen.findByRole('dialog'));
      // Both numbers, so the count under the button and the rows on screen can no
      // longer disagree silently ("101 in the log" was the page size, not the log).
      await modal.findByText('Showing 100 of 101 vacancies, newest first');
      // 101 fixtures is the honest minimum for a short page (the modal's own
      // `limit=100`), and jsdom paints all of them in two tables to get there.
    });

    it('marks a stale application with /applications’ hourglass', async () => {
      mswServer.use(
        ...buildHandlers([
          vacancy({ id: 1, company: 'Acme', title: 'Backend Engineer' }),
          // Off the default filter; the modal lists it all the same.
          vacancy({
            id: 2,
            company: 'Acme',
            title: 'Data Engineer',
            status: 'AWAITING',
            statusChangedAt: daysAgo(45),
          }),
        ]),
      );
      renderVacancies();
      await screen.findByText('Backend Engineer');

      const user = userEvent.setup();
      await user.click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[0]);

      const modal = within(await screen.findByRole('dialog'));
      const mark = await modal.findByText('⏳');
      // The same hover bubble the action buttons wear, not a native `title`.
      expect(within(mark).getByText('45 days since last update')).toBeInTheDocument();
      expect(mark).not.toHaveAttribute('title');
    });

    it('shows — instead of a score for a vacancy with no usable applyURL', async () => {
      // A placeholder `record()` created before ADR-0045: no posting, no analysis.
      mswServer.use(
        ...buildHandlers([
          vacancy({ id: 1, company: 'Acme' }),
          vacancy({
            id: 2,
            company: 'Acme',
            title: 'Imported Role',
            applyUrl: 'tracker://import/2',
            // A row `ApplicationService` had to create has no analysis — so the dash
            // below comes from the missing analysis, not from the `tracker://` URL.
            matchScore: null,
            recommendation: null,
            estimationComment: null,
          }),
        ]),
      );
      renderVacancies();
      await screen.findByText('Backend Engineer');

      const user = userEvent.setup();
      await user.click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[0]);

      const modal = within(await screen.findByRole('dialog'));
      expect(modal.queryByText('80%')).toBeInTheDocument(); // the safe row keeps its pill
      expect(modal.getByText('Imported Role')).toBeInTheDocument();
      expect(modal.queryByRole('link', { name: 'Imported Role' })).not.toBeInTheDocument();
      // The placeholder row's score cell — not a page-wide count of dashes: the CV / CL
      // column draws them on both rows, neither of them applied to.
      const imported = modal.getByText('Imported Role').closest('tr') as HTMLTableRowElement;
      expect(imported.cells[2]).toHaveTextContent('—');
    });

    it('fetches the company history when the modal opens, not with the list', async () => {
      const companyRequests: string[] = [];
      const onRequestStart = ({ request }: { request: Request }) => {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/vacancies') && url.searchParams.has('sameCompanyAs')) {
          companyRequests.push(url.search);
        }
      };
      mswServer.events.on('request:start', onRequestStart);
      try {
        mswServer.use(...buildHandlers(companyFixtures()));
        renderVacancies();
        await screen.findByText('Backend Engineer');
        expect(companyRequests).toEqual([]);

        const user = userEvent.setup();
        await user.click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[0]);
        await screen.findByRole('dialog');

        await waitFor(() => expect(companyRequests).toHaveLength(1));
        expect(companyRequests[0]).toContain('sameCompanyAs=Acme');
      } finally {
        mswServer.events.removeListener('request:start', onRequestStart);
      }
    });

    it('marks the row it was opened from, not the first one in the list', async () => {
      mswServer.use(...buildHandlers(companyFixtures()));
      renderVacancies();
      await screen.findByText('Backend Engineer');

      // The *second* Acme row (Backend Engineer — the rows tie on score, so `id desc`
      // puts #2 first): a modal that just marked its own first row, Data Engineer
      // (newest first, the same tie), would fail here.
      const user = userEvent.setup();
      await user.click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[1]);

      const modal = within(await screen.findByRole('dialog'));
      const marked = modal.getByText('Current').closest('tr');
      expect(within(marked as HTMLElement).getByText('Backend Engineer')).toBeInTheDocument();
      expect(modal.getAllByText('Current')).toHaveLength(1);
    });

    it('shows the salary, the tailored CV and the cover letter of each application', async () => {
      mswServer.use(
        ...buildHandlers([
          vacancy({ id: 1, company: 'Acme', title: 'Backend Engineer' }),
          vacancy({
            id: 2,
            company: 'Acme',
            title: 'Data Engineer',
            status: 'APPLIED',
            usedTailoredResume: true,
            salaryInApplication: '120 PLN/h',
          }),
          vacancy({
            id: 3,
            company: 'Acme',
            title: 'Frontend Lead',
            status: 'APPLIED',
            sentCoverLetter: true,
          }),
        ]),
      );
      renderVacancies();
      await screen.findByText('Backend Engineer');

      await userEvent
        .setup()
        .click(screen.getByRole('button', { name: /other vacancies at Acme/i }));
      const modal = within(await screen.findByRole('dialog'));
      // Date, Vacancy, Score, Status, Salary, CV / CL, Actions.
      const cells = (title: string) =>
        (modal.getByText(title).closest('tr') as HTMLTableRowElement).cells;
      // The ✓ waits for the applications query, which lands after the rows.
      await waitFor(() => expect(cells('Data Engineer')[5]).toHaveTextContent('✓ / —'));
      expect(cells('Data Engineer')[4]).toHaveTextContent('120 PLN/h');
      expect(cells('Frontend Lead')[4]).toHaveTextContent('—'); // applied, no salary given
      expect(cells('Frontend Lead')[5]).toHaveTextContent('— / ✓');
      expect(cells('Backend Engineer')[4]).toHaveTextContent('—'); // never applied to
      expect(cells('Backend Engineer')[5]).toHaveTextContent('— / —');
    });

    it('opens Details in a new tab, where the table opens it in place', async () => {
      mswServer.use(...buildHandlers(companyFixtures()));
      renderVacancies();
      await screen.findByText('Backend Engineer');
      // A modal's context would be lost to an in-place navigation; a table's is not.
      expect(
        rowOf('Backend Engineer').getByRole('link', { name: /open vacancy details/i }),
      ).not.toHaveAttribute('target');

      await userEvent
        .setup()
        .click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[0]);
      const modal = within(await screen.findByRole('dialog'));
      await modal.findByText('Data Engineer');
      for (const link of modal.getAllByRole('link', { name: /open vacancy details/i })) {
        expect(link).toHaveAttribute('target', '_blank');
      }
    });

    it('scrolls the row it was opened from into view once, not on a refetch', async () => {
      const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
      const rows = companyFixtures();
      mswServer.use(...buildHandlers(rows));
      const { client } = renderVacancies();
      await screen.findByText('Backend Engineer');

      // The second Acme row, Backend Engineer: not the modal's first row either.
      await userEvent
        .setup()
        .click(screen.getAllByRole('button', { name: /other vacancy at Acme/i })[1]);
      const modal = within(await screen.findByRole('dialog'));
      const current = modal.getByText('Current').closest('tr');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
      expect(scrollIntoView.mock.contexts[0]).toBe(current);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

      // Changed data, so the refetch really re-renders the row (an equal payload
      // keeps the old reference and renders nothing).
      rows[1].title = 'Data Engineer II';
      await client.refetchQueries({ queryKey: ['vacancy-company'] });
      await modal.findByText('Data Engineer II');
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });
  });

  describe('the action column', () => {
    it('labels each control with a short hover bubble instead of text', async () => {
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
      renderVacancies();
      await screen.findByText('Acme');

      // The controls are icons now, so the bubble is their only visible label.
      // Inside a control: the Rec. column's tag also reads "Apply".
      const row = rowOf('Acme');
      for (const label of [
        'Copy',
        'Apply',
        'Decline',
        'Save for later',
        'Mark unavailable',
        'Details',
      ]) {
        const inControl = row.getAllByText(label).filter((el) => el.closest('button, a'));
        expect(inControl, label).toHaveLength(1);
      }
    });

    it('sizes the column for six 30px buttons', async () => {
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
      renderVacancies();
      await screen.findByText('Acme');

      expect(screen.getByRole('columnheader', { name: 'Action' })).toHaveStyle({ width: '252px' });
    });

    it('swaps the copy bubble to Copied once the text is on the clipboard', async () => {
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
      renderVacancies();
      await screen.findByText('Acme');

      const bubble = () =>
        within(rowOf('Acme').getByRole('button', { name: /^Copy / })).getByRole('status');
      expect(bubble()).toHaveTextContent(/^Copy$/);

      const user = userEvent.setup();
      await user.click(rowOf('Acme').getByRole('button', { name: /^Copy / }));

      // Same bubble, the other half of the pair: "Copied" alone would pass even if
      // only the bubble's opacity changed.
      expect(bubble()).toHaveTextContent(/^Copied$/);
    });

    it('says so when copying fails, and shows no Copied', async () => {
      mswServer.use(...buildHandlers([vacancy({ id: 1, company: 'Acme' })]));
      renderVacancies();
      await screen.findByText('Acme');
      const errorToast = vi.spyOn(toast, 'error');

      // After `setup`, which puts its own clipboard in place of the browser's.
      const user = userEvent.setup();
      vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
      const copy = rowOf('Acme').getByRole('button', { name: /^Copy / });
      await user.click(copy);

      await waitFor(() => expect(errorToast).toHaveBeenCalledWith('Could not copy the vacancy'));
      expect(within(copy).getByRole('status')).toHaveTextContent(/^Copy$/);
    });
  });
});
