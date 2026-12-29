import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => localStorage.clear());

describe('useBackgroundMotion', () => {
  // The choice is read once, when the module loads: a fresh copy is a page load.
  async function loadMoves() {
    vi.resetModules();
    const { useBackgroundMotion } = await import('./backgroundMotion');
    return renderHook(() => useBackgroundMotion()).result.current;
  }

  it('moves until it is turned off, and stays off after a reload', async () => {
    expect(await loadMoves()).toBe(true);
    const { setBackgroundMotion } = await import('./backgroundMotion');
    setBackgroundMotion(false);
    expect(await loadMoves()).toBe(false);
  });
});
