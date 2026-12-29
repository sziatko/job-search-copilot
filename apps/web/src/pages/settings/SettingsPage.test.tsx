import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import { AUTH_URL } from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';
import { renderAt } from '@/test/renderAt';

/** The api-key plugin's endpoints over one in-memory list, as the API answers them. */
function apiKeyHandlers() {
  const keys: {
    id: string;
    name: string;
    start: string;
    createdAt: string;
    lastRequest: string | null;
  }[] = [
    {
      id: 'k1',
      name: 'n8n',
      start: 'jsc_Ab',
      // Midday UTC: the same calendar day in any test machine's timezone.
      createdAt: '2026-09-01T12:00:00.000Z',
      lastRequest: '2026-09-02T12:00:00.000Z',
    },
  ];
  return [
    http.get(`${AUTH_URL}/passkey/list-user-passkeys`, () => HttpResponse.json([])),
    http.get(`${AUTH_URL}/oauth2/get-consents`, () => HttpResponse.json([])),
    http.get(`${AUTH_URL}/api-key/list`, () =>
      HttpResponse.json({ apiKeys: keys, total: keys.length }),
    ),
    http.post(`${AUTH_URL}/api-key/create`, async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      const created = {
        id: 'k2',
        name,
        start: 'jsc_Cd',
        createdAt: '2026-09-03T00:00:00.000Z',
        lastRequest: null,
      };
      keys.push(created);
      return HttpResponse.json({ ...created, key: 'jsc_Cd-made-up-secret' });
    }),
    http.post(`${AUTH_URL}/api-key/delete`, async ({ request }) => {
      const { keyId } = (await request.json()) as { keyId: string };
      keys.splice(
        keys.findIndex((k) => k.id === keyId),
        1,
      );
      return HttpResponse.json({ success: true });
    }),
  ];
}

describe('/settings', () => {
  it('holds the three access cards', async () => {
    mswServer.use(...apiKeyHandlers());
    renderAt('/settings');

    for (const name of ['Passkeys', 'API keys', 'Connected apps']) {
      expect(await screen.findByRole('heading', { name })).toBeVisible();
    }
  });

  it('draws one placeholder row in each card while its list loads', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lists = ['passkey/list-user-passkeys', 'api-key/list', 'oauth2/get-consents'];
    mswServer.use(
      // Each falls through to the handlers below once released.
      ...lists.map((path) =>
        http.get(`${AUTH_URL}/${path}`, async () => {
          await held;
        }),
      ),
      ...consentHandlers(),
      ...apiKeyHandlers(),
    );
    renderAt('/settings');

    for (const name of ['Passkeys', 'API keys', 'Connected apps']) {
      const heading = await screen.findByRole('heading', { name });
      const card = within(heading.parentElement?.parentElement as HTMLElement);
      expect(card.getAllByTestId('skeleton-row')).toHaveLength(1);
      expect(card.getAllByText('Loading…')).toHaveLength(1);
    }
    release();
    expect(await screen.findByText('n8n')).toBeInTheDocument();
    expect(await screen.findByText('Claude')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('skeleton-row')).not.toBeInTheDocument());
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
  });
});

describe('/settings: API keys', () => {
  it('lists the keys: name, start, created, last used', async () => {
    mswServer.use(...apiKeyHandlers());
    renderAt('/settings');

    const row = (await screen.findByText('n8n')).closest('li') as HTMLElement;
    expect(row).toHaveTextContent('jsc_Ab…');
    expect(row).toHaveTextContent('created 01 Sept 2026');
    expect(row).toHaveTextContent('last used 02 Sept 2026');
  });

  it('creates a key, shows it once with Copy, and lists it', async () => {
    const user = userEvent.setup();
    mswServer.use(...apiKeyHandlers());
    renderAt('/settings');

    await user.type(await screen.findByLabelText('Key name'), 'Claude Desktop');
    await user.click(screen.getByRole('button', { name: 'Create a key' }));

    expect(await screen.findByText('jsc_Cd-made-up-secret')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await navigator.clipboard.readText()).toBe('jsc_Cd-made-up-secret');
    const row = (await screen.findByText('Claude Desktop')).closest('li') as HTMLElement;
    expect(row).toHaveTextContent('never used');
    expect(screen.getByLabelText('Key name')).toHaveValue('');
  });

  it('revokes a key', async () => {
    const user = userEvent.setup();
    mswServer.use(...apiKeyHandlers());
    renderAt('/settings');

    const row = (await screen.findByText('n8n')).closest('li') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText(/No API keys yet/)).toBeVisible();
  });
});

/** The oauth-provider's consent endpoints over one in-memory list; the client named by
 * its public endpoint. Put before `apiKeyHandlers()`: the first match wins. */
function consentHandlers() {
  let consents = [
    { id: 'c1', clientId: 'claude-1', scopes: ['openid'], createdAt: '2026-09-03T00:00:00.000Z' },
  ];
  return [
    http.get(`${AUTH_URL}/oauth2/get-consents`, () => HttpResponse.json(consents)),
    http.get(`${AUTH_URL}/oauth2/public-client`, () =>
      HttpResponse.json({ client_name: 'Claude' }),
    ),
    http.post(`${AUTH_URL}/oauth2/delete-consent`, async ({ request }) => {
      const { id } = (await request.json()) as { id: string };
      consents = consents.filter((c) => c.id !== id);
      return HttpResponse.json(null);
    }),
  ];
}

describe('/settings: connected apps', () => {
  it('lists each app by its name, and revokes one', async () => {
    const user = userEvent.setup();
    const failed = vi.spyOn(toast, 'error');
    mswServer.use(...consentHandlers(), ...apiKeyHandlers());
    renderAt('/settings');

    const row = (await screen.findByText('Claude')).closest('li') as HTMLElement;
    expect(row).toHaveTextContent(/connected/);
    await user.click(within(row).getByRole('button', { name: 'Revoke' }));
    expect(await screen.findByText(/No apps connected/)).toBeVisible();
    expect(failed).not.toHaveBeenCalled();
  });

  it('stops the moving background, and remembers it in this browser', async () => {
    mswServer.use(...apiKeyHandlers());
    const user = userEvent.setup();
    renderAt('/settings');
    const drifting = () => document.querySelectorAll('[class*="animate-drift"]').length;

    const box = await screen.findByRole('checkbox', { name: 'Moving background' });
    expect(box).toBeChecked();
    expect(drifting()).toBeGreaterThan(0);

    await user.click(box);
    expect(drifting()).toBe(0);
    expect(localStorage.getItem('jsc-background-motion')).toBe('off');

    await user.click(box);
    expect(drifting()).toBeGreaterThan(0);
    expect(localStorage.getItem('jsc-background-motion')).toBeNull();
  });
});
