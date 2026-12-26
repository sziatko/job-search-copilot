import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { createElement } from 'react';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import { routeTree } from '@/router';
import { AUTH_URL, buildHandlers, sessionHandler, statsHandler } from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderAt(path: string, client = newClient()) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router })));
  return router;
}

describe('sign-in', () => {
  it('sends a visitor with no session to /login, outside the shell', async () => {
    mswServer.use(sessionHandler(false));
    const router = renderAt('/vacancies');

    expect(await screen.findByRole('button', { name: /continue with google/i })).toBeVisible();
    expect(screen.getByRole('button', { name: /continue with linkedin/i })).toBeVisible();
    expect(screen.getByRole('button', { name: /sign in with a passkey/i })).toBeVisible();
    expect(router.state.location.pathname).toBe('/login');
    expect(screen.queryByRole('link', { name: /analyzed vacancies/i })).not.toBeInTheDocument();
  });

  it('starts a Google sign-in that comes back to the web, not to the API', async () => {
    let body: unknown;
    mswServer.use(
      http.post(`${AUTH_URL}/sign-in/social`, async ({ request }) => {
        body = await request.json();
        // `redirect: false`: jsdom cannot leave for Google.
        return HttpResponse.json({ url: 'https://accounts.google.com/o', redirect: false });
      }),
    );
    renderAt('/login');

    await userEvent.click(await screen.findByRole('button', { name: /continue with google/i }));
    await waitFor(() => expect(body).toBeDefined());
    expect(body).toMatchObject({
      provider: 'google',
      callbackURL: `${window.location.origin}/`,
      errorCallbackURL: `${window.location.origin}/login`,
    });
  });

  it("shows the error a failed social sign-in's callback came back with", async () => {
    renderAt('/login?error=unable_to_create_user');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign-in failed: unable to create user',
    );
  });

  it("keeps an MCP client's signed request in the URL, for sign-in to post back", async () => {
    const router = renderAt('/login?client_id=c1&ba_param=client_id&sig=s1');
    await screen.findByRole('button', { name: /sign in with a passkey/i });
    expect(router.state.location.search).toMatchObject({ client_id: 'c1', sig: 's1' });
  });

  /** The dashboard, its top bar's Sign out, and a count of the sign-out requests. */
  async function renderSignOut(response = () => HttpResponse.json({ success: true })) {
    const requests = { signOut: 0 };
    mswServer.use(
      ...buildHandlers([]),
      statsHandler(),
      http.post(`${AUTH_URL}/sign-out`, () => {
        requests.signOut += 1;
        return response();
      }),
    );
    const client = newClient();
    const router = renderAt('/', client);
    const banner = await screen.findByRole('banner');
    const button = within(banner).getByRole('button', { name: 'Sign out' });
    return { router, client, requests, button };
  }

  const confirmSignOut = () =>
    userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }));

  it('asks before it signs out', async () => {
    const { requests, button } = await renderSignOut();

    await userEvent.click(button);
    const dialog = screen.getByRole('dialog', { name: 'Sign out?' });
    expect(within(dialog).getByText('You will need to sign in again.')).toBeVisible();
    expect(requests.signOut).toBe(0);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(requests.signOut).toBe(0);
  });

  it('signs out, lands on /login and keeps no cached data', async () => {
    const { router, client, requests, button } = await renderSignOut();
    const cached = () =>
      client
        .getQueryCache()
        .getAll()
        .filter((query) => query.state.data !== undefined);
    await waitFor(() => expect(cached()).not.toHaveLength(0));

    await userEvent.click(button);
    await confirmSignOut();
    expect(await screen.findByRole('button', { name: /continue with google/i })).toBeVisible();
    expect(requests.signOut).toBe(1);
    expect(router.state.location.pathname).toBe('/login');
    expect(cached()).toHaveLength(0);
  });

  it.each([
    {
      failure: 'the API answers with an error',
      response: () => HttpResponse.json({ message: 'Made-up failure' }, { status: 500 }),
    },
    { failure: 'the API cannot be reached', response: () => HttpResponse.error() },
  ])('stays on the page with a toast when $failure', async ({ response }) => {
    const toasted = vi.spyOn(toast, 'error');
    const { router, button } = await renderSignOut(response);

    await userEvent.click(button);
    await confirmSignOut();
    await waitFor(() => expect(toasted).toHaveBeenCalledWith('Could not sign out. Try again.'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    toasted.mockRestore();
  });
});

describe('the shell', () => {
  it('shows the signed-in user in the sidebar', async () => {
    mswServer.use(
      http.get(`${AUTH_URL}/get-session`, () =>
        HttpResponse.json({
          session: { id: 's1', userId: 'u1', token: 't', expiresAt: '2099-01-01T00:00:00.000Z' },
          user: { id: 'u1', email: 'jane@example.com', name: 'Jane Doe', emailVerified: true },
        }),
      ),
      ...buildHandlers([]),
    );
    renderAt('/profile');

    expect(await screen.findByText('Jane Doe')).toBeInTheDocument();
    expect(screen.getByText('JD')).toBeInTheDocument(); // the initials
  });
});

describe('passkeys on /settings', () => {
  it('lists the passkeys and removes one', async () => {
    let keys = [{ id: 'pk1', name: 'Laptop', createdAt: '2026-10-01T00:00:00.000Z' }];
    let deleted: unknown;
    mswServer.use(
      http.get(`${AUTH_URL}/passkey/list-user-passkeys`, () => HttpResponse.json(keys)),
      http.post(`${AUTH_URL}/passkey/delete-passkey`, async ({ request }) => {
        deleted = await request.json();
        keys = [];
        return HttpResponse.json({ status: true });
      }),
    );
    renderAt('/settings');

    expect(await screen.findByText('Laptop')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add a passkey/i })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name: /remove/i }));

    expect(await screen.findByText(/no passkeys yet/i)).toBeInTheDocument();
    expect(deleted).toEqual({ id: 'pk1' });
  });
});
