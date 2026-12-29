import { PIPELINE_STATUSES, type PrismaClient } from '@job-search-copilot/core';
import type { Page } from '@playwright/test';
import { boxOf, expectRowHeight, expectSameBoxes, holdRequest } from './boxes';
import { expect, test } from './fixtures';
import { expectOneRow } from './phone';
import { reached, seedCount, seedOpen, seedStatus, seedTimedOut } from './seed';

/** A vacancy's id as its row shows it: `#42`. */
const ID = /^#\d+$/;
/** The table's vacancy rows — the header row has no id. */
const rows = (page: Page) => page.getByRole('row').filter({ has: page.getByText(ID) });
const rowOf = (page: Page, id: number) =>
  rows(page).filter({ has: page.getByText(`#${id}`, { exact: true }) });
const showing = (n: number) => `Showing ${n} of ${n}`;
/** A KPI tile: a button named "<label>: <count>". */
const tile = (page: Page, label: string, count: number) =>
  page.getByRole('button', { name: `${label}: ${count}`, exact: true });
const chips = (page: Page) =>
  page.getByRole('list', { name: 'Filters in use' }).getByRole('listitem');
/** The ⏳ mark's bubble. */
const timeoutMark = /days since last update$/;

const ofStatus = (status: string) => seedCount((v) => seedStatus(v) === status);
const pipeline = seedCount((v) => (PIPELINE_STATUSES as readonly string[]).includes(seedStatus(v)));
const timedOut = seedCount(seedTimedOut);
const active = seedCount((v) => seedOpen(v) && !seedTimedOut(v));

/** An APPLIED row moved in the last 30 days, no tailored CV or letter — near the top of the
 * list, and only ever APPLIED. */
const pickActiveApplied = (db: PrismaClient) =>
  db.vacancy.findFirstOrThrow({
    where: {
      status: 'APPLIED',
      usedTailoredResume: false,
      sentCoverLetter: false,
      statusChangedAt: { gte: new Date(Date.now() - 30 * 86_400_000) },
    },
    orderBy: { id: 'asc' },
  });

test.describe('at 1440 px wide, while the rows load', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a placeholder row is as high as a loaded one', async ({ page }) => {
    const release = await holdRequest(page, (url) => url.pathname === '/api/v1/applications');
    await page.goto('/applications');
    const newest = rows(page).first();
    await expectRowHeight(page, release, newest);
    await expect(newest.getByRole('button', { name: 'Show more' })).toBeVisible();
  });
});

for (const width of [1440, 390]) {
  test.describe(`at ${width} px wide, while the numbers load`, () => {
    test.use({ viewport: { width, height: 900 } });

    test('the table keeps its top when they come', async ({ page }) => {
      const release = await holdRequest<{ pipeline: { byStatus: Record<string, number> } }>(
        page,
        (url) => url.pathname === '/api/v1/stats',
        ({ pipeline, ...stats }) => ({
          ...stats,
          pipeline: { ...pipeline, byStatus: { ...pipeline.byStatus, OFFER: 0 } },
        }),
      );
      await page.goto('/applications');
      const region = page.getByRole('region', { name: 'Applications' });
      await expect(rows(page).first()).toBeVisible();
      await expect(page.getByTestId('kpi-tile')).toHaveCount(8);
      const top = (await boxOf(region)).y;

      release();
      await expect(tile(page, 'Total', pipeline)).toBeVisible();
      await expect(page.getByTestId('kpi-tile')).toHaveCount(8);
      expectSameBoxes([{ id: 'table', top }], [{ id: 'table', top: (await boxOf(region)).y }]);
    });
  });
}

test('the tiles filter the table: pressed, and kept in the URL', async ({ page }) => {
  await page.goto('/applications');
  const total = tile(page, 'Total', pipeline);
  await expect(total).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(showing(pipeline))).toBeVisible();

  const timeout = tile(page, 'Timeout', timedOut);
  await timeout.click();
  await expect(page).toHaveURL(/\?status=TIMEOUT$/);
  await expect(timeout).toHaveAttribute('aria-pressed', 'true');
  await expect(total).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText(showing(timedOut))).toBeVisible();
  await expect(chips(page)).toHaveText(['Status: Timeout']);
  // Every row on screen carries the hourglass.
  await expect(rows(page).getByText(timeoutMark)).toHaveCount(await rows(page).count());

  const rejected = tile(page, 'Rejected', ofStatus('REJECTED'));
  await rejected.click();
  await expect(page).toHaveURL(/\?status=REJECTED$/);
  await expect(rejected).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(showing(ofStatus('REJECTED')))).toBeVisible();

  await total.click();
  await expect(page).toHaveURL(/\/applications$/);
  await expect(total).toHaveAttribute('aria-pressed', 'true');

  await page.goto('/applications?status=OFFER');
  await expect(tile(page, 'Offer', ofStatus('OFFER'))).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(showing(ofStatus('OFFER')))).toBeVisible();
});

test('the Status filter: Active goes alone, two statuses press no tile', async ({ page }) => {
  await page.goto('/applications');
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  const box = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
  const openFilters = () => page.getByRole('button', { name: 'Filters', exact: true }).click();
  const apply = () => dialog.getByRole('button', { name: 'Apply', exact: true }).click();

  await openFilters();
  await box('Awaiting').check();
  await box('Active').check();
  await expect(box('Awaiting')).not.toBeChecked();
  await apply();
  await expect(page).toHaveURL(/\?status=ACTIVE$/);
  await expect(page.getByText(showing(active))).toBeVisible();
  await expect(tile(page, 'Active', active)).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page).getByText(timeoutMark)).toHaveCount(0);

  await openFilters();
  await box('Awaiting').check();
  await expect(box('Active')).not.toBeChecked();
  await apply();
  await expect(page).toHaveURL(/\?status=AWAITING$/);
  await expect(page.getByText(showing(ofStatus('AWAITING')))).toBeVisible();
  const selects = rows(page).getByRole('combobox', { name: 'Status' });
  await expect(selects).toHaveCount(ofStatus('AWAITING'));
  for (const select of await selects.all()) await expect(select).toHaveValue('AWAITING');

  await openFilters();
  await box('Offer').check();
  await apply();
  await expect(chips(page)).toHaveText(['Status: Awaiting, Offer']);
  await expect(page.getByText(showing(ofStatus('AWAITING') + ofStatus('OFFER')))).toBeVisible();
  await expect(page.locator('[aria-pressed="true"]')).toHaveCount(0);
  await page.reload();
  await expect(chips(page)).toHaveText(['Status: Awaiting, Offer']);

  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page).toHaveURL(/\/applications$/);
});

test('Tab stays in the dialog when its first and last stops are hidden', async ({ page }) => {
  await page.goto('/applications');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  const boxes = dialog.getByRole('checkbox');
  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  await expect(boxes.first()).toHaveAccessibleName('Active');
  const second = await boxes.nth(1).elementHandle();
  await boxes.first().evaluate((el) => {
    if (el.parentElement) el.parentElement.style.display = 'none';
  });
  await dialog.getByRole('button', { name: 'Apply', exact: true }).evaluate((el) => {
    el.style.visibility = 'hidden';
  });
  const isFocused = () => second?.evaluate((el) => el === document.activeElement);

  // The dialog itself has the focus on open.
  await expect(dialog).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await isFocused()).toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect(cancel).toBeFocused();
});

test('a tile keeps the score filter, and an empty list says so on a phone', async ({
  page,
  db,
}) => {
  await page.goto('/applications?minScore=80');
  await tile(page, 'Rejected', ofStatus('REJECTED')).click();
  await expect(page).toHaveURL(/\?minScore=80&status=REJECTED$/);
  await expect(chips(page)).toHaveText(['Status: Rejected', 'Score: from 80']);
  const count = await db.vacancy.count({
    where: { status: 'REJECTED', matchScore: { gte: 80 } },
  });
  await expect(page.getByText(showing(count))).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/applications?to=2001-01-01');
  await expect(page.getByText('No applications match this filter.')).toBeInViewport({ ratio: 1 });
});

test('on a phone: a tile shows in the number on Filters, and the modal sorts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/applications');
  const filters = (name: string) => page.getByRole('button', { name, exact: true });
  await expectOneRow(page, filters('Filters'));
  await tile(page, 'Rejected', ofStatus('REJECTED')).click();
  await expectOneRow(page, filters('Filters (1)'));

  await filters('Filters (1)').click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await dialog
    .getByRole('combobox', { name: 'Sort by' })
    .selectOption({ label: 'Last change, oldest first' });
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page).toHaveURL(/\?status=REJECTED&sort=oldest$/);
});

test("a move to Awaiting, then Offer: the tiles and the dashboard's counts follow", async ({
  page,
  db,
}) => {
  const { id } = await pickActiveApplied(db);
  const responded = seedCount((v) => reached(v, 'ACTION_NEEDED', 'INTERVIEW', 'AWAITING', 'OFFER'));
  const interview = seedCount((v) => reached(v, 'INTERVIEW', 'OFFER'));

  await page.goto('/applications');
  const select = rowOf(page, id).getByRole('combobox', { name: 'Status' });
  await expect(select).toHaveValue('APPLIED');

  await select.selectOption({ label: 'Awaiting' });
  await expect(page.getByText('Moved to Awaiting')).toBeVisible();
  await expect(select).toHaveValue('AWAITING');
  await expect(tile(page, 'Awaiting', ofStatus('AWAITING') + 1)).toBeVisible();

  await select.selectOption({ label: 'Offer' });
  await expect(page.getByText('Moved to Offer')).toBeVisible();
  await expect(select).toHaveValue('OFFER');
  await expect(tile(page, 'Offer', ofStatus('OFFER') + 1)).toBeVisible();
  await expect(tile(page, 'Awaiting', ofStatus('AWAITING'))).toBeVisible();

  await page.goto('/');
  const kpi = (label: string) =>
    page
      .getByTestId('kpi-tile')
      .filter({ has: page.getByText(label, { exact: true }) })
      .getByTestId('kpi-value');
  const funnel = (label: string) =>
    page
      .getByTestId('funnel-row')
      .filter({ has: page.getByText(label, { exact: true }) })
      .getByTestId('funnel-value');
  await expect(kpi('Interviews')).toHaveText(String(interview + 1));
  await expect(funnel('Got a response')).toHaveText(String(responded + 1));
  await expect(funnel('Interview')).toHaveText(String(interview + 1));
});

test('the Edit dialog updates salary, CV and comment', async ({ page, db }) => {
  const { id, title, company } = await pickActiveApplied(db);
  const comment = 'Sent the portfolio link as well.';
  await page.goto('/applications');
  const row = rowOf(page, id);
  await expect(row.getByText('— / —')).toBeVisible();

  await row.getByRole('button', { name: `Edit ${title} at ${company}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit application' });
  await dialog.getByLabel('Salary / rate').fill('77k EUR / year');
  await dialog.getByLabel('Used a tailored resume').check();
  await dialog.getByLabel('Add a comment').fill(comment);
  await dialog.getByRole('button', { name: 'OK' }).click();

  await expect(page.getByText('Application updated')).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect(row.getByText('77k EUR / year')).toBeVisible();
  await expect(row.getByText('✓ / —')).toBeVisible();
  await expect(row).toContainText(comment);
});

test('the Edit dialog records a sent cover letter', async ({ page, db }) => {
  const { id, title, company } = await pickActiveApplied(db);
  await page.goto('/applications');
  const row = rowOf(page, id);
  await expect(row.getByText('— / —')).toBeVisible();

  await row.getByRole('button', { name: `Edit ${title} at ${company}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit application' });
  await dialog.getByLabel('Sent a cover letter').check();
  await dialog.getByRole('button', { name: 'OK' }).click();

  await expect(dialog).toBeHidden();
  await expect(row.getByText('— / ✓')).toBeVisible();
});

/** /applications?status=TIMEOUT in a window that hides exactly `hidden` px of the table. */
async function openWithHidden(page: Page, hidden: number) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/applications?status=TIMEOUT');
  await expect(page.getByText(showing(timedOut))).toBeVisible();
  const box = page.getByRole('region', { name: 'Applications' });
  const spare = () => box.evaluate((el) => el.scrollHeight - el.clientHeight);
  await page.setViewportSize({ width: 1440, height: 900 + (await spare()) - hidden });
  await expect.poll(spare).toBe(hidden);
  return { box, spare, top: () => box.evaluate((el) => el.scrollTop) };
}

test('a table just taller than its box scrolls to its end under full-size tiles', async ({
  page,
}) => {
  // Less than the compact tiles and top bar would give the box: compact, nothing would scroll.
  const { box, top } = await openWithHidden(page, 60);
  const pressed = tile(page, 'Timeout', timedOut);
  const { height } = await boxOf(pressed);

  await box.hover();
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 40);
  await expect.poll(top).toBe(60);
  expect((await boxOf(pressed)).height).toBe(height);
});

test('a longer table shrinks the tiles, and the top brings them back', async ({ page }) => {
  const { box, spare, top } = await openWithHidden(page, 300);
  const pressed = tile(page, 'Timeout', timedOut);
  const { height } = await boxOf(pressed);

  await box.hover();
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await boxOf(pressed)).height).toBeLessThan(height);
  await page.mouse.wheel(0, 300);
  await expect.poll(async () => (await spare()) - (await top())).toBe(0);
  expect(await top()).toBeGreaterThan(0);

  await page.mouse.wheel(0, -600);
  await expect.poll(async () => (await boxOf(pressed)).height).toBe(height);
});

test("the merged comment's Show more / Show less", async ({ page, db }) => {
  // An interview row: the analysis, the applying note and two rounds — past three lines.
  const { id } = await db.vacancy.findFirstOrThrow({
    where: { status: 'INTERVIEW' },
    orderBy: { id: 'asc' },
  });
  await page.goto('/applications?status=INTERVIEW');
  // The cell that holds the toggle, whichever way it reads.
  const cell = rowOf(page, id)
    .getByRole('cell')
    .filter({ has: page.getByRole('button', { name: /^Show (more|less)$/ }) });

  const more = cell.getByRole('button', { name: 'Show more' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const clamped = await cell.evaluate((el) => el.clientHeight);
  await more.click();
  const less = cell.getByRole('button', { name: 'Show less' });
  await expect(less).toHaveAttribute('aria-expanded', 'true');
  await expect(cell.getByRole('separator').first()).toBeVisible();
  expect(await cell.evaluate((el) => el.clientHeight)).toBeGreaterThan(clamped);

  await less.click();
  await expect(more).toBeVisible();
});

test('at 1440 px the tiles are one row with no gaps, and the selected one has the line', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/applications');
  const tiles = page.getByTestId('kpi-tile');
  await expect(page.getByRole('button', { name: /^Rejected: / })).toBeVisible(); // loaded
  const boxes = await Promise.all((await tiles.all()).map(boxOf));
  expect(new Set(boxes.map((box) => box.y)).size).toBe(1);
  for (const [i, box] of boxes.slice(1).entries()) {
    expect(Math.abs(box.x - (boxes[i].x + boxes[i].width))).toBeLessThan(0.5);
  }

  const lineOf = (name: RegExp) =>
    page.getByRole('button', { name }).evaluate((el) => getComputedStyle(el).borderBottomColor);
  const total = await lineOf(/^Total: /);
  expect(await lineOf(/^Offer: /)).not.toBe(total);
  await page.getByRole('button', { name: /^Offer: / }).click();
  await expect.poll(() => lineOf(/^Offer: /)).toBe(total);
});
