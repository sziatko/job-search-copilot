import { type PrismaClient, SEED_VACANCIES } from '@job-search-copilot/core';
import type { Page } from '@playwright/test';
import { type Box, boxOf, expectRowHeight, expectSameBoxes, holdRequest } from './boxes';
import { expect, test } from './fixtures';

type Where = NonNullable<Parameters<PrismaClient['vacancy']['findFirstOrThrow']>[0]>['where'];

/** The lowest-id vacancy that matches — a seed row picked by its shape, not a fixed id. */
const pick = async (db: PrismaClient, where: Where) =>
  db.vacancy.findFirstOrThrow({ where, orderBy: { id: 'asc' } });

const statusSelect = (page: Page) => page.getByRole('combobox', { name: 'Status' });
const timeline = (page: Page) => page.getByTestId('timeline-status');
/** The page's own heading — the shell's <h1> is the other one. */
const vacancyTitle = (page: Page, title: string) =>
  page.getByRole('heading', { level: 1, name: title, exact: true });
/** A vacancy's id as the page shows it: `#42`. */
const ID = /^#\d+$/;

/**
 * A typical vacancy, made of a seed one: analysed, no tags, two steps, one comment of one
 * line, a text long enough to be cut, and other vacancies at its company.
 */
async function typicalVacancy(db: PrismaClient) {
  const all = await db.vacancy.findMany({ orderBy: { id: 'asc' } });
  const vacancy = all.find(
    (v) =>
      v.status === 'NOT_REVIEWED' &&
      v.recommendation === 'APPLY' &&
      // The card lists the company's others, never a filtered-out one.
      all.some((o) => o.id !== v.id && o.company === v.company && o.status !== 'FILTERED_OUT'),
  );
  if (!vacancy) throw new Error('The seed has no such vacancy');
  const where = { vacancyId: vacancy.id };
  await db.vacancyTag.deleteMany({ where });
  await db.statusChange.deleteMany({ where });
  await db.statusChange.createMany({
    data: [
      { ...where, status: 'NEW', createdAt: new Date(Date.now() - 86_400_000) },
      { ...where, status: 'NOT_REVIEWED' },
    ],
  });
  await db.comment.deleteMany({ where });
  await db.comment.create({ data: { ...where, source: 'USER', body: 'Ask about on-call.' } });
  await db.vacancy.update({
    where: { id: vacancy.id },
    data: { fullText: 'The team builds a billing service for small shops.\n'.repeat(30) },
  });
  return vacancy;
}

test.describe('at 1440 px wide, while the page loads', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('the cards do not move when the vacancy comes', async ({ page, db }) => {
    const { id } = await typicalVacancy(db);
    const release = await holdRequest(
      page,
      (url) => url.pathname === `/api/v1/vacancies/${id}` || url.searchParams.has('sameCompanyAs'),
    );
    /** A card by its heading, loading (hidden from a screen reader) or loaded. */
    const card = (title: string | RegExp) =>
      page
        .getByRole('heading', { level: 2, name: title, exact: true, includeHidden: true })
        .locator('../..');
    const measure = async () => {
      const boxes: Box[] = [];
      for (const title of ['Status history', 'Description', 'Comments & history']) {
        const box = await boxOf(card(title));
        boxes.push({ id: title, top: box.y, height: box.height });
      }
      boxes.push({ id: 'Details', top: (await boxOf(card('Details'))).y });
      boxes.push({ id: 'last fact', top: (await boxOf(page.getByTestId('fact-row').last())).y });
      boxes.push({ id: 'others', top: (await boxOf(card(/^Other vacancies at/))).y });
      return boxes;
    };

    await page.goto(`/vacancies/${id}`);
    await expect(page.locator('[aria-busy="true"]').first()).toBeVisible();
    const loading = await measure();

    release();
    await expect(page.getByRole('button', { name: 'Show full description' })).toBeVisible();
    await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    expectSameBoxes(loading, await measure());
  });

  test('a placeholder row of the other vacancies is as high as a loaded one', async ({
    page,
    db,
  }) => {
    const { id } = await typicalVacancy(db);
    const release = await holdRequest(page, (url) => url.searchParams.has('sameCompanyAs'));
    await page.goto(`/vacancies/${id}`);
    const others = page.getByRole('region', { name: /^Other vacancies at/ });
    const loaded = others
      .getByRole('row')
      .filter({ has: page.getByText(ID) })
      .filter({ hasNot: page.getByRole('list', { name: 'Tags' }) })
      .first();
    await expectRowHeight(others, release, loaded);
  });
});

test('the header, and "Not analysed yet" for a vacancy with no analysis', async ({ page, db }) => {
  const analysed = await pick(db, { status: 'NOT_REVIEWED', recommendation: 'APPLY' });
  await page.goto(`/vacancies/${analysed.id}`);
  await expect(vacancyTitle(page, analysed.title)).toBeVisible();
  await expect(page.getByText(analysed.company, { exact: true })).toBeVisible();
  // The header's, and the Details card's.
  await expect(page.getByText(`#${analysed.id}`, { exact: true })).toHaveCount(2);
  await expect(page.getByText('Apply', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Not analysed yet')).toHaveCount(0);

  const fresh = await pick(db, { status: 'NEW', recommendation: null });
  await page.goto(`/vacancies/${fresh.id}`);
  await expect(vacancyTitle(page, fresh.title)).toBeVisible();
  await expect(page.getByText('Not analysed yet')).toBeVisible();
});

test('a plain status move, and the Status history timeline gains the step', async ({
  page,
  db,
}) => {
  const { id } = await pick(db, { status: 'NOT_REVIEWED' });
  await page.goto(`/vacancies/${id}`);
  await expect(timeline(page).first()).toBeVisible();
  const steps = await timeline(page).count();

  await statusSelect(page).selectOption({ label: 'Unavailable' });
  await expect(page.getByText('Moved to Unavailable')).toBeVisible();
  await expect(statusSelect(page)).toHaveValue('UNAVAILABLE');
  await expect(timeline(page)).toHaveCount(steps + 1);
  await expect(timeline(page).last()).toHaveText('Unavailable');
});

test('on a phone the keyboard reaches the status history and scrolls it', async ({ page, db }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { id } = await typicalVacancy(db);
  await db.statusChange.createMany({
    data: [
      { vacancyId: id, status: 'SAVED_FOR_LATER', createdAt: new Date(Date.now() + 1000) },
      { vacancyId: id, status: 'NOT_REVIEWED', createdAt: new Date(Date.now() + 2000) },
    ],
  });
  await page.goto(`/vacancies/${id}`);
  const history = page.getByRole('group', { name: 'Status history' });
  await expect(history).toBeVisible();

  await statusSelect(page).focus();
  await expect(async () => {
    await page.keyboard.press('Tab');
    await expect(history).toBeFocused({ timeout: 100 });
  }).toPass({ timeout: 5_000 });
  expect(await history.evaluate((el) => el.scrollLeft)).toBe(0);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => history.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
});

test('Save for later with a comment', async ({ page, db }) => {
  const comment = 'Check the on-call rota before applying.';
  const { id } = await pick(db, { status: 'NOT_REVIEWED' });
  await page.goto(`/vacancies/${id}`);

  await statusSelect(page).selectOption({ label: 'Saved for later' });
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Comment').fill(comment);
  await dialog.getByRole('button', { name: 'Save for later' }).click();
  await expect(page.getByText('Moved to Saved for later')).toBeVisible();
  await expect(statusSelect(page)).toHaveValue('SAVED_FOR_LATER');
  await expect(page.getByText(comment)).toBeVisible();
});

test('Decline: Cancel keeps the status, Decline moves it', async ({ page, db }) => {
  const { id } = await pick(db, { status: 'NOT_REVIEWED' });
  await page.goto(`/vacancies/${id}`);
  const dialog = page.getByRole('dialog', { name: 'Decline this vacancy?' });

  await statusSelect(page).selectOption({ label: 'Declined' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(statusSelect(page)).toHaveValue('NOT_REVIEWED');

  await statusSelect(page).selectOption({ label: 'Declined' });
  await dialog.getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByText('Moved to Declined')).toBeVisible();
  await expect(statusSelect(page)).toHaveValue('DECLINED');
});

test('Apply through the dialog turns the select into the pipeline one', async ({ page, db }) => {
  const { id } = await pick(db, { status: 'NOT_REVIEWED' });
  await page.goto(`/vacancies/${id}`);

  await statusSelect(page).selectOption({ label: 'Applied' });
  const dialog = page.getByRole('dialog', { name: 'Mark as applied' });
  await dialog.getByLabel('Salary / rate').fill('68k EUR / year');
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByText('Application submitted!')).toBeVisible();
  await expect(statusSelect(page)).toHaveValue('APPLIED');
  await expect(statusSelect(page).getByRole('option')).toHaveText([
    'Applied',
    'Action needed',
    'Interview',
    'Awaiting',
    'Offer',
    'Rejected',
  ]);
  await expect(page.getByText('68k EUR / year', { exact: true })).toBeVisible();
});

test("Apply from an analysed filtered-out vacancy overrules the analyzer's SKIP", async ({
  page,
  db,
}) => {
  const { id } = await pick(db, { status: 'FILTERED_OUT', recommendation: 'SKIP' });
  await page.goto(`/vacancies/${id}`);
  await expect(statusSelect(page)).toHaveValue('FILTERED_OUT');

  await statusSelect(page).selectOption({ label: 'Applied' });
  const dialog = page.getByRole('dialog', { name: 'Mark as applied' });
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(page.getByText('Application submitted!')).toBeVisible();
  await expect(statusSelect(page)).toHaveValue('APPLIED');
  await expect(statusSelect(page).getByRole('option')).toHaveText([
    'Applied',
    'Action needed',
    'Interview',
    'Awaiting',
    'Offer',
    'Rejected',
  ]);
  expect((await db.vacancy.findUniqueOrThrow({ where: { id } })).status).toBe('APPLIED');
});

test("an application's pipeline select moves it on", async ({ page, db }) => {
  const { id } = await pick(db, { status: 'APPLIED' });
  await page.goto(`/vacancies/${id}`);
  await expect(statusSelect(page)).toHaveValue('APPLIED');

  await statusSelect(page).selectOption({ label: 'Action needed' });
  await expect(page.getByText('Moved to Action needed')).toBeVisible();
  await expect(statusSelect(page)).toHaveValue('ACTION_NEEDED');
  await expect(timeline(page).last()).toHaveText('Action needed');
});

test('Show full description / Show less', async ({ page, db }) => {
  // The seed's postings fit the clamp; this one does not.
  const { id } = await pick(db, { status: 'NOT_REVIEWED' });
  const paragraph = 'We ship a design system used by every product team. ';
  await db.vacancy.update({
    where: { id },
    data: { fullText: Array.from({ length: 30 }, () => paragraph).join('\n') },
  });
  await page.goto(`/vacancies/${id}`);

  const more = page.getByRole('button', { name: 'Show full description' });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const text = page.getByText(paragraph.trim());
  const clamped = await text.evaluate((el) => el.clientHeight);
  // The text itself fades. A fade painted over it in the page's colour shows as a band on the glow.
  await expect(text).not.toHaveCSS('mask-image', 'none');
  await more.click();
  const less = page.getByRole('button', { name: 'Show less' });
  await expect(less).toHaveAttribute('aria-expanded', 'true');
  expect(await text.evaluate((el) => el.clientHeight)).toBeGreaterThan(clamped);
  await expect(text).toHaveCSS('mask-image', 'none');

  await less.click();
  await expect(more).toBeVisible();
});

test('Cyrillic text has a font of its own, not the system one', async ({ page, db }) => {
  const { id } = await pick(db, { status: 'NOT_REVIEWED' });
  await db.vacancy.update({ where: { id }, data: { title: 'Розробник React' } });
  await page.goto(`/vacancies/${id}`);
  await expect(page.getByRole('heading', { name: 'Розробник React' })).toBeVisible();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  await expect(async () => {
    const { root } = await cdp.send('DOM.getDocument');
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: 'main h1',
    });
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
    expect(fonts.map((font) => font.isCustomFont)).toEqual([true, true]);
  }).toPass({ timeout: 5_000 });
});

test('Add comment', async ({ page, db }) => {
  const body = 'Their stack moved to Vite last quarter.';
  const { id } = await pick(db, { status: 'NOT_REVIEWED' });
  await page.goto(`/vacancies/${id}`);

  const box = page.getByLabel('Add a comment');
  await box.fill(body);
  await page.getByRole('button', { name: 'Add comment' }).click();
  await expect(page.getByText('Comment added')).toBeVisible();
  const comment = page
    .getByRole('list', { name: 'Comments' })
    .getByRole('listitem')
    .filter({ hasText: body });
  await expect(comment).toContainText('You');
  await expect(box).toHaveValue('');
});

test("Other vacancies lists the company's others and opens one", async ({ page, db }) => {
  const { id, company } = await pick(db, { status: 'NOT_REVIEWED' });
  const others = SEED_VACANCIES.filter((v) => v.company === company).length - 1;
  expect(others).toBeGreaterThan(0);
  await page.goto(`/vacancies/${id}`);

  await expect(page.getByRole('heading', { name: `Other vacancies at ${company}` })).toBeVisible();
  await expect(page.getByText(`${others} vacancies`, { exact: true })).toBeVisible();
  // The page's one table; its header row has no id.
  const rows = page
    .getByRole('table')
    .getByRole('row')
    .filter({ has: page.getByText(ID) });
  await expect(rows).toHaveCount(others);
  await expect(rows.getByText(`#${id}`, { exact: true })).toHaveCount(0);

  const otherId = (await rows.first().getByText(ID).textContent())?.slice(1);
  await rows.first().getByRole('link', { name: 'Open vacancy details' }).click();
  await expect(page).toHaveURL(new RegExp(`/vacancies/${otherId}$`));
  await expect(page.getByText(`#${otherId}`, { exact: true })).toHaveCount(2);
});

test('"Vacancy not found" for an unknown id; Back goes to /vacancies', async ({ page }) => {
  await page.goto('/vacancies/999999');
  await expect(page.getByText('Vacancy not found.')).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/vacancies$/);
});

test('Back returns to the list the page was opened from', async ({ page }) => {
  await page.goto('/vacancies?status=DECLINED');
  await page.getByRole('link', { name: 'Open vacancy details' }).first().click();
  await expect(page).toHaveURL(/\/vacancies\/\d+$/);

  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/vacancies\?status=DECLINED$/);
});
