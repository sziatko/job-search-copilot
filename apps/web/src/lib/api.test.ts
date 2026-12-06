import { HttpResponse, http } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { router } from '@/router';
import { mswServer } from '@/test/msw/server';
import { API_BASE, apiFetch } from './api';

// Page tests build their own memory-history routers, so this file is the only cover for
// the 401 redirect, which reads the app's own `router`. Navigate through it, not
// `pushState`: the guard reads `router.state.matches`, and a bare `pushState` leaves them
// on the previous page for the files that run after this one (`isolate: false`).
afterEach(async () => {
  await router.navigate({ to: '/login' });
});

function stats401() {
  mswServer.use(http.get(`${API_BASE}/stats`, () => new HttpResponse(null, { status: 401 })));
}

describe('apiFetch', () => {
  it('sends a guarded page to /login on a 401, and still returns the response', async () => {
    await router.navigate({ to: '/applications' });
    stats401();

    const res = await apiFetch(`${API_BASE}/stats`);

    expect(res.status).toBe(401);
    await expect.poll(() => router.state.location.pathname).toBe('/login');
  });

  // A redirect to /login would end on /login too, so "still on /login" proves nothing:
  // the check is that no navigation starts.
  it.each(['/login', '/consent'] as const)(
    'does not redirect from %s (outside _app)',
    async (to) => {
      await router.navigate({ to });
      stats401();
      const navigate = vi.spyOn(router, 'navigate');

      try {
        await apiFetch(`${API_BASE}/stats`);
        expect(navigate).not.toHaveBeenCalled();
      } finally {
        navigate.mockRestore();
      }
    },
  );

  it('leaves other statuses alone', async () => {
    await router.navigate({ to: '/applications' });
    mswServer.use(http.get(`${API_BASE}/stats`, () => new HttpResponse(null, { status: 500 })));
    const navigate = vi.spyOn(router, 'navigate');

    try {
      await apiFetch(`${API_BASE}/stats`);
      expect(navigate).not.toHaveBeenCalled();
    } finally {
      navigate.mockRestore();
    }
  });
});
