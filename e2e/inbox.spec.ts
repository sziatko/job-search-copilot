import type { Page } from '@playwright/test';
import { boxOf, expectRowHeight, expectSameBoxes, holdRequest } from './boxes';
import { expect, test } from './fixtures';
import { expectOneRow } from './phone';
import { seedCount, seedStatus } from './seed';

/** A vacancy's id as its row shows it: `#42`. */
const ID = /^#\d+$/;
/** The table's vacancy rows — the header row has no id. */
const rows = (page: Page) => page.getByRole('row').filter({ has: page.getByText(ID) });
const rowOf = (page: Page, id: string) =>
  rows(page).filter({ has: page.getByText(`#${id}`, { exact: true }) });
const showing = (n: number) => `Showing ${n} of ${n}`;
const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

const queued = seedCount((v) => seedStatus(v) === 'NEW' && v.fullText !== null);
const noText = seedCount((v) => seedStatus(v) === 'NEW' && v.fullText === null);
const filteredOut = seedCount((v) => seedStatus(v) === 'FILTERED_OUT');

test.describe('at 1440 px wide, while the queue loads', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a placeholder row is as high as a loaded one', async ({ page }) => {
    const release = await holdRequest(page, (url) => url.pathname === '/api/v1/vacancies');
    await page.goto('/inbox');
    const loaded = rows(page)
      .filter({ hasNot: page.getByRole('list', { name: 'Tags' }) })
      .first();
    await expectRowHeight(page, release, loaded);
  });

  test('the filters dialog keeps its height when the tags come', async ({ page }) => {
    const release = await holdRequest<unknown[]>(
      page,
      (url) => url.pathname === '/api/v1/tags',
      (tags) => tags.slice(0, 3),
    );
    await page.goto('/inbox');
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Filters' });
    const tags = dialog.getByRole('group', { name: 'Tags' });
    await expect(tags.getByTestId('skeleton-row')).toHaveCount(3);
    await expect(tags.getByText('Search tags')).toBeVisible();
    const { height } = await boxOf(dialog);

    release();
    await expect(tags.getByRole('checkbox')).toHaveCount(3);
    expectSameBoxes(
      [{ id: 'dialog', height }],
      [{ id: 'dialog', height: (await boxOf(dialog)).height }],
    );
  });
});

test('the three tabs, and ?tab=', async ({ page }) => {
  await page.goto('/inbox');
  await expect(tab(page, 'Queue')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(showing(queued))).toBeVisible();

  await tab(page, 'No text').click();
  await expect(page).toHaveURL(/\/inbox\?tab=no-text$/);
  await expect(page.getByText(showing(noText))).toBeVisible();

  await tab(page, 'Filtered out').click();
  await expect(page).toHaveURL(/\/inbox\?tab=filtered-out$/);
  await expect(page.getByText(showing(filteredOut))).toBeVisible();

  await tab(page, 'Queue').click();
  await expect(page).toHaveURL(/\/inbox$/);

  await page.goto('/inbox?tab=no-text');
  await expect(tab(page, 'No text')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(showing(noText))).toBeVisible();
});

test('a filter keeps to the tabs that offer it', async ({ page, db }) => {
  await page.goto('/inbox?tab=filtered-out');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await dialog.getByRole('checkbox', { name: 'Pass' }).check();
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  const skipped = await db.vacancy.count({
    where: { status: 'FILTERED_OUT', recommendation: 'SKIP' },
  });
  await expect(page.getByText(showing(skipped))).toBeVisible();
  await expect(page.getByRole('button', { name: 'Recommendation: Pass' })).toBeVisible();

  await tab(page, 'Queue').click();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByText(showing(queued))).toBeVisible();

  await page.goto('/inbox?to=2020-01-01');
  await expect(page.getByText('No vacancies match this filter.')).toBeVisible();
});

test('on a phone the tabs have a row of their own, over the toolbar', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/inbox?tab=filtered-out&minScore=10');
  const filters = page.getByRole('button', { name: 'Filters (1)', exact: true });
  await expectOneRow(page, filters);
  const tabs = await page.getByRole('group', { name: 'Inbox tab' }).boundingBox();
  const button = await filters.boundingBox();
  if (!tabs || !button) throw new Error('the toolbar is not on screen');
  expect(tabs.y + tabs.height).toBeLessThanOrEqual(button.y);

  await filters.click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await dialog.getByRole('combobox', { name: 'Sort by' }).selectOption('highestScore');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page).toHaveURL(/\?tab=filtered-out&minScore=10&sort=highestScore$/);
});

test('Filter out moves a queued row to Filtered out', async ({ page }) => {
  await page.goto('/inbox');
  const id = (await rows(page).getByText(ID).first().textContent())?.slice(1) ?? '';

  await rowOf(page, id).getByRole('button', { name: 'Filter out' }).click();
  await expect(page.getByText('Moved to Filtered out')).toBeVisible();
  await expect(rowOf(page, id)).toHaveCount(0);

  await tab(page, 'Filtered out').click();
  await expect(rowOf(page, id)).toBeVisible();
});

test('Back to queue returns an unanalysed filtered-out row', async ({ page }) => {
  await page.goto('/inbox?tab=filtered-out');
  const row = rows(page)
    .filter({ has: page.getByRole('button', { name: 'Back to queue' }) })
    .first();
  const id = (await row.getByText(ID).textContent())?.slice(1) ?? '';

  await row.getByRole('button', { name: 'Back to queue' }).click();
  await expect(page.getByText('Moved to New')).toBeVisible();
  await expect(rowOf(page, id)).toHaveCount(0);

  await tab(page, 'Queue').click();
  await expect(rowOf(page, id)).toBeVisible();
});

test("Mark not reviewed overrules the analyzer's SKIP from the table", async ({ page }) => {
  await page.goto('/inbox?tab=filtered-out');
  const row = rows(page)
    .filter({ has: page.getByRole('button', { name: 'Mark not reviewed' }) })
    .first();
  const id = (await row.getByText(ID).textContent())?.slice(1) ?? '';

  await row.getByRole('button', { name: 'Mark not reviewed' }).click();
  await expect(page.getByText('Moved to Not reviewed')).toBeVisible();
  await expect(rowOf(page, id)).toHaveCount(0);
});

test('each tab says so when it is empty', async ({ page, db }) => {
  await db.vacancy.deleteMany({ where: { status: { in: ['NEW', 'FILTERED_OUT'] } } });

  await page.goto('/inbox');
  await expect(page.getByText('Nothing is waiting for an analysis.')).toBeVisible();
  await tab(page, 'No text').click();
  await expect(page.getByText('Every vacancy in the queue has its posting text.')).toBeVisible();
  await tab(page, 'Filtered out').click();
  await expect(page.getByText('Nothing has been filtered out.')).toBeVisible();
});
