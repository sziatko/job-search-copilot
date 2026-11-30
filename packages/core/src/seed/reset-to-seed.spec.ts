import { VacancyStatus } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { createUser } from '../../tests/user';
import { ApplicationService } from '../applications/application.service';
import { createPrismaClient, getPrisma } from '../db/prisma-client';
import { OPEN_PIPELINE_STATUSES } from '../domain/status';
import { SEED_TAGS, SEED_VACANCIES } from './data';
import { resetToSeed } from './reset-to-seed';

const prisma = getPrisma();

let userId: string;
beforeEach(async () => {
  userId = await createUser();
});

async function counts() {
  const [byStatus, comments, changes, timedOut] = await Promise.all([
    prisma.vacancy.groupBy({
      by: ['status'],
      where: { userId },
      _count: true,
      orderBy: { status: 'asc' },
    }),
    prisma.comment.groupBy({
      by: ['source'],
      where: { vacancy: { userId } },
      _count: true,
      orderBy: { source: 'asc' },
    }),
    prisma.statusChange.count({ where: { vacancy: { userId } } }),
    new ApplicationService(prisma).list(userId, { state: 'timedOut' }),
  ]);
  return { byStatus, comments, changes, timedOut: timedOut.total };
}

describe('resetToSeed', () => {
  it("deletes the user's tags and leaves another user's", async () => {
    const other = await createUser();
    const tag = { name: 'Leftover', nameKey: 'leftover' };
    await prisma.tag.createMany({ data: [userId, other].map((id) => ({ ...tag, userId: id })) });

    await resetToSeed(prisma, userId);

    const seeded = await prisma.tag.findMany({ where: { userId }, select: { name: true } });
    expect(seeded.map((row) => row.name).sort()).toEqual(SEED_TAGS.map((t) => t.name).sort());
    expect(await prisma.tag.count({ where: { userId: other } })).toBe(1);
  }, 120_000);

  it('gives every colour a vacancy, as the seed says', async () => {
    await resetToSeed(prisma, userId);

    const tags = await prisma.tag.findMany({
      where: { userId },
      select: { tone: true, _count: { select: { vacancies: true } } },
    });
    expect(new Set(tags.map((tag) => tag.tone)).size).toBe(10);
    for (const tag of tags) expect(tag._count.vacancies).toBeGreaterThan(0);
    expect(await prisma.vacancyTag.count({ where: { userId } })).toBe(
      SEED_VACANCIES.flatMap((v) => v.tags).length,
    );
  }, 120_000);

  it("makes the user's data the seed, the same on a second run", async () => {
    await prisma.vacancy.create({
      data: {
        userId,
        company: 'Leftover Co',
        title: 'Dev',
        applyUrl: 'https://example.com/leftover',
      },
    });

    await resetToSeed(prisma, userId);
    const first = await counts();
    await resetToSeed(prisma, userId);

    expect(await counts()).toEqual(first);
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(SEED_VACANCIES.length);
    expect(SEED_VACANCIES.length).toBeGreaterThan(100);
    // Written after intake, by id (`saveTexts`): every seed text lands.
    expect(await prisma.vacancy.count({ where: { userId, fullText: { not: null } } })).toBe(
      SEED_VACANCIES.filter((v) => v.fullText).length,
    );
    expect(first.byStatus.map((row) => row.status)).toEqual(Object.values(VacancyStatus));
    expect(first.comments.map((row) => row.source)).toEqual(['ANALYZER', 'USER', 'AGENT']);
    // The dates are relative to now: the timeout rule finds exactly the seed's old rows.
    const open = OPEN_PIPELINE_STATUSES as readonly VacancyStatus[];
    expect(first.timedOut).toBe(
      SEED_VACANCIES.filter((v) => open.includes(v.moves.at(-1)?.to ?? 'NEW') && v.daysAgo > 30)
        .length,
    );
    // Each vacancy's date is its journal's last.
    const [{ stale }] = await prisma.$queryRaw<{ stale: number }[]>`
      SELECT count(*)::int AS stale FROM "Vacancy" v
      WHERE v."userId" = ${userId}
        AND v."statusChangedAt" <> (SELECT max("createdAt") FROM "StatusChange" s WHERE s."vacancyId" = v.id)`;
    expect(stale).toBe(0);
  }, 120_000);

  it('dates every vacancy from the `now` it is given', async () => {
    const now = new Date('2026-03-02T10:00:00Z');

    await resetToSeed(prisma, userId, now);

    // The newest seed vacancy moved `now`; nothing is dated after it.
    const { _max } = await prisma.vacancy.aggregate({
      where: { userId },
      _max: { createdAt: true, statusChangedAt: true, updatedAt: true },
    });
    expect(_max).toEqual({ createdAt: now, statusChangedAt: now, updatedAt: now });
  }, 120_000);

  it("leaves another user's vacancies alone", async () => {
    const other = await createUser();
    const kept = await prisma.vacancy.create({
      data: {
        userId: other,
        company: 'Kept Co',
        title: 'Dev',
        applyUrl: 'https://example.com/kept',
      },
    });

    await resetToSeed(prisma, userId);

    expect(await prisma.vacancy.findUnique({ where: { id: kept.id } })).toMatchObject({
      createdAt: kept.createdAt,
      statusChangedAt: kept.statusChangedAt,
    });
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(SEED_VACANCIES.length);
  }, 120_000);

  it('refuses a database whose name does not end in _e2e, _test or _demo', async () => {
    const url = new URL(process.env.DATABASE_URL as string);
    url.pathname = '/postgres';
    const other = createPrismaClient(url.toString());
    try {
      await expect(resetToSeed(other, userId)).rejects.toThrow('resetToSeed refuses "postgres"');
    } finally {
      await other.$disconnect();
    }
  });
});
