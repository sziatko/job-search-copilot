import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';

/** What of an element must not move: its top, its height, or both. */
export interface Box {
  id: string;
  top?: number;
  height?: number;
}

/**
 * Holds back the answer to every request whose URL `matches`, until the returned function
 * is called. `change` rewrites the api's real answer.
 */
export async function holdRequest<T>(
  page: Page,
  matches: (url: URL) => boolean,
  change?: (answer: T) => T,
) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(matches, async (route) => {
    await held;
    if (!change) return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: change(await response.json()) });
  });
  return release;
}

/** The box of `locator`, once the fonts it is laid out with have loaded. */
export async function boxOf(locator: Locator) {
  await locator.page().evaluate(() => document.fonts.ready);
  const box = await locator.boundingBox();
  if (!box) throw new Error(`${locator} has no box`);
  return box;
}

/** Fails on each top or height of `loading` that differs from `loaded`'s by over 1 px. */
export function expectSameBoxes(loading: Box[], loaded: Box[]) {
  const moved = loading.flatMap((before, i) => {
    const after = loaded[i];
    const differs = (['top', 'height'] as const).some((side) => {
      const [was, is] = [before[side], after[side]];
      return was !== undefined && is !== undefined && Math.abs(is - was) > 1;
    });
    return differs ? [{ id: before.id, loading: before, loaded: after }] : [];
  });
  expect(moved).toEqual([]);
}

/**
 * The table in `scope`, caught while it loads: three placeholder rows, and the first of them
 * as high as `loadedRow` once `release` lets the answer go.
 */
export async function expectRowHeight(
  scope: Page | Locator,
  release: () => void,
  loadedRow: Locator,
) {
  const busy = scope.locator('table[aria-busy="true"]');
  const placeholders = busy.locator('tbody tr');
  await expect(placeholders).toHaveCount(3);
  const { height } = await boxOf(placeholders.first());

  release();
  await expect(busy).toHaveCount(0);
  expectSameBoxes(
    [{ id: 'row', height }],
    [{ id: 'row', height: (await boxOf(loadedRow)).height }],
  );
}
