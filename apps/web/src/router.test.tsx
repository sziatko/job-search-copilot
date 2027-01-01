import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { describe, expect, it } from 'vitest';
import { FILTERS_BUTTON, filterChipTexts } from './test/filters';
import {
  AUTH_URL,
  buildHandlers,
  fakeVacancy,
  sessionHandler,
  statsHandler,
} from './test/msw/handlers';
import { mswServer } from './test/msw/server';
import { renderAt } from './test/renderAt';

// `/` renders the dashboard, and the dashboard fires two queries (`/stats` and
// `/vacancies`). Every test that starts there registers handlers for both: with `onUnhandledRequest: 'error'`
// an unhandled request drops the page into its error branch, and the shell renders
// around it either way — so a test would stay green while asserting nothing about
// its route.
function renderIndex() {
  mswServer.use(...buildHandlers([]), statsHandler());
  return renderAt('/');
}

describe('router', () => {
  it('renders the shell navigation at the index route', async () => {
    // These links live in the shell's Sidebar, so on their own they say nothing
    // about which page is mounted — every route renders them.
    renderIndex();
    expect(await screen.findByRole('link', { name: /analyzed vacancies/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /application tracker/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^dashboard$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^inbox$/i })).toHaveAttribute('href', '/inbox');
    expect(screen.getByRole('link', { name: /^settings$/i })).toHaveAttribute('href', '/settings');
  });

  it('shows the brand logo in the sidebar', async () => {
    renderIndex();
    const sidebar = (await screen.findByRole('link', { name: /^dashboard$/i })).closest('aside');
    expect(sidebar).not.toBeNull();
    expect(
      within(sidebar as HTMLElement).getByRole('img', { name: 'Job Search Copilot' }),
    ).toBeInTheDocument();
  });

  async function expectNotFoundPage() {
    const heading = await screen.findByRole('heading', { level: 1, name: 'Page not found' });
    const main = screen.getByRole('main');
    expect(main).toContainElement(heading);
    expect(main).toHaveTextContent('There is nothing at this address.');
    expect(within(main).getByRole('img', { name: 'Job Search Copilot' })).toBeInTheDocument();
    expect(within(main).getByRole('link', { name: 'Go to the dashboard' })).toHaveAttribute(
      'href',
      '/',
    );
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Page not found · Job Search Copilot'));
  }

  it.each(['/nope', '/settings/nope', '/vacancies/1/nope'])(
    'shows a page with a way back at %s',
    async (path) => {
      document.title = '';
      renderAt(path);
      await expectNotFoundPage();
    },
  );

  it('shows the same page without a session', async () => {
    mswServer.use(sessionHandler(false));
    document.title = '';
    const { router } = renderAt('/nope');
    await expectNotFoundPage();
    expect(router.state.location.pathname).toBe('/nope');
  });

  it.each([
    ['/', 'Dashboard'],
    ['/inbox', 'Inbox'],
    ['/vacancies', 'Analyzed vacancies'],
    ['/applications', 'Application tracker'],
    ['/profile', 'Profile & forms'],
    ['/settings', 'Settings'],
  ])('names the browser tab on %s', async (path, page) => {
    document.title = '';
    mswServer.use(
      ...buildHandlers([]),
      statsHandler(),
      ...['passkey/list-user-passkeys', 'oauth2/get-consents'].map((list) =>
        http.get(`${AUTH_URL}/${list}`, () => HttpResponse.json([])),
      ),
      http.get(`${AUTH_URL}/api-key/list`, () => HttpResponse.json({ apiKeys: [], total: 0 })),
    );
    renderAt(path);
    await waitFor(() => expect(document.title).toBe(`${page} · Job Search Copilot`));
  });

  it('the tab follows the navigation', async () => {
    mswServer.use(
      ...buildHandlers([
        fakeVacancy({ id: 1, company: 'Acme', title: 'Data Engineer' }),
        fakeVacancy({ id: 2, company: 'Globex', title: 'Frontend Engineer' }),
      ]),
    );
    const { router } = renderAt('/inbox');
    const tab = (page: string) =>
      waitFor(() => expect(document.title).toBe(`${page} · Job Search Copilot`));
    const openVacancy = (id: string) => router.navigate({ to: '/vacancies/$id', params: { id } });
    await tab('Inbox');

    await act(() => openVacancy('1'));
    await tab('Data Engineer at Acme');
    await act(() => openVacancy('2'));
    await tab('Frontend Engineer at Globex');
    await act(() => router.navigate({ to: '/vacancies' }));
    await tab('Analyzed vacancies');

    // In the cache now. The page's and the shell's effects run in one commit, so wait for
    // the page first: a right title could show before a wrong one.
    await act(() => openVacancy('1'));
    await screen.findByRole('heading', { level: 1, name: 'Data Engineer' });
    await tab('Data Engineer at Acme');
  });

  it('renders the dashboard at the index route', async () => {
    renderIndex();
    expect(await screen.findByRole('heading', { name: /pipeline funnel/i })).toBeInTheDocument();
    expect(screen.queryByText(/failed to load/i)).not.toBeInTheDocument();
  });

  it.each([
    ['/vacancies?q=beta', 'vacancies', 'Acme'],
    // JSON-parsed by the router, so the number 2024: the old `q` schema had to coerce it.
    ['/applications?q=2024', 'applications', 'Beta Corp'],
  ])('ignores an old toolbar-search bookmark, %s', async (path, endpoint, company) => {
    // Search is a modal now, with no URL state: the page lists what it would without it.
    const asked: URLSearchParams[] = [];
    const onRequest = ({ request }: { request: Request }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith(`/${endpoint}`)) asked.push(url.searchParams);
    };
    mswServer.events.on('request:start', onRequest);
    try {
      mswServer.use(
        ...buildHandlers([
          fakeVacancy({ id: 1, company: 'Acme', status: 'NOT_REVIEWED' }),
          fakeVacancy({ id: 2, company: 'Beta Corp', status: 'APPLIED' }),
        ]),
        statsHandler(),
      );
      renderAt(path);

      // Neither row matches the old term, so a page still filtering on it lists nothing.
      expect(await screen.findByText(company)).toBeInTheDocument();
      expect(screen.queryByText(/something went wrong/i)).not.toBeInTheDocument();
      expect(screen.queryByPlaceholderText(/search company, role or #id/i)).not.toBeInTheDocument();
      expect(asked.length).toBeGreaterThan(0);
      expect(asked.every((query) => !query.has('search'))).toBe(true);
    } finally {
      mswServer.events.removeListener('request:start', onRequest);
    }
  });

  it.each([
    // Old links have one plain value.
    ['/vacancies?status=DECLINED', ['Status: Declined']],
    ['/vacancies?status=ALL', []],
    ['/vacancies?status=["DECLINED","UNAVAILABLE"]', ['Status: Declined, Unavailable']],
    ['/vacancies?status=BOGUS', ['Status: Not reviewed']],
    ['/vacancies?status=["DECLINED","BOGUS"]', ['Status: Not reviewed']],
    ['/vacancies?status=7&minScore=high&to=2026-02-30', ['Status: Not reviewed']],
    ['/applications?status=ACTIVE', ['Status: Active']],
    ['/applications?status=TIMEOUT', ['Status: Timeout']],
    ['/applications?status=OFFER', ['Status: Offer']],
    ['/applications?status=ALL', []],
    ['/applications?status=["APPLIED","OFFER"]', ['Status: Applied, Offer']],
    ['/applications?status=["APPLIED","ACTIVE"]', ['Status: Active']],
    ['/applications?status=BOGUS', []],
    // Not a status of the page.
    ['/applications?status=DECLINED&minScore=50', ['Score: from 50']],
  ])('reads the filters of %s', async (path, chips) => {
    mswServer.use(...buildHandlers([]), statsHandler());
    renderAt(path);
    await screen.findByRole('button', { name: FILTERS_BUTTON });
    expect(filterChipTexts()).toEqual(chips);
  });

  it('navigates from the index to /applications', async () => {
    mswServer.use(...buildHandlers([]), statsHandler());
    const user = userEvent.setup();
    renderAt('/');
    await user.click(await screen.findByRole('link', { name: /application tracker/i }));
    expect(
      await screen.findByRole('heading', { name: /application tracker/i }),
    ).toBeInTheDocument();
  });

  it('renders the page title with no subtitle', async () => {
    mswServer.use(...buildHandlers([]));
    renderAt('/vacancies');
    const title = await screen.findByRole('heading', { level: 1, name: 'Analyzed vacancies' });
    const header = screen.getByRole('banner');
    expect(header).toContainElement(title);
    expect(screen.queryByText(/review the analyzer's shortlist/i)).not.toBeInTheDocument();
  });

  it("compacts the header on any element's scroll, and restores it only at the top", async () => {
    mswServer.use(...buildHandlers([]));
    const { container } = renderAt('/vacancies');
    await screen.findByRole('heading', { level: 1, name: 'Analyzed vacancies' });
    // The shell's column carries the state; `data-compact` is the CSS hook.
    const compact = () => container.querySelector('[data-compact]');
    // Any scroll box, not only the window: scroll does not bubble, the shell
    // listens in the capture phase.
    const box = document.createElement('div');
    document.body.append(box);
    // Enough left to scroll under the compact header too.
    Object.defineProperty(box, 'scrollHeight', { value: 1000 });
    const scrollTo = (top: number) => {
      Object.defineProperty(box, 'scrollTop', { value: top, configurable: true });
      fireEvent.scroll(box);
    };

    scrollTo(30);
    expect(compact()).not.toBeNull();
    scrollTo(10); // inside the gap: stays compact
    expect(compact()).not.toBeNull();
    scrollTo(0);
    expect(compact()).toBeNull();
    box.remove();
  });

  it.each([
    // The box holds 1000px; `height` is how tall it is under the compact header.
    { left: 'nothing', height: 1088, compacted: false, endTop: 60 },
    { left: '24px', height: 976, compacted: false, endTop: 60 },
    { left: '25px', height: 975, compacted: true, endTop: 25 },
  ])(
    'with $left left to scroll under the compact header, compacts: $compacted',
    async ({ height, compacted, endTop }) => {
      mswServer.use(...buildHandlers([]));
      const { container } = renderAt('/vacancies');
      await screen.findByRole('heading', { level: 1, name: 'Analyzed vacancies' });
      const box = document.createElement('div');
      document.body.append(box);
      // As a browser lays it out: the compact header makes the box taller, and a position
      // past the new end is cut when the layout is read.
      let top = 60;
      Object.defineProperties(box, {
        scrollTop: {
          get: () => top,
          set: (value: number) => {
            top = value;
          },
        },
        scrollHeight: { value: 1000 },
        clientHeight: {
          get: () => {
            const current = document.querySelector('[data-compact]') ? height : 900;
            top = Math.min(top, Math.max(0, 1000 - current));
            return current;
          },
        },
      });

      fireEvent.scroll(box);

      expect(container.querySelector('[data-compact]') !== null).toBe(compacted);
      expect(box.scrollTop).toBe(endTop);
      box.remove();
    },
  );

  it.each([
    { path: '/', heading: 'Dashboard', text: '0% response rate' },
    { path: '/vacancies', heading: 'Analyzed vacancies', text: 'Acme' },
    // The page's own h1, inside main: the top bar has a second one.
    { path: '/vacancies/1', heading: 'Data Engineer', text: 'Acme' },
  ])(
    'has one main landmark on $path, and the top bar as banner outside it',
    async ({ path, heading, text }) => {
      mswServer.use(
        ...buildHandlers([fakeVacancy({ id: 1, company: 'Acme', title: 'Data Engineer' })]),
        statsHandler(),
      );
      renderAt(path);
      await screen.findByRole('heading', { level: 1, name: heading });
      // The loading skeleton is a View too: wait for the page's own content.
      const content = await screen.findAllByText(text);

      const mains = screen.getAllByRole('main');
      expect(mains).toHaveLength(1);
      const main = mains[0] as HTMLElement;
      for (const node of content) expect(main).toContainElement(node);
      expect(main).not.toContainElement(screen.getByRole('banner'));
    },
  );

  it('keeps one main landmark on /login', async () => {
    renderAt('/login');
    await screen.findByRole('heading', { name: /sign in/i });
    expect(screen.getAllByRole('main')).toHaveLength(1);
  });
});
