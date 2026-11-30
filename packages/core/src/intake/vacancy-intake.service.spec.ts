import { beforeEach, describe, expect, it } from 'vitest';
import { createUser } from '../../tests/user';
import { getPrisma } from '../db/prisma-client';
import { InvalidIntakeEntryError, InvalidTagsError } from '../domain/errors';
import { normalizeCompanyKey, normalizeTitleKey } from '../domain/identity';
import { TAGS_PER_VACANCY_MAX } from '../tags/tag.types';
import { VacancyService } from '../vacancies/vacancy.service';
import type { VacancyIntakeInput } from './vacancy-intake';
import { VacancyIntakeService } from './vacancy-intake.service';

/** Every call acts as this test's user (ADR-0038). */
let userId: string;
beforeEach(async () => {
  userId = await createUser();
});

// Integration tests against the real (test) Postgres — same rationale as
// vacancy.service.spec.ts.
const intake = new VacancyIntakeService();
const prisma = getPrisma();

/** Posting text long enough to be stored (MIN_TEXT_LENGTH). */
const text = (label: string) => `${label} `.padEnd(200, 'x');

const entry = (overrides: Partial<VacancyIntakeInput> = {}): VacancyIntakeInput => ({
  applyUrl: 'https://acme.com/jobs/1',
  company: 'Acme',
  title: 'Dev',
  ...overrides,
});

/** The vacancy's status journal, oldest first. */
async function journal(vacancyId: number) {
  const rows = await prisma.statusChange.findMany({
    where: { vacancyId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => row.status);
}

/** The names of the vacancy's tags, by name. */
async function tagsOf(vacancyId: number) {
  const links = await prisma.vacancyTag.findMany({
    where: { vacancyId },
    select: { tag: { select: { name: true } } },
    orderBy: { tag: { nameKey: 'asc' } },
  });
  return links.map((link) => link.tag.name);
}

describe('the match keys', () => {
  it.each([
    ['Acme Sp. z o.o.'],
    ['ACME sp. z o. o.'],
    ['Acme, Inc.'],
    ['Acme LLC'],
    ['Acme GmbH'],
    ['Acme B.V.'],
    ['Acme Co. Ltd'],
    ['  acme  '],
  ])('reduces %j to the bare name', (company) => {
    expect(normalizeCompanyKey(company)).toBe('acme');
  });

  it('keeps a name that is nothing but a suffix word', () => {
    expect(normalizeCompanyKey('Inc.')).toBe('inc');
  });

  it('collapses case, punctuation and whitespace in a title', () => {
    expect(normalizeTitleKey('Senior  Front-End Engineer (React)')).toBe(
      'senior front end engineer react',
    );
    expect(normalizeTitleKey(' !! ')).toBeNull();
    expect(normalizeCompanyKey('—')).toBeNull();
  });
});

describe('VacancyIntakeService.intake', () => {
  it('created answers id and needsText; the raw url again is a duplicate by url', async () => {
    const raw = 'https://acme.com/jobs/1/?utm_source=x&trk=y#apply';
    const created = await intake.intake(userId, entry({ applyUrl: raw, source: 'justjoin' }));

    const stored = await prisma.vacancy.findFirstOrThrow({ where: { userId } });
    expect(created).toEqual({ outcome: 'created', id: stored.id, needsText: true });
    expect(stored).toMatchObject({
      applyUrl: 'https://acme.com/jobs/1',
      company: 'Acme',
      title: 'Dev',
      companyKey: 'acme',
      titleKey: 'dev',
      source: 'justjoin',
      fullText: null,
      matchScore: null,
      recommendation: null,
      status: 'NEW',
    });
    expect(await journal(stored.id)).toEqual(['NEW']);
    expect(await intake.intake(userId, entry({ applyUrl: raw }))).toEqual({
      outcome: 'duplicate',
      id: stored.id,
      matchedBy: 'url',
      needsText: true,
    });
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(1);
  });

  it('matches a LinkedIn locale link with slug and ?trk= against the www key', async () => {
    const { id } = await intake.intake(
      userId,
      entry({ applyUrl: 'https://www.linkedin.com/jobs/view/3900000001' }),
    );
    expect(
      await intake.intake(
        userId,
        entry({
          applyUrl:
            'https://pl.linkedin.com/jobs/view/senior-engineer-at-globex-3900000001?trk=public_jobs',
          company: 'Other',
          title: 'Other',
        }),
      ),
    ).toMatchObject({ outcome: 'duplicate', id, matchedBy: 'url' });
  });

  it('duplicate by name answers matchedBy name: the same role under a new link', async () => {
    const { id } = await intake.intake(userId, entry({ company: 'Acme Sp. z o.o.' }));
    expect(
      await intake.intake(
        userId,
        entry({ applyUrl: 'https://acme.com/jobs/2', company: 'ACME', title: 'dev' }),
      ),
    ).toEqual({ outcome: 'duplicate', id, matchedBy: 'name', needsText: true });
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(1);
  });

  it('on a hit changes nothing — never a status, a source or a name', async () => {
    const { id } = await intake.intake(userId, entry());
    await prisma.vacancy.update({ where: { id }, data: { status: 'FILTERED_OUT' } });

    await intake.intake(
      userId,
      entry({ company: 'Other Name', title: 'Other', source: 'linkedin' }),
    );

    expect(await prisma.vacancy.findFirstOrThrow({ where: { userId } })).toMatchObject({
      company: 'Acme',
      title: 'Dev',
      source: null,
      status: 'FILTERED_OUT',
      recommendation: null,
    });
  });

  it('needsText is false for a duplicate with text, found by url or by name', async () => {
    const { vacancy } = await new VacancyService().save(userId, {
      company: 'Acme Inc.',
      title: 'Backend Engineer',
      applyUrl: 'https://acme.com/jobs/9',
      fullText: text('Analysed text.'),
      matchScore: 80,
      recommendation: 'APPLY',
      estimationComment: 'Strong match.',
    });

    expect(
      await intake.intake(userId, entry({ applyUrl: 'https://acme.com/jobs/9?ref=x' })),
    ).toEqual({ outcome: 'duplicate', id: vacancy.id, matchedBy: 'url', needsText: false });
    expect(
      await intake.intake(
        userId,
        entry({ applyUrl: 'https://acme.com/jobs/10', title: 'Backend  Engineer' }),
      ),
    ).toEqual({ outcome: 'duplicate', id: vacancy.id, matchedBy: 'name', needsText: false });

    expect(await prisma.vacancy.findFirstOrThrow({ where: { userId } })).toMatchObject({
      id: vacancy.id,
      matchScore: 80,
      status: 'NOT_REVIEWED',
    });
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(1);
  });

  it('tags the vacancy it created, not a duplicate', async () => {
    const { id } = await intake.intake(userId, entry(), ['Remote']);
    await intake.intake(userId, entry(), ['EU']);

    expect(await tagsOf(id)).toEqual(['Remote']);
    expect(await prisma.tag.count({ where: { userId } })).toBe(1);
  });

  it.each([
    [{ applyUrl: '' }],
    [{ applyUrl: 'javascript:alert(1)' }],
    [{ company: '  ' }],
    [{ title: '' }],
  ])('rejects %j — a vacancy needs all three — and creates nothing', async (overrides) => {
    await expect(intake.intake(userId, entry(overrides))).rejects.toThrow(InvalidIntakeEntryError);
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
  });
});

describe('VacancyIntakeService.intakeMany', () => {
  it('answers every entry in order, with its url as sent', async () => {
    const { id: known } = await intake.intake(userId, entry());
    const raw = 'https://acme.com/jobs/2?utm_source=mail';

    const { items } = await intake.intakeMany(userId, [
      entry({ applyUrl: 'https://acme.com/jobs/1/' }),
      entry({ applyUrl: raw, title: 'QA' }),
    ]);

    const created = await prisma.vacancy.findFirstOrThrow({ where: { userId, title: 'QA' } });
    expect(items).toEqual([
      {
        applyUrl: 'https://acme.com/jobs/1/',
        outcome: 'duplicate',
        id: known,
        matchedBy: 'url',
        needsText: true,
      },
      { applyUrl: raw, outcome: 'created', id: created.id, needsText: true },
    ]);
  });

  it('a posting twice in one call: the second is a duplicate of the first', async () => {
    const { items } = await intake.intakeMany(userId, [
      entry({ applyUrl: 'https://acme.com/jobs/4' }),
      entry({ applyUrl: 'https://acme.com/jobs/4#x' }),
    ]);
    expect(items[1]).toEqual({
      applyUrl: 'https://acme.com/jobs/4#x',
      outcome: 'duplicate',
      id: items[0].id,
      matchedBy: 'url',
      needsText: true,
    });
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(1);
  });

  it('intake tags only the vacancies it created', async () => {
    const { id: known } = await intake.intake(userId, entry(), ['Old']);

    const { items } = await intake.intakeMany(
      userId,
      [
        entry(),
        entry({ applyUrl: 'https://acme.com/jobs/2', title: 'QA' }),
        entry({ applyUrl: 'https://acme.com/jobs/3', title: 'Lead' }),
      ],
      ['Remote', 'EU'],
    );

    expect(await tagsOf(known)).toEqual(['Old']);
    expect(await tagsOf(items[1].id)).toEqual(['EU', 'Remote']);
    expect(await tagsOf(items[2].id)).toEqual(['EU', 'Remote']);
  });

  it('an all-duplicate intake creates no tag', async () => {
    await intake.intake(userId, entry());
    await intake.intakeMany(
      userId,
      [entry(), entry({ applyUrl: 'https://acme.com/jobs/1#x' })],
      ['Remote'],
    );
    expect(await prisma.tag.count({ where: { userId } })).toBe(0);
  });

  it('a bad tag name fails an all-duplicate call too; more names than a vacancy holds fail', async () => {
    await intake.intake(userId, entry());
    await expect(intake.intakeMany(userId, [entry()], ['  '])).rejects.toThrow(InvalidTagsError);
    const many = Array.from({ length: TAGS_PER_VACANCY_MAX + 1 }, (_, i) => `Tag ${i}`);
    await expect(
      intake.intakeMany(
        userId,
        [entry({ applyUrl: 'https://acme.com/jobs/2', title: 'QA' })],
        many,
      ),
    ).rejects.toThrow(InvalidTagsError);
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(1);
    expect(await prisma.tag.count({ where: { userId } })).toBe(0);
  });

  it('an unusable entry fails the batch naming its index, and creates nothing', async () => {
    const call = intake.intakeMany(userId, [
      entry({ applyUrl: 'https://acme.com/jobs/5' }),
      entry({ applyUrl: 'ftp://acme.com/1' }),
    ]);
    await expect(call).rejects.toThrow(InvalidIntakeEntryError);
    await expect(call).rejects.toThrow(/^Entry 1:/);
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
  });
});

describe('VacancyIntakeService.saveTexts', () => {
  it("saveTexts saves, skips short text, a row with text and another user's id", async () => {
    const other = await createUser();
    const { id: foreign } = await intake.intake(other, entry());
    const { items } = await intake.intakeMany(userId, [
      entry(),
      entry({ applyUrl: 'https://acme.com/jobs/2', title: 'QA' }),
      entry({ applyUrl: 'https://acme.com/jobs/3', title: 'Lead' }),
    ]);
    const [fresh, short, filled] = items.map((item) => item.id);
    await intake.saveTexts(userId, [{ id: filled, fullText: text('First.') }]);
    const unknown = 2_000_000_000;

    expect(
      await intake.saveTexts(userId, [
        { id: fresh, fullText: text('The posting.') },
        { id: short, fullText: `  ${'Sign in'.padEnd(199, '.')}  ` },
        { id: filled, fullText: text('Second.') },
        { id: foreign, fullText: text('Not mine.') },
        { id: unknown, fullText: text('Unknown.') },
      ]),
    ).toEqual({ saved: [fresh], skipped: [short, filled, foreign, unknown] });

    const textOf = async (id: number) =>
      (await prisma.vacancy.findUniqueOrThrow({ where: { id } })).fullText;
    expect(await textOf(fresh)).toBe(text('The posting.'));
    expect(await textOf(short)).toBeNull();
    expect(await textOf(filled)).toBe(text('First.'));
    expect(await textOf(foreign)).toBeNull();
    expect((await intake.intake(userId, entry())).needsText).toBe(false);
  });

  it('saveTexts moves no status', async () => {
    const { items } = await intake.intakeMany(userId, [
      entry(),
      entry({ applyUrl: 'https://acme.com/jobs/2', title: 'QA' }),
    ]);
    const [queued, moved] = items.map((item) => item.id);
    await prisma.vacancy.update({ where: { id: moved }, data: { status: 'SAVED_FOR_LATER' } });

    expect(
      await intake.saveTexts(userId, [
        { id: moved, fullText: text('B.') },
        { id: queued, fullText: text('A.') },
      ]),
    ).toEqual({ saved: [moved, queued], skipped: [] });

    const rows = await prisma.vacancy.findMany({
      where: { id: { in: [queued, moved] } },
      orderBy: { id: 'asc' },
      select: { status: true, fullText: true },
    });
    expect(rows).toEqual([
      { status: 'NEW', fullText: text('A.') },
      { status: 'SAVED_FOR_LATER', fullText: text('B.') },
    ]);
    expect(await journal(queued)).toEqual(['NEW']);
  });
});
