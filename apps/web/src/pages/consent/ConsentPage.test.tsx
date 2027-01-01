import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';
import { AUTH_URL, buildHandlers } from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';
import { renderAt } from '@/test/renderAt';

// What the API's /oauth2/authorize appends to the consent page: the client's request,
// the list of signed parameters (`ba_param`), the signature.
const SIGNED =
  'client_id=c1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&scope=openid+offline_access&exp=1&ba_param=client_id&ba_param=exp&ba_param=redirect_uri&ba_param=scope&sig=s1';
const PATH = `/consent?${SIGNED}`;

function renderConsent() {
  // `oauthProviderClient` reads the query from the real URL, the router from its history.
  window.history.replaceState(null, '', PATH);
  renderAt(PATH);
}

describe('/consent', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));

  const heading = (client: string) => ({ name: `${client} wants to use Job Search Copilot` });
  /** The bar that stands for the client's name. */
  const nameBar = () => within(screen.getByRole('heading')).queryByTestId('skeleton-bar');

  /** Keeps the client's name from coming until `release()`. */
  function holdName() {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    mswServer.use(
      http.get(`${AUTH_URL}/oauth2/public-client`, async () => {
        await held;
        return HttpResponse.json({ client_name: 'Claude' });
      }),
    );
    return () => release();
  }

  /** The body of the posted answer, `undefined` until one comes. */
  function recordConsent() {
    const posted: { body?: unknown } = {};
    mswServer.use(
      http.post(`${AUTH_URL}/oauth2/consent`, async ({ request }) => {
        posted.body = await request.json();
        // `redirect: false`: jsdom cannot leave for the client.
        return HttpResponse.json({ redirect: false, url: 'https://claude.ai/cb?code=x' });
      }),
    );
    return posted;
  }

  it('keeps the heading "An app" while the name loads, then names the client', async () => {
    const release = holdName();
    renderConsent();

    await screen.findByRole('heading', heading('An app'));
    expect(nameBar()).toBeInTheDocument();
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
    release();
    expect(await screen.findByRole('heading', heading('Claude'))).toBeVisible();
    expect(nameBar()).not.toBeInTheDocument();
  });

  it("takes the page's name off the tab", async () => {
    mswServer.use(
      ...buildHandlers([]),
      http.get(`${AUTH_URL}/oauth2/public-client`, () =>
        HttpResponse.json({ client_name: 'Claude' }),
      ),
    );
    const { router } = renderAt('/profile');
    await waitFor(() => expect(document.title).toBe('Profile & forms · Job Search Copilot'));

    await act(() => router.navigate({ to: '/consent' }));

    await waitFor(() => expect(document.title).toBe('Job Search Copilot'));
  });

  it.each([
    ['Allow', true],
    ['Deny', false],
  ])('%s posts the answer while the name still loads', async (button, accept) => {
    const release = holdName();
    const posted = recordConsent();
    renderConsent();

    await userEvent.click(await screen.findByRole('button', { name: button }));

    await waitFor(() => expect(posted.body).toEqual({ accept, oauth_query: SIGNED }));
    expect(nameBar()).toBeInTheDocument();
    release();
  });

  it.each([
    ['the request fails', () => new HttpResponse(null, { status: 500 })],
    ['the client has no name', () => HttpResponse.json({ client_name: '' })],
  ])('shows "An app" when %s', async (_, answer) => {
    mswServer.use(http.get(`${AUTH_URL}/oauth2/public-client`, answer));
    renderConsent();

    await waitFor(() => expect(nameBar()).not.toBeInTheDocument());
    expect(screen.getByRole('heading', heading('An app'))).toBeVisible();
  });

  it.each([
    ['Allow', true],
    ['Deny', false],
  ])(
    'names the client and its scopes; %s posts the answer with the signed request',
    async (button, accept) => {
      const posted = recordConsent();
      mswServer.use(
        http.get(`${AUTH_URL}/oauth2/public-client`, ({ request }) =>
          HttpResponse.json({
            client_id: new URL(request.url).searchParams.get('client_id'),
            client_name: 'Claude',
          }),
        ),
      );
      renderConsent();

      expect(
        await screen.findByRole('heading', { name: 'Claude wants to use Job Search Copilot' }),
      ).toBeVisible();
      expect(screen.getByText(/openid, offline_access/)).toBeVisible();
      expect(screen.getByText('Allow returns you to claude.ai.')).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: button }));

      await waitFor(() => expect(posted.body).toEqual({ accept, oauth_query: SIGNED }));
    },
  );
});
