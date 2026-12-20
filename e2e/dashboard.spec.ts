import { type PrismaClient, RECENT_STATUSES, SEED_VACANCIES } from '@job-search-copilot/core';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { reached, seedCount, seedStatus } from './seed';

/** Adds `count` pipeline moves, made now, to the seed's first vacancies, and reloads. */
async function addMoves(db: PrismaClient, page: Page, count: number) {
  const vacancies = await db.vacancy.findMany({ take: count, orderBy: { id: 'asc' } });
  await db.statusChange.createMany({
    data: vacancies.map((v) => ({ vacancyId: v.id, status: 'APPLIED', createdAt: new Date() })),
  });
  await page.reload();
}

/** The feed's statuses as the chips and the rows name them. */
const FEED_LABELS: Record<string, string> = {
  APPLIED: 'Applied',
  ACTION_NEEDED: 'Action needed',
  INTERVIEW: 'Interview',
  AWAITING: 'Awaiting',
  OFFER: 'Offer',
  REJECTED: 'Rejected',
  SAVED_FOR_LATER: 'Saved for later',
  DECLINED: 'Declined',
  UNAVAILABLE: 'Unavailable',
};

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('the tiles and the funnel count the seed', async ({ page }) => {
  const recommended = seedCount((v) => !!v.analysis && v.analysis.recommendation !== 'SKIP');
  const applied = seedCount((v) => reached(v, 'APPLIED'));
  const responded = seedCount((v) => reached(v, 'ACTION_NEEDED', 'INTERVIEW', 'AWAITING', 'OFFER'));
  const interview = seedCount((v) => reached(v, 'INTERVIEW', 'OFFER'));

  const tile = (label: string) =>
    page
      .getByTestId('kpi-tile')
      .filter({ has: page.getByText(label, { exact: true }) })
      .getByTestId('kpi-value');
  await expect(tile('Logged')).toHaveText(String(SEED_VACANCIES.length));
  await expect(tile('Awaiting analysis')).toHaveText(
    String(seedCount((v) => seedStatus(v) === 'NEW')),
  );
  await expect(tile('Awaiting triage')).toHaveText(
    String(seedCount((v) => seedStatus(v) === 'NOT_REVIEWED')),
  );
  await expect(tile('Recommended')).toHaveText(String(recommended));
  await expect(tile('Applications sent')).toHaveText(String(applied));
  await expect(tile('Interviews')).toHaveText(String(interview));

  const funnel = (label: string) =>
    page
      .getByTestId('funnel-row')
      .filter({ has: page.getByText(label, { exact: true }) })
      .getByTestId('funnel-value');
  await expect(funnel('Logged')).toHaveText(String(SEED_VACANCIES.length));
  await expect(funnel('Recommended')).toHaveText(String(recommended));
  await expect(funnel('Applied')).toHaveText(String(applied));
  await expect(funnel('Got a response')).toHaveText(String(responded));
  await expect(funnel('Interview')).toHaveText(String(interview));
});

test('a "Needs your review" link opens its vacancy', async ({ page }) => {
  const links = page.getByRole('list', { name: 'Needs your review' }).getByRole('link');
  await expect(links).toHaveCount(10); // the queue's size; the seed has more NOT_REVIEWED
  // Each link is named "Review <title>".
  const title = (await links.first().getAttribute('aria-label'))?.replace(/^Review /, '');

  await links.first().click();
  await expect(page).toHaveURL(/\/vacancies\/\d+$/);
  await expect(page.getByRole('heading', { level: 1, name: title ?? '' })).toBeVisible();
});

test('a Recent activity link opens its vacancy', async ({ page }) => {
  const items = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem');
  // A move `j` steps before its vacancy's last is `daysAgo + j` days old (`resetToSeed`);
  // the api's clock runs after the seed's, so exactly 2 days is out.
  const inside = SEED_VACANCIES.flatMap((v) =>
    v.moves.filter(
      (move, k) =>
        (RECENT_STATUSES as readonly string[]).includes(move.to) &&
        v.daysAgo + (v.moves.length - 1 - k) < 2,
    ),
  ).length;
  await expect(items).toHaveCount(inside);
  const link = items.first().getByRole('link');
  const title = await link.textContent();

  await link.click();
  await expect(page).toHaveURL(/\/vacancies\/\d+$/);
  await expect(page.getByRole('heading', { level: 1, name: title ?? '' })).toBeVisible();
});

test('Recent activity filters by a chip', async ({ page }) => {
  const feed = page.getByRole('list', { name: 'Recent activity' });
  const rows = feed.getByRole('listitem');
  const chips = page.getByRole('group', { name: 'Filter by status' });
  // Counted as the feed above is: a move `j` steps before its vacancy's last is `daysAgo + j` old.
  const counts = new Map<string, number>();
  for (const v of SEED_VACANCIES) {
    v.moves.forEach((move, k) => {
      if (
        (RECENT_STATUSES as readonly string[]).includes(move.to) &&
        v.daysAgo + (v.moves.length - 1 - k) < 2
      ) {
        counts.set(move.to, (counts.get(move.to) ?? 0) + 1);
      }
    });
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const [status, count] = [...counts.entries()].sort((a, b) => a[1] - b[1])[0];
  const label = FEED_LABELS[status];

  await chips.getByRole('button', { name: `${label}: ${count}` }).click();
  await expect(rows).toHaveCount(count);
  for (const row of await rows.all()) await expect(row).toContainText(`· ${label}`);

  await chips.getByRole('button', { name: `All: ${total}` }).click();
  await expect(rows).toHaveCount(total);
});

test('Recent activity scrolls inside its card past 10 rows', async ({ db, page }) => {
  const feed = page.getByRole('list', { name: 'Recent activity' });
  const items = feed.getByRole('listitem');
  const heights = async () => ({
    feed: (await feed.boundingBox())?.height,
    page: await page.evaluate(() => document.documentElement.scrollHeight),
  });
  await expect(feed).toBeVisible();
  const seeded = await heights();

  await addMoves(db, page, 15);
  await expect(feed).toBeVisible();
  const after15 = await heights();
  expect(after15.feed).toBe(seeded.feed);
  expect(await feed.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  const count = await items.count();
  await items.first().getByRole('link').focus();
  for (let i = 1; i < count; i += 1) await page.keyboard.press('Tab');
  await expect(items.last().getByRole('link')).toBeFocused();
  expect(await feed.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await addMoves(db, page, 5);
  await expect(feed).toBeVisible();
  expect((await heights()).page).toBe(after15.page);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('Recent activity stops at 10 rows on a phone', async ({ db, page }) => {
    const feed = page.getByRole('list', { name: 'Recent activity' });
    await addMoves(db, page, 15);
    await expect(feed).toBeVisible();

    expect((await feed.boundingBox())?.height).toBeLessThanOrEqual(620); // h-155, 10 rows
    expect(await feed.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  });
});
