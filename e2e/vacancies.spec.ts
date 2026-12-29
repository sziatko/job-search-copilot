import { SEED_VACANCIES } from '@job-search-copilot/core';
import type { Locator, Page } from '@playwright/test';
import { boxOf, expectRowHeight, holdRequest } from './boxes';
import { expect, test } from './fixtures';
import { expectOneRow } from './phone';
import { seedCount, seedStatus } from './seed';

/** A vacancy's id as its row shows it: `#42`. */
const ID = /^#\d+$/;
/** The table's vacancy rows — the header row has no id. */
const rows = (page: Page) => page.getByRole('row').filter({ has: page.getByText(ID) });
const rowOf = (page: Page, id: string) =>
  rows(page).filter({ has: page.getByText(`#${id}`, { exact: true }) });
const showing = (n: number, total = n) => `Showing ${n} of ${total}`;
const ofStatus = (status: string) => seedCount((v) => seedStatus(v) === status);

/** Sets these checkboxes of the filters' Status, and applies. */
async function filterByStatus(page: Page, statuses: Record<string, boolean>) {
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  for (const [name, checked] of Object.entries(statuses)) {
    await dialog.getByRole('checkbox', { name }).setChecked(checked);
  }
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
}

/** The first row of the table on screen: its id (no `#`) and its locator. */
async function firstRow(page: Page) {
  const id = (await rows(page).getByText(ID).first().textContent())?.slice(1) ?? '';
  return { id, row: rowOf(page, id) };
}

/** A row without tags: the shape a placeholder row has. */
const untagged = (scope: Locator) =>
  scope.filter({ hasNot: scope.page().getByRole('list', { name: 'Tags' }) }).first();

test.describe('at 1440 px wide, while the rows load', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a placeholder row is as high as a loaded one', async ({ page, db }) => {
    await page.goto('/vacancies');
    const id = (await untagged(rows(page)).getByText(ID).textContent())?.slice(1) ?? '';
    await db.comment.updateMany({
      where: { vacancyId: Number(id), source: 'ANALYZER' },
      data: { body: 'The team ships a billing service and asks for on-call. '.repeat(8) },
    });

    const release = await holdRequest(page, (url) => url.pathname === '/api/v1/vacancies');
    await page.reload();
    const row = rowOf(page, id);
    await expectRowHeight(page, release, row);
    await expect(row.getByRole('button', { name: 'Show more' })).toBeVisible();
  });

  test("the company's history dialog: a placeholder row is as high as a loaded one", async ({
    page,
  }) => {
    await page.goto('/vacancies');
    const release = await holdRequest(page, (url) => url.searchParams.has('sameCompanyAs'));
    await page
      .getByRole('button', { name: /other vacanc(y|ies) at/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog');
    const loaded = untagged(dialog.getByRole('row').filter({ has: page.getByText(ID) }));
    await expectRowHeight(dialog, release, loaded);
  });
});

test('the filters: the default chip, the modal, the URL, Back', async ({ page }) => {
  await page.goto('/vacancies');
  const chips = page.getByRole('list', { name: 'Filters in use' }).getByRole('listitem');
  const saved = ofStatus('SAVED_FOR_LATER');
  await expect(page.getByText(showing(ofStatus('NOT_REVIEWED')))).toBeVisible();
  await expect(chips).toHaveText(['Status: Not reviewed']);

  // The × shows on hover, its place kept.
  const remove = page.getByRole('button', { name: 'Remove filter Status' });
  await expect(remove).toHaveCSS('opacity', '0');
  const width = (await chips.first().boundingBox())?.width;
  await chips.first().hover();
  await expect(remove).toHaveCSS('opacity', '1');
  expect((await chips.first().boundingBox())?.width).toBe(width);

  await filterByStatus(page, { 'Not reviewed': false, 'Saved for later': true });
  await expect(page).toHaveURL(/\?status=SAVED_FOR_LATER$/);
  await expect(page.getByText(showing(saved))).toBeVisible();
  await expect(chips).toHaveText(['Status: Saved for later']);
  await expect(rows(page).getByText('Saved for later', { exact: true })).toHaveCount(saved);

  await remove.click();
  await expect(page).toHaveURL(/\?status=ALL$/);
  const context = ['NOT_REVIEWED', 'SAVED_FOR_LATER', 'DECLINED', 'UNAVAILABLE'];
  await expect(
    page.getByText(showing(seedCount((v) => context.includes(seedStatus(v))))),
  ).toBeVisible();
  await expect(chips).toHaveCount(0);

  // Not reviewed is the absent value.
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(page).toHaveURL(/\/vacancies$/);
  await expect(chips).toHaveText(['Status: Not reviewed']);
  await page.goBack();
  await expect(page).toHaveURL(/\?status=ALL$/);

  await page.goto('/vacancies?status=DECLINED');
  await expect(chips).toHaveText(['Status: Declined']);
  await expect(page.getByText(showing(ofStatus('DECLINED')))).toBeVisible();
});

test('a score range and a date, together, survive a reload', async ({ page, db }) => {
  await page.goto('/vacancies?sort=lowestScore');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await dialog.getByRole('group', { name: 'Score' }).getByLabel('From').fill('70');
  await dialog.getByRole('radio', { name: 'Custom range' }).check();
  await dialog.getByRole('group', { name: 'Added' }).getByLabel('From').fill('2020-01-01');
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();

  const count = await db.vacancy.count({
    where: { status: 'NOT_REVIEWED', matchScore: { gte: 70 } },
  });
  await expect(page).toHaveURL(/sort=lowestScore&minScore=70&from=2020-01-01$/);
  await expect(page.getByText(showing(count))).toBeVisible();
  await page.reload();
  await expect(page.getByText(showing(count))).toBeVisible();
  await expect(page.getByRole('button', { name: 'Added: from 01 Jan 2020' })).toBeVisible();
});

test('filters the table by a tag', async ({ page, db }) => {
  const { id } = await db.tag.findFirstOrThrow({ where: { name: 'Remote' } });
  const count = await db.vacancy.count({
    where: { status: 'NOT_REVIEWED', tags: { some: { tagId: id } } },
  });
  await page.goto('/vacancies');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  await dialog.getByRole('textbox', { name: 'Search tags' }).fill('emot');
  await dialog.getByRole('checkbox', { name: 'Remote' }).check();
  await dialog.getByRole('button', { name: 'Apply', exact: true }).click();

  await expect(page).toHaveURL(new RegExp(`\\?tag=${id}$`));
  await expect(page.getByText(showing(count))).toBeVisible();
  await expect(
    rows(page).filter({ has: page.getByRole('list', { name: 'Tags' }).getByText('Remote') }),
  ).toHaveCount(await rows(page).count());

  // The default status and the tags.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Filters (2)', exact: true })).toBeVisible();
});

test.describe('at 1440 px wide', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('all the filters stay on one row; the longest chip is cut, Filters does not move', async ({
    page,
    db,
  }) => {
    const filters = page.getByRole('button', { name: /^Filters/ });
    await page.goto('/vacancies?status=ALL');
    await expect(rows(page).first()).toBeVisible();
    const empty = await boxOf(filters);
    const table = await boxOf(page.getByRole('table'));

    const tags = await db.tag.findMany({ take: 3 });
    const search = [
      ...['NOT_REVIEWED', 'SAVED_FOR_LATER', 'DECLINED'].map((status) => `status=${status}`),
      ...['APPLY', 'APPLY_WITH_CAVEATS', 'SKIP'].map((rec) => `recommendation=${rec}`),
      ...tags.map(({ id }) => `tag=${id}`),
      'minScore=10&from=2020-01-01',
    ];
    await page.goto(`/vacancies?${search.join('&')}`);
    const chips = page.getByRole('list', { name: 'Filters in use' }).getByRole('listitem');
    await expect(chips).toHaveCount(5);
    await expect(rows(page).first()).toBeVisible();
    expect(await boxOf(filters)).toEqual(empty);
    expect((await boxOf(page.getByRole('table'))).y).toBe(table.y);

    const isCut = (name: RegExp) =>
      page.getByRole('button', { name }).evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(await isCut(/^Status: /)).toBe(true);
    expect(await isCut(/^Score: /)).toBe(false);

    // Beside an open sidebar in a smaller window there is no room: the number stands for them.
    await page.setViewportSize({ width: 900, height: 900 });
    await expect(page.getByRole('button', { name: 'Filters (5)', exact: true })).toBeVisible();
    await expect(chips.first()).toBeHidden();
    await expect(page.getByRole('button', { name: 'Reset' })).toBeVisible();
  });
});

test('focus goes to Filters when the window got too narrow for the chip that opened them', async ({
  page,
}) => {
  for (const button of ['Cancel', 'Apply']) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/vacancies');
    await page.getByRole('button', { name: 'Status: Not reviewed' }).click();
    await page.setViewportSize({ width: 768, height: 900 });
    await page.getByRole('dialog').getByRole('button', { name: button, exact: true }).click();
    await expect(page.getByRole('button', { name: 'Filters (1)', exact: true })).toBeFocused();
  }
});

test('on a phone: one toolbar row with the number of filters; the sort and Reset in the modal', async ({
  page,
}) => {
  const filters = (n: number) => page.getByRole('button', { name: `Filters (${n})`, exact: true });
  const dialog = page.getByRole('dialog', { name: 'Filters' });
  const sort = dialog.getByRole('combobox', { name: 'Sort by' });
  const reset = dialog.getByRole('button', { name: 'Reset' });
  const apply = dialog.getByRole('button', { name: 'Apply', exact: true });

  // A wide screen has both outside the modal.
  await page.goto('/vacancies?minScore=70');
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await expect(apply).toBeVisible();
  await expect(sort).toBeHidden();
  await expect(reset).toBeHidden();
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 390, height: 844 });
  await expectOneRow(page, filters(2));
  await expect(page.getByRole('list', { name: 'Filters in use' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Reset' })).toBeHidden();

  await filters(2).click();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await sort.selectOption({ label: 'Score, lowest first' });
  await reset.click();
  await apply.click();
  await expect(page).toHaveURL(/\/vacancies\?sort=lowestScore$/);
  await expect(filters(1)).toBeFocused();
  await expect(page.getByText(showing(ofStatus('NOT_REVIEWED')))).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\?minScore=70$/);
});

test('a header sorts the list, and its icon shows on hover', async ({ page, db }) => {
  await page.goto('/vacancies');
  const header = (name: string) => page.getByRole('columnheader', { name });
  const score = header('Score').getByRole('button');
  const firstBy = async (matchScore: 'asc' | 'desc') => {
    const where = { status: 'NOT_REVIEWED' as const };
    const { id } = await db.vacancy.findFirstOrThrow({
      where,
      orderBy: [{ matchScore }, { id: 'desc' }],
    });
    return `#${id}`;
  };
  const topId = rows(page).getByText(ID).first();
  await expect(header('Rec.')).toHaveAttribute('aria-sort', 'descending');

  await expect(score.locator('svg')).toHaveCSS('opacity', '0');
  await score.hover();
  await expect(score.locator('svg')).toHaveCSS('opacity', '1');

  await score.click();
  await expect(page).toHaveURL(/\?sort=highestScore$/);
  await expect(header('Score')).toHaveAttribute('aria-sort', 'descending');
  await expect(topId).toHaveText(await firstBy('desc'));

  await score.click();
  await expect(page).toHaveURL(/\?sort=lowestScore$/);
  await expect(topId).toHaveText(await firstBy('asc'));
  await score.click();
  await expect(page).toHaveURL(/\/vacancies$/);
  await expect(header('Rec.')).toHaveAttribute('aria-sort', 'descending');
});

test('a sortable header fits its column', async ({ page }) => {
  for (const path of ['/vacancies', '/inbox?tab=filtered-out', '/applications']) {
    await page.goto(path);
    const buttons = page.getByRole('columnheader').getByRole('button');
    await expect(buttons).not.toHaveCount(0);
    for (const button of await buttons.all()) {
      // The cell's content box, its padding left out.
      const spare = await button.evaluate((el) => {
        const cell = el.parentElement as HTMLElement;
        const { paddingLeft, paddingRight } = getComputedStyle(cell);
        const room =
          cell.getBoundingClientRect().width -
          Number.parseFloat(paddingLeft) -
          Number.parseFloat(paddingRight);
        return room - el.scrollWidth;
      });
      expect(spare, `${path}: ${await button.textContent()}`).toBeGreaterThanOrEqual(0);
    }
  }
});

test('infinite scroll past 100 rows, and a filter change scrolls back up', async ({ page, db }) => {
  // The seed's /vacancies context is under 100 rows: these push Not reviewed past it.
  const extra = 50;
  const { id: userId } = await db.user.findFirstOrThrow(); // the one signed in
  await db.vacancy.createMany({
    data: Array.from({ length: extra }, (_, i) => ({
      userId,
      company: 'Overflow Test Co',
      title: `Filler Engineer ${i + 1}`,
      applyUrl: `https://jobs.example.com/filler/${i + 1}`,
      status: 'NOT_REVIEWED' as const,
      matchScore: 60,
      recommendation: 'APPLY_WITH_CAVEATS' as const,
    })),
  });
  const total = ofStatus('NOT_REVIEWED') + extra;

  await page.goto('/vacancies');
  await expect(page.getByText(showing(100, total))).toBeVisible();
  const box = page.getByRole('region', { name: 'Vacancies' });
  await box.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(page.getByText(showing(total))).toBeVisible();
  await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await filterByStatus(page, { 'Not reviewed': false });
  await expect.poll(() => box.evaluate((el) => el.scrollTop)).toBe(0);
});

test('Save for later with a comment, and the comment shows on the vacancy page', async ({
  page,
}) => {
  const comment = 'Ask about the release cadence first.';
  await page.goto('/vacancies');
  const { id, row } = await firstRow(page);

  await row.getByRole('button', { name: 'Save for later' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Comment').fill(comment);
  await dialog.getByRole('button', { name: 'Save for later' }).click();
  await expect(page.getByText('Moved to Saved for later')).toBeVisible();
  await expect(rowOf(page, id)).toHaveCount(0);

  await page.goto(`/vacancies/${id}`);
  await expect(page.getByText(comment)).toBeVisible();
});

test('Decline: Cancel keeps the row, "Yes, decline" moves it', async ({ page }) => {
  await page.goto('/vacancies');
  const { id, row } = await firstRow(page);
  const dialog = page.getByRole('dialog', { name: 'Decline this vacancy?' });

  await row.getByRole('button', { name: 'Decline' }).click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toBeVisible();

  await row.getByRole('button', { name: 'Decline' }).click();
  await dialog.getByRole('button', { name: 'Yes, decline' }).click();
  await expect(page.getByText('Moved to Declined')).toBeVisible();
  await expect(rowOf(page, id)).toHaveCount(0);

  await page.goto('/vacancies?status=DECLINED');
  await expect(rowOf(page, id)).toBeVisible();
});

test('Mark unavailable', async ({ page }) => {
  await page.goto('/vacancies');
  const { id, row } = await firstRow(page);

  await row.getByRole('button', { name: 'Mark unavailable' }).click();
  await expect(page.getByText('Moved to Unavailable')).toBeVisible();
  await expect(rowOf(page, id)).toHaveCount(0);
});

test('Mark not reviewed', async ({ page }) => {
  await page.goto('/vacancies?status=SAVED_FOR_LATER');
  const { id, row } = await firstRow(page);

  await row.getByRole('button', { name: 'Mark not reviewed' }).click();
  await expect(page.getByText('Moved to Not reviewed')).toBeVisible();
  await expect(rowOf(page, id)).toHaveCount(0);

  await filterByStatus(page, { 'Saved for later': false, 'Not reviewed': true });
  await expect(rowOf(page, id)).toHaveCount(1);
});

test('the Apply dialog, and the vacancy shows in /applications', async ({ page }) => {
  await page.goto('/vacancies');
  const { id, row } = await firstRow(page);

  await row.getByRole('button', { name: 'Apply', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark as applied' });
  await dialog.getByLabel('Salary / rate').fill('72k EUR / year');
  await dialog.getByLabel('Used a tailored resume').check();
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByText('Application submitted!')).toBeVisible();
  await expect(rowOf(page, id)).toHaveCount(0);

  await page.goto('/applications');
  await expect(rowOf(page, id)).toBeVisible();
  await expect(rowOf(page, id).getByText('72k EUR / year')).toBeVisible();
});

test('a tag: created on a row, kept on a reload, reused on another, removed', async ({ page }) => {
  await page.goto('/vacancies');
  const { row } = await firstRow(page);
  const name = 'Waiting for a reply';
  const dialog = page.getByRole('dialog', { name: 'Add a tag' });
  const chip = page.getByRole('button', { name: `Remove tag ${name}` });

  await row.getByRole('button', { name: 'Add tag' }).click();
  await dialog.getByLabel('Tag name').fill(name);
  await dialog.getByRole('radio', { name: 'Amber' }).check();
  await dialog.getByRole('button', { name: `Create “${name}”` }).click();
  await expect(dialog).toBeHidden();
  await expect(row.getByRole('button', { name: `Remove tag ${name}` })).toBeVisible();

  await page.reload();
  await expect(chip).toHaveCount(1);

  await rows(page).nth(1).getByRole('button', { name: 'Add tag' }).click();
  await dialog.getByLabel('Tag name').fill('waiting');
  await dialog.getByRole('list', { name: 'Matching tags' }).getByRole('button', { name }).click();
  await expect(chip).toHaveCount(2);

  await chip.first().click();
  await expect(chip).toHaveCount(1);
  await page.reload();
  await expect(chip).toHaveCount(1);
});

test('Copy puts the vacancy on the clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/vacancies');
  const { id, row } = await firstRow(page);

  const copy = row.getByRole('button', { name: /^Copy / });
  await copy.click();
  await expect(copy.getByRole('status')).toHaveText('Copied');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('[Job Search Copilot]');
  expect(text).toContain(`ID: ${id}`);
});

test('the company-history modal marks the Current row and opens its details', async ({
  page,
  db,
}) => {
  await page.goto('/vacancies');
  const { id, row } = await firstRow(page);
  const { company } = await db.vacancy.findUniqueOrThrow({ where: { id: Number(id) } });
  const atCompany = SEED_VACANCIES.filter((v) => v.company === company).length;

  await row.getByRole('button', { name: `${atCompany - 1} other vacancies at ${company}` }).click();
  const dialog = page.getByRole('dialog', { name: `All vacancies at ${company}` });
  await expect(dialog.getByText(`${atCompany} vacancies, newest first`)).toBeVisible();
  const current = dialog
    .getByRole('row')
    .filter({ has: page.getByText('Current', { exact: true }) });
  await expect(current.getByText(ID)).toHaveText(`#${id}`);

  const [details] = await Promise.all([
    page.waitForEvent('popup'),
    current.getByRole('link', { name: 'Open vacancy details' }).click(),
  ]);
  await expect(details).toHaveURL(new RegExp(`/vacancies/${id}$`));
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
});

test('a long company history scrolls inside the dialog, which stays on screen', async ({
  page,
  db,
}) => {
  const company = 'Longlist Test Co';
  const count = 40;
  const { id: userId } = await db.user.findFirstOrThrow(); // the one signed in
  await db.vacancy.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      userId,
      company,
      title: `Longlist Engineer ${i + 1}`,
      applyUrl: `https://jobs.example.com/longlist/${i + 1}`,
      status: 'NOT_REVIEWED' as const,
      matchScore: 99, // the top of the list
      recommendation: 'APPLY' as const,
    })),
  });

  await page.goto('/vacancies');
  await page
    .getByRole('button', { name: `${count - 1} other vacancies at ${company}` })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: `All vacancies at ${company}` });
  await expect(dialog.getByText(`${count} vacancies, newest first`)).toBeVisible();
  await expect(dialog).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeInViewport();
});

test("a row's badges share one top", async ({ page }) => {
  await page.goto('/vacancies');
  const { row } = await firstRow(page);
  const cells = row.getByRole('cell');
  const badges = {
    score: cells.nth(2).locator('span').first(),
    recommendation: cells.nth(3).locator('span').first(),
    status: cells.nth(5).locator('span').first(),
    action: cells.nth(6).getByRole('button').first(),
  };
  const tops: Record<string, number> = {};
  for (const [name, badge] of Object.entries(badges)) {
    tops[name] = (await badge.boundingBox())?.y ?? Number.NaN;
  }
  expect(Math.abs(tops.recommendation - tops.score), JSON.stringify(tops)).toBeLessThan(0.5);
  expect(Math.abs(tops.status - tops.score), JSON.stringify(tops)).toBeLessThan(0.5);
  expect(Math.abs(tops.action - tops.score), JSON.stringify(tops)).toBeLessThan(0.5);
});

test('the meta buttons are one size', async ({ page }) => {
  await page.goto('/vacancies');
  // The seed's companies hold a handful of vacancies each, so the count has one digit.
  const row = rows(page)
    .filter({ has: page.getByRole('button', { name: /other vacanc/ }) })
    .first();
  const history = await row.getByRole('button', { name: /other vacanc/ }).boundingBox();
  const addTag = await row.getByRole('button', { name: 'Add tag' }).boundingBox();
  if (!history || !addTag) throw new Error('a meta button is not on screen');
  const sizes = JSON.stringify({ history, addTag });
  expect(Math.abs(history.height - addTag.height), sizes).toBeLessThanOrEqual(1);
  expect(Math.abs(history.width - addTag.width), sizes).toBeLessThanOrEqual(1);
});

for (const width of [1440, 390]) {
  test(`a row's small buttons are easy to hit and apart from each other, ${width} px wide`, async ({
    page,
    db,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/vacancies');
    const row = rows(page)
      .filter({ has: page.getByRole('button', { name: /other vacanc/ }) })
      .first();
    const vacancyId = Number((await row.getByText(ID).textContent())?.slice(1));
    const tags = await db.tag.findMany();
    await db.vacancyTag.deleteMany({ where: { vacancyId } });
    await db.vacancyTag.createMany({
      data: tags.map(({ id: tagId, userId }) => ({ vacancyId, tagId, userId })),
    });
    await page.reload();

    const tagged = rowOf(page, String(vacancyId));
    const removes = tagged.getByRole('button', { name: /^Remove tag/ });
    await expect(removes).toHaveCount(tags.length);
    const buttons = [
      tagged.getByRole('button', { name: /other vacanc/ }),
      tagged.getByRole('button', { name: 'Add tag' }),
      ...(await removes.all()),
    ];
    const boxes = await Promise.all(buttons.map(boxOf));
    for (const box of boxes) {
      expect(Math.min(box.width, box.height), JSON.stringify(box)).toBeGreaterThanOrEqual(24);
    }
    // The title is a link of its own, right above them.
    boxes.push(await boxOf(tagged.getByRole('link').first()));
    const overlaps = boxes.flatMap((a, i) =>
      boxes
        .slice(i + 1)
        .filter(
          (b) =>
            a.x < b.x + b.width &&
            b.x < a.x + a.width &&
            a.y < b.y + b.height &&
            b.y < a.y + a.height,
        )
        .map((b) => [a, b]),
    );
    expect(overlaps).toEqual([]);
  });
}
