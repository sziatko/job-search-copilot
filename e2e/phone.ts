import { expect, type Locator, type Page } from '@playwright/test';

/** A list page's toolbar on a phone: the count, Search and Filters side by side on the screen.
 * Measured again until it holds: the page's top moves for a moment after a resize. */
export async function expectOneRow(page: Page, filters: Locator) {
  const items = [
    page.getByText(/^Showing \d+ of \d+$/),
    page.getByRole('button', { name: 'Search', exact: true }),
    filters,
  ];
  for (const item of items) await expect(item).toBeInViewport({ ratio: 1 });
  await expect(async () => {
    const middles: number[] = [];
    for (const item of items) {
      const box = await item.boundingBox();
      if (!box) throw new Error('a toolbar item is not on screen');
      middles.push(box.y + box.height / 2);
    }
    expect(Math.max(...middles) - Math.min(...middles), String(middles)).toBeLessThan(2);
  }).toPass({ timeout: 5_000 });
}
