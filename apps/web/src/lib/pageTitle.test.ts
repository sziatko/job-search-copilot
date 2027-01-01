import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { usePageTitle } from './pageTitle';

describe('usePageTitle', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['Inbox', 'Inbox · Job Search Copilot'],
    [undefined, 'Job Search Copilot'],
    [null, 'The old title'],
  ])('with %s the tab reads "%s"', (title, expected) => {
    document.title = 'The old title';
    renderHook(() => usePageTitle(title));
    expect(document.title).toBe(expected);
  });

  it('marks the tab on the dev server', () => {
    vi.stubEnv('MODE', 'development');
    renderHook(() => usePageTitle('Inbox'));
    expect(document.title).toBe('DEV · Inbox · Job Search Copilot');
  });
});
