import { type PrismaClient, RECENT_STATUSES, SEED_VACANCIES } from '@job-search-copilot/core';
import type { Locator, Page } from '@playwright/test';
import { type Box, boxOf, expectSameBoxes, holdRequest } from './boxes';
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
const FEED_LABELS: Record<(typeof RECENT_STATUSES)[number], string> = {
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

/** Matches a row's status tag, whatever the status. */
const STATUS_TEXT = new RegExp(`^(${Object.values(FEED_LABELS).join('|')})$`);

/**
 * The statuses of the seed's moves that the feed shows. A move `j` steps before its
 * vacancy's last is `daysAgo + j` days old (`resetToSeed`); the api's clock runs after the
 * seed's, so exactly 2 days is out.
 */
function feedStatuses() {
  return SEED_VACANCIES.flatMap((v) =>
    v.moves.flatMap((move, k) => {
      const status = RECENT_STATUSES.find((s) => s === move.to);
      return status && v.daysAgo + (v.moves.length - 1 - k) < 2 ? [status] : [];
    }),
  );
}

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
  const title = await links.first().textContent();

  await links.first().click();
  await expect(page).toHaveURL(/\/vacancies\/\d+$/);
  await expect(page.getByRole('heading', { level: 1, name: title ?? '' })).toBeVisible();
});

test('a Recent activity link opens its vacancy', async ({ page }) => {
  const items = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem');
  await expect(items).toHaveCount(feedStatuses().length);
  const link = items.first().getByRole('link');
  const title = await link.textContent();

  await link.click();
  await expect(page).toHaveURL(/\/vacancies\/\d+$/);
  await expect(page.getByRole('heading', { level: 1, name: title ?? '' })).toBeVisible();
});

test('a click anywhere on a Recent activity row opens its vacancy', async ({ page }) => {
  const row = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem').first();
  const title = await row.getByRole('link').textContent();
  const tag = await row.getByText(STATUS_TEXT).boundingBox();
  const box = await row.boundingBox();
  if (!tag || !box) throw new Error('The row or its tag has no box');

  await row.click({
    position: { x: tag.x + tag.width / 2 - box.x, y: tag.y + tag.height / 2 - box.y },
  });
  await expect(page).toHaveURL(/\/vacancies\/\d+$/);
  await expect(page.getByRole('heading', { level: 1, name: title ?? '' })).toBeVisible();
});

test('a click anywhere on a "Needs your review" row opens its vacancy', async ({ page }) => {
  const row = page.getByRole('list', { name: 'Needs your review' }).getByRole('listitem').first();
  const title = await row.getByRole('link').textContent();
  const score = await row.getByText(/^(\d+%|—)$/).boundingBox();
  const box = await row.boundingBox();
  if (!score || !box) throw new Error('The row or its score has no box');

  await row.click({
    position: { x: score.x + score.width / 2 - box.x, y: score.y + score.height / 2 - box.y },
  });
  await expect(page).toHaveURL(/\/vacancies\/\d+$/);
  await expect(page.getByRole('heading', { level: 1, name: title ?? '' })).toBeVisible();
});

test('on a desktop the time stands between the status and the arrow', async ({ page }) => {
  const row = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem').first();
  const captionTime = row.getByText(/^\s*· /);
  const time = ((await captionTime.textContent()) ?? '').replace(/^\s*·\s*/, '');
  const meta = row.getByText(time, { exact: true });

  await expect(captionTime).toBeHidden();
  await expect(meta).toBeVisible();
  const tag = await row.getByText(STATUS_TEXT).boundingBox();
  const metaBox = await meta.boundingBox();
  const arrow = await row.getByText('›').boundingBox();
  if (!tag || !metaBox || !arrow) throw new Error('A box is missing');
  expect(metaBox.x).toBeGreaterThanOrEqual(tag.x + tag.width);
  expect(metaBox.x + metaBox.width).toBeLessThanOrEqual(arrow.x);
});

test('the status tags line up whatever the time says', async ({ db, page }) => {
  await addMoves(db, page, 1); // "this minute", beside the seed's older moves
  const rows = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem');
  await expect(rows).toHaveCount(feedStatuses().length + 1);
  const times = new Set<string>();
  const lefts = new Set<number>();
  for (const row of await rows.all()) {
    const caption = await row.getByText(/^\s*· /).textContent();
    times.add((caption ?? '').replace(/^\s*·\s*/, ''));
    const tag = await row.getByText(STATUS_TEXT).boundingBox();
    if (!tag) throw new Error('A row has no tag');
    lefts.add(tag.x);
  }

  expect(times.size).toBeGreaterThan(1);
  expect([...lefts]).toHaveLength(1);
});

test('a row shows the focus ring on Tab', async ({ page }) => {
  const row = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem').first();
  const link = row.getByRole('link');
  const isFocused = () => link.evaluate((el) => el === document.activeElement);
  for (let i = 0; i < 100 && !(await isFocused()); i += 1) {
    await page.keyboard.press('Tab');
  }
  await expect(link).toBeFocused();
  await expect(row).toHaveCSS('outline-style', 'solid');
  await expect(row).toHaveCSS('outline-offset', '-2px');
});

for (const card of ['Recent activity', 'Needs your review']) {
  test(`the last "${card}" row shows a hover background inside the card's rounded corners`, async ({
    page,
  }) => {
    const list = page.getByRole('list', { name: card });
    const last = list.getByRole('listitem').last();
    const scrollBox = card === 'Recent activity' ? list : list.locator('..');
    await last.scrollIntoViewIfNeeded();
    const before = await last.evaluate((el) => getComputedStyle(el).backgroundColor);

    await last.hover();
    await expect(last).not.toHaveCSS('background-color', before);

    const style = await scrollBox.evaluate((el) => {
      const s = getComputedStyle(el);
      // The card: the nearest box above that rounds its corners.
      let card = el.parentElement;
      while (card && getComputedStyle(card).borderBottomLeftRadius === '0px') {
        card = card.parentElement;
      }
      if (!card) throw new Error('no rounded box above the list');
      const cardStyle = getComputedStyle(card);
      return {
        left: s.borderBottomLeftRadius,
        right: s.borderBottomRightRadius,
        card: cardStyle.borderBottomLeftRadius,
        overflowY: s.overflowY,
      };
    });
    expect(parseFloat(style.card)).toBeGreaterThan(0);
    expect(style.left).toBe(style.card);
    expect(style.right).toBe(style.card);
    expect(style.overflowY).not.toBe('visible');
  });
}

test('Recent activity filters by a chip', async ({ page }) => {
  const feed = page.getByRole('list', { name: 'Recent activity' });
  const rows = feed.getByRole('listitem');
  const chips = page.getByRole('group', { name: 'Filter by status' });
  const statuses = feedStatuses();
  const counts = new Map<(typeof RECENT_STATUSES)[number], number>();
  for (const s of statuses) counts.set(s, (counts.get(s) ?? 0) + 1);
  const total = statuses.length;
  const [status, count] = [...counts.entries()].sort((a, b) => a[1] - b[1])[0];
  const label = FEED_LABELS[status];

  await chips.getByRole('button', { name: `${label}: ${count}` }).click();
  await expect(rows).toHaveCount(count);
  for (const row of await rows.all()) {
    await expect(row.getByText(label, { exact: true })).toBeVisible();
  }

  await chips.getByRole('button', { name: `All: ${total}` }).click();
  await expect(rows).toHaveCount(total);
});

/** The step from one row's top to the next row's top, for each neighbouring pair. */
async function rowSteps(rows: Locator): Promise<number[]> {
  const tops: number[] = [];
  for (const row of await rows.all()) {
    const box = await row.boundingBox();
    if (!box) throw new Error('A row has no box');
    tops.push(box.y);
  }
  return tops.slice(1).map((top, i) => top - tops[i]);
}

test('Recent activity rows are 62 px apart', async ({ db, page }) => {
  const rows = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem');
  await addMoves(db, page, 12);
  await expect(rows.nth(10)).toBeAttached();

  const steps = await rowSteps(rows);
  expect(steps.length).toBeGreaterThanOrEqual(10);
  expect(new Set(steps)).toEqual(new Set([62]));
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

/** The boxes that must not move when the data comes, by test id. */
const BOXES = ['dashboard-tiles', 'funnel-card', 'review-card', 'activity-card'];

/**
 * Reloads the page with `/stats` held back, and compares each box's top and height while it
 * loads with the loaded page's. `cut` keeps that many items of both lists' real answers.
 */
async function expectNoMove(page: Page, cut?: number) {
  const release = await holdRequest<{ recent: unknown[] }>(
    page,
    (url) => url.pathname === '/api/v1/stats',
    (stats) => ({ ...stats, recent: stats.recent.slice(0, cut) }),
  );
  await page.route('**/api/v1/vacancies?*', async (route) => {
    const response = await route.fetch();
    const list = await response.json();
    await route.fulfill({ response, json: { ...list, items: list.items.slice(0, cut) } });
  });
  const measure = async () => {
    const boxes: Box[] = [];
    for (const id of BOXES) {
      const box = await boxOf(page.getByTestId(id));
      boxes.push({ id, top: box.y, height: box.height });
    }
    return boxes;
  };

  await page.reload();
  await expect(page.locator('[aria-busy="true"]')).toBeVisible();
  const loading = await measure();

  release();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
  expectSameBoxes(loading, await measure());
}

/** All ten rows of the review queue show without a scroll, in a card as high as the funnel's. */
async function expectQueueFits(page: Page) {
  const list = page.getByRole('list', { name: 'Needs your review' });
  await expect(list.getByRole('listitem')).toHaveCount(10);
  const cut = await list
    .locator('..')
    .evaluate((scrollBox) => scrollBox.scrollHeight - scrollBox.clientHeight);
  expect(cut).toBe(0);
  const review = await boxOf(page.getByTestId('review-card'));
  const funnel = await boxOf(page.getByTestId('funnel-card'));
  expect(review.height).toBe(funnel.height);
}

for (const width of [1440, 1100, 981]) {
  test.describe(`at ${width} px wide`, () => {
    test.use({ viewport: { width, height: 900 } });

    test('the review queue shows its ten rows, as high as the funnel', async ({ page }) => {
      await expectQueueFits(page);
    });

    test('the review queue shows its ten rows beside a shorter funnel', async ({ page }) => {
      await expect(page.getByTestId('fact-row').first()).toBeVisible();
      await page.addStyleTag({ content: '[data-testid="fact-row"] { display: none }' });
      await expectQueueFits(page);
    });

    test('nothing moves when the data comes', async ({ page }) => {
      await expectNoMove(page);
    });
  });
}

for (const width of [1440, 900, 390]) {
  test.describe(`at ${width} px wide`, () => {
    test.use({ viewport: { width, height: 900 } });

    test('with three rows in each list, nothing moves when the data comes', async ({ page }) => {
      await expectNoMove(page, 3);
      for (const name of ['Needs your review', 'Recent activity']) {
        await expect(page.getByRole('list', { name }).getByRole('listitem')).toHaveCount(3);
      }
    });
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('Recent activity stops at 10 rows on a phone', async ({ db, page }) => {
    const feed = page.getByRole('list', { name: 'Recent activity' });
    await addMoves(db, page, 15);
    await expect(feed).toBeVisible();

    expect((await feed.boundingBox())?.height).toBeLessThanOrEqual(620); // h-155, 10 rows
    expect(await feed.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  });

  test('a Recent activity row fits at 390 px', async ({ page }) => {
    const card = page.getByRole('list', { name: 'Recent activity' });
    const rows = card.getByRole('listitem');
    const first = rows.first();
    const cardBox = await card.boundingBox();
    const tag = await first.getByText(STATUS_TEXT).boundingBox();
    const arrow = await first.getByText('›').boundingBox();
    if (!cardBox || !tag || !arrow) throw new Error('A box is missing');

    for (const box of [tag, arrow]) {
      expect(box.x).toBeGreaterThanOrEqual(cardBox.x);
      expect(box.x + box.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
    }
    const steps = await rowSteps(rows);
    expect(steps.length).toBeGreaterThan(0);
    expect(new Set(steps)).toEqual(new Set([62]));
  });

  test('a long company name never hides the time on a phone', async ({ db, page }) => {
    const [vacancy] = await db.vacancy.findMany({ take: 1, orderBy: { id: 'asc' } });
    await db.vacancy.update({
      where: { id: vacancy.id },
      data: { company: 'Northwind Logistics Solutions International Group' },
    });
    await addMoves(db, page, 1); // that vacancy's move is the newest: the first row
    const first = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem').first();
    await expect(first).toContainText('Northwind');
    const time = first.getByText(/^\s*· /);
    const caption = time.locator('..');

    expect((await first.boundingBox())?.height).toBeLessThanOrEqual(62); // the caption stays one line
    const [timeBox, captionBox] = [await time.boundingBox(), await caption.boundingBox()];
    expect(timeBox && captionBox).toBeTruthy();
    if (!timeBox || !captionBox) return;
    expect(timeBox.width).toBeGreaterThan(0);
    expect(timeBox.x + timeBox.width).toBeLessThanOrEqual(captionBox.x + captionBox.width + 0.5);
  });

  test('on a phone the time moves into the caption', async ({ page }) => {
    const first = page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem').first();
    const captionTime = first.getByText(/^\s*· /);
    const time = ((await captionTime.textContent()) ?? '').replace(/^\s*·\s*/, '');

    await expect(captionTime).toBeVisible();
    expect(time).not.toBe('');
    await expect(first.getByText(time, { exact: true })).toBeHidden();
  });
});
