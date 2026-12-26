import type { Recommendation, VacancyStatus } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { createUser } from '../../tests/user';
import { getPrisma } from '../db/prisma-client';
import {
  AlreadyAppliedError,
  AmbiguousVacancyMatchError,
  InvalidApplicationInputError,
  VacancyNotFoundError,
} from '../domain/errors';
import { matchKeys } from '../domain/identity';
import { TagService } from '../tags/tag.service';
import { VacancyService } from '../vacancies/vacancy.service';
import { ApplicationService } from './application.service';
import { APPLICATION_SORTS, type ListApplicationsFilters } from './application.types';

/** Every call acts as this test's user (ADR-0038). */
let userId: string;
beforeEach(async () => {
  userId = await createUser();
});

// Integration tests against the real (test) Postgres — same rationale as
// vacancy.service.spec.ts.
const applications = new ApplicationService();
const vacancies = new VacancyService();
const prisma = getPrisma();

/** [source, body] per comment, in the order they came back. */
const notes = (item: { comments: { source: string; body: string }[] } | null) =>
  item?.comments.map((c) => [c.source, c.body]);

/** The vacancy's status journal, oldest first. */
async function journal(vacancyId: number) {
  const rows = await prisma.statusChange.findMany({
    where: { vacancyId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => row.status);
}

/** The cache agrees with the journal: status and date are its latest row's. */
async function expectCacheInStep(vacancyId: number) {
  const vacancy = await prisma.vacancy.findUniqueOrThrow({ where: { id: vacancyId } });
  const latest = await prisma.statusChange.findFirstOrThrow({
    where: { vacancyId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  expect(vacancy.status).toBe(latest.status);
  expect(vacancy.statusChangedAt).toEqual(latest.createdAt);
}

/** Every seeded vacancy was saved by the analyzer, so its comments start with this. */
const ANALYZED = ['ANALYZER', 'Strong match.'];

let urlSeq = 0;
async function seedVacancy(
  overrides: { company?: string; title?: string; status?: VacancyStatus } = {},
) {
  urlSeq += 1;
  const { vacancy } = await vacancies.save(userId, {
    company: overrides.company ?? 'Acme',
    title: overrides.title ?? 'Backend Engineer',
    applyUrl: `https://example.com/jobs/${urlSeq}`,
    fullText: 'Full vacancy text.',
    matchScore: 80,
    recommendation: 'APPLY',
    estimationComment: 'Strong match.',
  });
  if (overrides.status) {
    await vacancies.updateStatus(userId, vacancy.id, overrides.status);
  }
  return vacancy;
}

describe('ApplicationService', () => {
  it("list and every write carry the vacancy's tags", async () => {
    const application = await applications.record(userId, { vacancyId: (await seedVacancy()).id });
    const { id } = application;
    expect(application.tags).toEqual([]);
    await new TagService().tagVacancies(userId, [{ vacancyId: id, add: ['Remote', 'poland'] }]);
    const expected = [
      { id: expect.any(Number), name: 'poland', tone: 'GREY' },
      { id: expect.any(Number), name: 'Remote', tone: 'GREY' },
    ];

    expect((await applications.list(userId)).items[0].tags).toEqual(expected);
    expect((await applications.update(userId, id, { comment: 'Hi.' })).tags).toEqual(expected);
    expect(
      (await applications.updateStatus(userId, id, 'INTERVIEW', undefined, 'USER')).tags,
    ).toEqual(expected);
  });

  it('lists the applications with any of the tags', async () => {
    const tags = new TagService();
    const { id: a } = await tags.create(userId, { name: 'A', tone: 'GREY' });
    const { id: b } = await tags.create(userId, { name: 'B', tone: 'GREY' });
    for (const [company, add] of [
      ['Acme', ['A']],
      ['Beta Corp', ['A', 'B']],
      ['Gamma', []],
    ] as const) {
      const { id } = await seedVacancy({ company, status: 'APPLIED' });
      await tags.tagVacancies(userId, [{ vacancyId: id, add: [...add] }]);
    }
    const listed = async (tag: number[]) => {
      const { items, total } = await applications.list(userId, { tag });
      return [items.map((item) => item.company).sort(), total];
    };

    expect(await listed([a, b])).toEqual([['Acme', 'Beta Corp'], 2]);
    expect(await listed([b])).toEqual([['Beta Corp'], 1]);
    expect(await listed([])).toEqual([['Acme', 'Beta Corp', 'Gamma'], 3]);
  });

  describe('record — by id (web path)', () => {
    it('moves the vacancy to APPLIED and sets salary / CV / comment', async () => {
      const vacancy = await seedVacancy({ status: 'SAVED_FOR_LATER' });

      const result = await applications.record(userId, {
        vacancyId: vacancy.id,
        salaryInApplication: '90 PLN/h',
        usedTailoredResume: true,
        sentCoverLetter: true,
        comment: '  Adapted CV.  ',
      });

      expect(result).toMatchObject({
        id: vacancy.id,
        company: 'Acme',
        matchScore: 80,
        salaryInApplication: '90 PLN/h',
        usedTailoredResume: true,
        sentCoverLetter: true,
        status: 'APPLIED',
      });
      expect(notes(result)).toEqual([ANALYZED, ['USER', 'Adapted CV.']]);

      const reread = await vacancies.getById(userId, vacancy.id);
      expect(reread?.status).toBe('APPLIED');
      expect(reread?.matchScore).toBe(80); // analyzer fields untouched
    });

    it('writes exactly one journal row, and appliedAt is its date', async () => {
      const vacancy = await seedVacancy();
      const application = await applications.record(userId, { vacancyId: vacancy.id });

      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'APPLIED']);
      await expectCacheInStep(vacancy.id);
      expect(application.appliedAt).toEqual(application.statusChangedAt);
    });

    it('throws VacancyNotFoundError for an unknown vacancy id', async () => {
      await expect(applications.record(userId, { vacancyId: 999_999 })).rejects.toBeInstanceOf(
        VacancyNotFoundError,
      );
    });

    it('throws AlreadyAppliedError for a vacancy already in the pipeline', async () => {
      const vacancy = await seedVacancy();
      await applications.record(userId, { vacancyId: vacancy.id });
      await applications.updateStatus(userId, vacancy.id, 'REJECTED', undefined, 'USER');

      await expect(applications.record(userId, { vacancyId: vacancy.id })).rejects.toBeInstanceOf(
        AlreadyAppliedError,
      );
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'APPLIED', 'REJECTED']);
    });

    it('applies again to a vacancy set back to triage', async () => {
      const vacancy = await seedVacancy();
      await applications.record(userId, { vacancyId: vacancy.id });
      await vacancies.updateStatus(userId, vacancy.id, 'NOT_REVIEWED');

      const application = await applications.record(userId, { vacancyId: vacancy.id });
      expect(application.status).toBe('APPLIED');
      expect(await journal(vacancy.id)).toEqual([
        'NEW',
        'NOT_REVIEWED',
        'APPLIED',
        'NOT_REVIEWED',
        'APPLIED',
      ]);
    });
  });

  describe('record — by (company, title) (MCP path)', () => {
    it('links to a unique case-insensitive match', async () => {
      const vacancy = await seedVacancy({ company: 'Acme', title: 'Backend Engineer' });

      const result = await applications.record(userId, {
        company: 'acme',
        title: 'backend engineer',
      });

      expect(result.id).toBe(vacancy.id);
      expect((await vacancies.getById(userId, vacancy.id))?.status).toBe('APPLIED');
    });

    it('matches by name: legal forms and punctuation aside', async () => {
      const vacancy = await seedVacancy({
        company: 'Acme Sp. z o.o.',
        title: 'Senior Front-End Developer',
      });

      const result = await applications.record(userId, {
        company: 'Acme',
        title: 'Senior Front End Developer',
      });

      expect(result.id).toBe(vacancy.id);
    });

    it('links by applyUrl first, whatever the name says', async () => {
      const vacancy = await seedVacancy({ company: 'Acme', title: 'Backend Engineer' });

      const result = await applications.record(userId, {
        company: 'Acme Labs Consulting',
        title: 'Platform Engineer',
        applyUrl: `https://example.com/jobs/${urlSeq}`,
      });

      expect(result.id).toBe(vacancy.id);
    });

    it('falls back to the name when the applyUrl is unknown', async () => {
      const vacancy = await seedVacancy({ company: 'Acme', title: 'Backend Engineer' });

      const result = await applications.record(userId, {
        company: 'Acme',
        title: 'Backend Engineer',
        applyUrl: 'https://ats.example.com/acme/backend-engineer',
      });

      expect(result.id).toBe(vacancy.id);
    });

    it('record throws VacancyNotFoundError and creates nothing', async () => {
      await expect(
        applications.record(userId, {
          company: 'Never Analyzed Co',
          title: 'Staff Engineer',
          applyUrl: 'https://ats.example.com/never-analyzed/staff',
        }),
      ).rejects.toBeInstanceOf(VacancyNotFoundError);
      expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
    });

    it('adds no comment for a blank one', async () => {
      await seedVacancy({ company: 'Silent Co', title: 'Dev' });
      const result = await applications.record(userId, {
        company: 'Silent Co',
        title: 'Dev',
        comment: ' ',
      });
      expect(notes(result)).toEqual([ANALYZED]);
    });

    describe('several matches', () => {
      const name = { company: 'Dup Co', title: 'Engineer' };

      /** The user's vacancies with their journals: what a refused record must not change. */
      const snapshot = () =>
        prisma.vacancy.findMany({
          where: { userId },
          orderBy: { id: 'asc' },
          include: { statusChanges: { orderBy: { id: 'asc' } }, comments: true },
        });

      it.each(['FILTERED_OUT', 'DECLINED', 'UNAVAILABLE'] as const)(
        'records on the only one not set aside, beside a %s one',
        async (status) => {
          const setAside = await seedVacancy({ ...name, status });
          const open = await seedVacancy(name);
          const before = await journal(setAside.id);

          const result = await applications.record(userId, name);

          expect(result.id).toBe(open.id);
          expect(result.status).toBe('APPLIED');
          expect((await vacancies.getById(userId, setAside.id))?.status).toBe(status);
          expect(await journal(setAside.id)).toEqual(before);
        },
      );

      it('is ambiguous between those not set aside, a NEW one included', async () => {
        const setAside = await seedVacancy({ ...name, status: 'DECLINED' });
        const analyzed = await seedVacancy(name);
        const unscored = await prisma.vacancy.create({
          data: {
            userId,
            ...name,
            ...matchKeys(name.company, name.title),
            applyUrl: 'https://example.com/jobs/unscored',
          },
        });
        const before = await snapshot();

        const refused = applications.record(userId, name);

        await expect(refused).rejects.toBeInstanceOf(AmbiguousVacancyMatchError);
        await expect(refused).rejects.toThrow('matches 2 existing vacancies');
        await expect(refused).rejects.toThrow(new RegExp(`\\(ids: (?!.*\\b${setAside.id}\\b)`));
        await expect(refused).rejects.toThrow(new RegExp(`\\b${analyzed.id}\\b`));
        await expect(refused).rejects.toThrow(new RegExp(`\\b${unscored.id}\\b`));
        expect(await snapshot()).toEqual(before);
      });

      it('is ambiguous between all of them when all are set aside', async () => {
        const first = await seedVacancy({ ...name, status: 'FILTERED_OUT' });
        const second = await seedVacancy({ ...name, status: 'UNAVAILABLE' });
        const before = await snapshot();

        const refused = applications.record(userId, name);

        await expect(refused).rejects.toBeInstanceOf(AmbiguousVacancyMatchError);
        await expect(refused).rejects.toThrow('matches 2 existing vacancies');
        await expect(refused).rejects.toThrow(new RegExp(`\\b${first.id}\\b`));
        await expect(refused).rejects.toThrow(new RegExp(`\\b${second.id}\\b`));
        expect(await snapshot()).toEqual(before);
      });

      it('throws AlreadyAppliedError when the only one not set aside is in the pipeline', async () => {
        await seedVacancy({ ...name, status: 'DECLINED' });
        const applied = await seedVacancy(name);
        await applications.record(userId, { vacancyId: applied.id });
        const before = await snapshot();

        const refused = applications.record(userId, name);

        await expect(refused).rejects.toBeInstanceOf(AlreadyAppliedError);
        await expect(refused).rejects.toThrow(`Vacancy ${applied.id} is already APPLIED`);
        expect(await snapshot()).toEqual(before);
      });

      it('undoes a batch whose second item of the name finds the first one applied', async () => {
        await seedVacancy({ ...name, status: 'DECLINED' });
        await seedVacancy(name);
        const before = await snapshot();

        await expect(applications.recordMany(userId, [name, name])).rejects.toBeInstanceOf(
          AlreadyAppliedError,
        );
        expect(await snapshot()).toEqual(before);
      });
    });

    it('records on a single match even when it is set aside', async () => {
      const vacancy = await seedVacancy({ status: 'DECLINED' });

      const result = await applications.record(userId, {
        company: 'Acme',
        title: 'Backend Engineer',
      });

      expect(result.id).toBe(vacancy.id);
      expect(result.status).toBe('APPLIED');
    });

    it('throws for blank company/title', async () => {
      await expect(
        applications.record(userId, { company: '  ', title: 'X' }),
      ).rejects.toBeInstanceOf(InvalidApplicationInputError);
    });

    it('journals APPLIED before a status given further along, so appliedAt survives', async () => {
      await seedVacancy({ company: 'Status Co', title: 'Dev' });
      const result = await applications.record(userId, {
        company: 'Status Co',
        title: 'Dev',
        status: 'REJECTED',
      });
      expect(result.status).toBe('REJECTED');
      expect(result.appliedAt).toEqual(result.statusChangedAt);
      expect(await journal(result.id)).toEqual(['NEW', 'NOT_REVIEWED', 'APPLIED', 'REJECTED']);
      await expectCacheInStep(result.id);
    });
  });

  describe('one application per vacancy', () => {
    /** The reasons of the calls that failed. */
    const failures = (results: PromiseSettledResult<unknown>[]) =>
      results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));

    it('two records at once: one wins, the other writes nothing', async () => {
      for (let n = 0; n < 5; n++) {
        const { id } = await seedVacancy();

        const results = await Promise.allSettled([
          applications.record(userId, { vacancyId: id }),
          applications.record(userId, {
            vacancyId: id,
            status: 'INTERVIEW',
            salaryInApplication: '90 PLN/h',
            comment: 'From the second.',
          }),
        ]);

        const lost = failures(results);
        expect(lost).toHaveLength(1);
        expect(lost[0]).toBeInstanceOf(AlreadyAppliedError);

        const secondWon = results[1].status === 'fulfilled';
        const status = secondWon ? 'INTERVIEW' : 'APPLIED';
        expect(lost[0].message).toBe(`Vacancy ${id} is already ${status}`);
        expect(await journal(id)).toEqual([
          'NEW',
          'NOT_REVIEWED',
          'APPLIED',
          ...(secondWon ? ['INTERVIEW'] : []),
        ]);
        const row = await vacancies.getById(userId, id);
        expect(row).toMatchObject({ status, salaryInApplication: secondWon ? '90 PLN/h' : null });
        expect(notes(row)).toEqual(
          secondWon ? [ANALYZED, ['USER', 'From the second.']] : [ANALYZED],
        );
        await expectCacheInStep(id);
      }
    });

    it('two batches that share a vacancy: one is written whole, the other not at all', async () => {
      for (let n = 0; n < 5; n++) {
        const { id: shared } = await seedVacancy();
        const own = [(await seedVacancy()).id, (await seedVacancy()).id];

        // The shared one last, so the loser has a written row to roll back.
        const results = await Promise.allSettled(
          own.map((id) =>
            applications.recordMany(userId, [{ vacancyId: id }, { vacancyId: shared }]),
          ),
        );

        const lost = failures(results);
        expect(lost).toHaveLength(1);
        expect(lost[0]).toBeInstanceOf(AlreadyAppliedError);

        const triaged = ['NEW', 'NOT_REVIEWED'];
        const applied = [...triaged, 'APPLIED'];
        for (const [i, result] of results.entries()) {
          expect(await journal(own[i])).toEqual(result.status === 'fulfilled' ? applied : triaged);
        }
        expect(await journal(shared)).toEqual(applied);
      }
    });

    it('a batch with one vacancy twice is refused whole', async () => {
      const { id } = await seedVacancy();

      await expect(
        applications.recordMany(userId, [{ vacancyId: id }, { vacancyId: id }]),
      ).rejects.toBeInstanceOf(AlreadyAppliedError);
      expect(await journal(id)).toEqual(['NEW', 'NOT_REVIEWED']);
    });
  });

  it('gives 50 rows without a limit', async () => {
    await prisma.vacancy.createMany({
      data: Array.from({ length: 51 }, (_, i) => ({
        userId,
        company: 'Acme',
        title: `Role ${i}`,
        applyUrl: `https://example.com/many/${i}`,
        status: 'APPLIED' as const,
        ...matchKeys('Acme', `Role ${i}`),
      })),
    });

    const page = await applications.list(userId);

    expect(page.items).toHaveLength(50);
    expect(page.total).toBe(51);
    expect(page.nextCursor).toEqual(expect.any(Number));
  });

  describe('list', () => {
    let acmeId: number;
    let acmeUrl: string;

    beforeEach(async () => {
      const a = await seedVacancy({ company: 'Acme', title: 'Backend Engineer' });
      const b = await seedVacancy({ company: 'Beta Corp', title: 'Frontend Lead' });
      acmeId = a.id;
      acmeUrl = a.applyUrl;
      await applications.record(userId, { vacancyId: a.id });
      await applications.record(userId, { vacancyId: b.id, status: 'REJECTED' });
      // Triage rows stay off /applications.
      await seedVacancy({ company: 'Triage Co', status: 'SAVED_FOR_LATER' });
      await seedVacancy({ company: 'Declined Co', status: 'DECLINED' });
    });

    it('returns only pipeline rows, the last move first', async () => {
      const { items, total } = await applications.list(userId);
      expect(total).toBe(2);
      expect(items.map((item) => item.company)).toEqual(['Beta Corp', 'Acme']);
    });

    it('moves a row to the top on a status write, not on a comment or an edit', async () => {
      await applications.updateStatus(userId, acmeId, 'INTERVIEW', undefined, 'USER');
      expect((await applications.list(userId)).items[0].company).toBe('Acme');

      const beta = (await applications.list(userId)).items[1];
      await applications.update(userId, beta.id, { comment: 'A note.', salaryInApplication: '1' });
      expect((await applications.list(userId)).items[0].company).toBe('Acme');

      // The status it already has is an event too.
      await applications.updateStatus(userId, beta.id, 'REJECTED', undefined, 'USER');
      expect((await applications.list(userId)).items[0].company).toBe('Beta Corp');
    });

    it('finds a row by its applyUrl, normalized as save does', async () => {
      const { items } = await applications.list(userId, {
        applyUrl: `${acmeUrl}/?utm_source=mail`,
      });
      expect(items.map((item) => item.company)).toEqual(['Acme']);
      expect(
        (await applications.list(userId, { applyUrl: 'https://example.com/nope' })).total,
      ).toBe(0);
    });

    it('carries companyMatchCount: every vacancy of the company, triage ones included', async () => {
      await seedVacancy({ company: 'ACME Polska', title: 'Triage', status: 'DECLINED' });
      const { items } = await applications.list(userId);
      const counts = Object.fromEntries(
        items.map((item) => [item.company, item.companyMatchCount]),
      );
      expect(counts).toEqual({ Acme: 2, 'Beta Corp': 1 });
    });

    it('sameCompanyAs lists the applications of every spelling of the company', async () => {
      const polska = await seedVacancy({ company: 'Acme Polska', status: 'APPLIED' });
      const ids = async (sameCompanyAs: string) =>
        (await applications.list(userId, { sameCompanyAs })).items.map((item) => item.id).sort();

      const acme = await ids('Acme');
      expect(acme).toHaveLength(2);
      expect(acme).toContain(polska.id);
      expect(await ids('ACME Polska')).toEqual(acme);
      // Only the pipeline: the triage rows of other companies stay out regardless.
      expect(await ids('Beta Corp')).toHaveLength(1);
    });

    it('filters by any of several statuses; none given is the whole pipeline', async () => {
      const { items, total } = await applications.list(userId, { status: ['REJECTED'] });
      expect(total).toBe(1);
      expect(items[0].company).toBe('Beta Corp');

      expect((await applications.list(userId, { status: ['REJECTED', 'APPLIED'] })).total).toBe(2);
      expect((await applications.list(userId, { status: ['OFFER'] })).total).toBe(0);
      // Not the two triage rows.
      expect((await applications.list(userId, { status: [] })).total).toBe(2);
    });

    it('search matches company OR title, case-insensitively', async () => {
      expect((await applications.list(userId, { search: 'acme' })).total).toBe(1);
      expect((await applications.list(userId, { search: 'lead' })).total).toBe(1);
      expect((await applications.list(userId, { search: 'engineer' })).total).toBe(1);
    });

    it('search finds an application by its id, with or without the #', async () => {
      const companies = async (search: string) =>
        (await applications.list(userId, { search })).items.map((item) => item.company);
      expect(await companies(String(acmeId))).toEqual(['Acme']);
      expect(await companies(`#${acmeId}`)).toEqual(['Acme']);
    });

    it('search by a number at or past the top of Int4 is not a 500', async () => {
      expect((await applications.list(userId, { search: '2147483647' })).total).toBe(0);
      expect((await applications.list(userId, { search: '2147483648' })).total).toBe(0);
      expect((await applications.list(userId, { search: '99999999999' })).total).toBe(0);
    });

    it("search finds nothing by another user's id", async () => {
      const other = await createUser();
      expect((await applications.list(other, { search: String(acmeId) })).total).toBe(0);
    });

    it('search by a triage vacancy id finds no application', async () => {
      const triage = await seedVacancy({ company: 'Triage Two', status: 'SAVED_FOR_LATER' });
      expect((await applications.list(userId, { search: String(triage.id) })).total).toBe(0);
    });

    it('filters by company alone, case-insensitively', async () => {
      const { items, total } = await applications.list(userId, { company: 'acme' });
      expect(total).toBe(1);
      expect(items[0].company).toBe('Acme');
    });

    it('filters by title alone, case-insensitively', async () => {
      const { items, total } = await applications.list(userId, { title: 'lead' });
      expect(total).toBe(1);
      expect(items[0].title).toBe('Frontend Lead');
    });

    it('treats a LIKE metacharacter in the term as literal', async () => {
      // The same two columns as the vacancy service's own search, so `%` here would
      // widen to every application rather than matching nothing.
      expect((await applications.list(userId, { search: '%' })).total).toBe(0);
      expect((await applications.list(userId, { search: '_' })).total).toBe(0);
      expect((await applications.list(userId, { company: '%' })).total).toBe(0);
    });

    it('combines company and title via AND, not OR', async () => {
      // Both fields exist, but only "Acme" / "Backend Engineer" satisfies both at once.
      expect((await applications.list(userId, { company: 'acme', title: 'backend' })).total).toBe(
        1,
      );
      expect((await applications.list(userId, { company: 'acme', title: 'lead' })).total).toBe(0);
    });

    it('respects limit, and pages on by nextCursor', async () => {
      const first = await applications.list(userId, { limit: 1 });
      const second = await applications.list(userId, {
        limit: 1,
        cursor: first.nextCursor ?? -1,
      });
      expect([first.items.length, second.items.length]).toEqual([1, 1]);
      expect(second.items[0].id).not.toBe(first.items[0].id);
      expect([first.total, second.total, second.nextCursor]).toEqual([2, 2, null]);
    });

    it('orders rows that share one statusChangedAt, so two pages do not overlap', async () => {
      // Rows can share one date (a batch written at once), so a tie is a normal case. Paged
      // over an unstable order, one row is served twice and another skipped; `id desc` is
      // what makes the pages disjoint.
      const stamp = new Date('2099-01-01');
      for (const company of ['Tie One', 'Tie Two', 'Tie Three']) {
        const vacancy = await seedVacancy({ company, title: 'Same Stamp' });
        await applications.record(userId, { vacancyId: vacancy.id });
        await prisma.vacancy.update({
          where: { id: vacancy.id },
          data: { statusChangedAt: stamp },
        });
      }

      const first = await applications.list(userId, { limit: 3 });
      const second = await applications.list(userId, {
        limit: 3,
        cursor: first.nextCursor ?? -1,
      });

      const tiedIds = first.items.map((item) => item.id);
      expect(first.items.every((item) => item.statusChangedAt.getTime() === stamp.getTime())).toBe(
        true,
      );
      expect(tiedIds).toEqual([...tiedIds].sort((a, b) => b - a));

      const ids = [...first.items, ...second.items].map((item) => item.id);
      expect(ids).toHaveLength(5);
      expect(new Set(ids).size).toBe(5);
    });

    describe('Active / Timeout (state) and cursor', () => {
      const DAY = 86_400_000;
      const setLastMove = (id: number, daysAgo: number) =>
        prisma.vacancy.update({
          where: { id },
          data: { statusChangedAt: new Date(Date.now() - daysAgo * DAY) },
        });
      const companies = (items: { company: string }[]) => items.map((item) => item.company);

      beforeEach(async () => {
        // Acme APPLIED and Beta Corp REJECTED, both silent for 40 days; Fresh Co moved
        // today. The closed one is never timed out, however old.
        const fresh = await seedVacancy({ company: 'Fresh Co' });
        await applications.record(userId, { vacancyId: fresh.id, status: 'INTERVIEW' });
        const beta = (await applications.list(userId, { status: ['REJECTED'] })).items[0];
        await setLastMove(acmeId, 40);
        await setLastMove(beta.id, 40);
      });

      it('flags each item, and filters on the same rule', async () => {
        const { items } = await applications.list(userId);
        expect(items.map((item) => [item.company, item.timedOut])).toEqual([
          ['Fresh Co', false],
          ['Beta Corp', false],
          ['Acme', true],
        ]);

        const timedOut = await applications.list(userId, { state: 'timedOut' });
        expect(companies(timedOut.items)).toEqual(['Acme']);
        expect(timedOut.total).toBe(1);
        const active = await applications.list(userId, { state: 'active' });
        expect(companies(active.items)).toEqual(['Fresh Co']);
        expect(active.total).toBe(1);
      });

      it('splits at 30 days: 29 is active, 31 timed out', async () => {
        await setLastMove(acmeId, 29);
        expect((await applications.list(userId, { state: 'timedOut' })).total).toBe(0);
        await setLastMove(acmeId, 31);
        expect((await applications.list(userId, { state: 'timedOut' })).total).toBe(1);
      });

      it('ANDs state with status', async () => {
        expect(
          (await applications.list(userId, { status: ['APPLIED'], state: 'timedOut' })).total,
        ).toBe(1);
        expect(
          (await applications.list(userId, { status: ['INTERVIEW'], state: 'timedOut' })).total,
        ).toBe(0);
        expect(
          (await applications.list(userId, { status: ['REJECTED'], state: 'active' })).total,
        ).toBe(0);
      });

      it('pages by cursor without gaps or repeats', async () => {
        const seen: string[] = [];
        let cursor: number | undefined;
        do {
          const page = await applications.list(userId, { limit: 2, cursor });
          seen.push(...companies(page.items));
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        expect(seen).toEqual(['Fresh Co', 'Beta Corp', 'Acme']);
      });

      it('pages on from a cursor row that a status write moved out of the filter', async () => {
        // A second active row, older than Fresh Co, for the next page to find.
        await setLastMove(acmeId, 5);
        const first = await applications.list(userId, { state: 'active', limit: 1 });
        expect(companies(first.items)).toEqual(['Fresh Co']);
        // The cursor row leaves `active`.
        await applications.updateStatus(userId, first.items[0].id, 'OFFER', undefined, 'USER');

        const next = await applications.list(userId, {
          state: 'active',
          limit: 1,
          cursor: first.nextCursor ?? undefined,
        });
        expect(companies(next.items)).toEqual(['Acme']);
      });
    });

    describe('sorts and filters', () => {
      const companies = (items: { company: string }[]) => items.map((item) => item.company);
      const at = (day: number) => new Date(Date.UTC(2099, 0, day));

      /** A pipeline row with its sort fields set by hand; no score = not analysed. */
      async function row(
        company: string,
        status: VacancyStatus,
        day: number,
        analysis: { matchScore: number; recommendation: Recommendation } | null,
      ) {
        const { id } = await seedVacancy({ company });
        await prisma.vacancy.update({
          where: { id },
          data: {
            status,
            statusChangedAt: at(day),
            matchScore: analysis?.matchScore ?? null,
            recommendation: analysis?.recommendation ?? null,
          },
        });
      }

      beforeEach(async () => {
        await prisma.vacancy.deleteMany({ where: { userId } });
        // Ties only `id` breaks in every order: B, C, D share a date, A and C a score, A and
        // D a status, E and F have no score.
        await row('A', 'APPLIED', 5, { matchScore: 70, recommendation: 'APPLY' });
        await row('B', 'REJECTED', 3, { matchScore: 90, recommendation: 'APPLY' });
        await row('C', 'INTERVIEW', 3, { matchScore: 70, recommendation: 'APPLY_WITH_CAVEATS' });
        await row('D', 'APPLIED', 3, { matchScore: 20, recommendation: 'SKIP' });
        await row('E', 'OFFER', 1, null);
        await row('F', 'OFFER', 4, null);
        // Triage: never listed, whatever the sort.
        await row('Triage', 'DECLINED', 9, { matchScore: 100, recommendation: 'APPLY' });
      });

      describe.each(APPLICATION_SORTS)('%s', (sort) => {
        const ORDER = {
          newest: ['A', 'F', 'D', 'C', 'B', 'E'],
          oldest: ['E', 'B', 'C', 'D', 'F', 'A'],
          highestScore: ['B', 'C', 'A', 'D', 'F', 'E'],
          lowestScore: ['D', 'C', 'A', 'B', 'F', 'E'],
          statusAsc: ['D', 'A', 'C', 'F', 'E', 'B'],
          statusDesc: ['B', 'F', 'E', 'C', 'D', 'A'],
        }[sort];

        /** Every page to the end; `leave` runs on each cursor row before the next page. */
        async function allPages(
          filters: ListApplicationsFilters,
          leave?: (id: number) => Promise<unknown>,
        ) {
          const seen: string[] = [];
          let cursor: number | undefined;
          do {
            const page = await applications.list(userId, { ...filters, sort, cursor });
            seen.push(...companies(page.items));
            cursor = page.nextCursor ?? undefined;
            if (cursor) await leave?.(cursor);
          } while (cursor !== undefined);
          return seen;
        }

        it('orders every row, and pages without gaps or repeats', async () => {
          expect(companies((await applications.list(userId, { sort })).items)).toEqual(ORDER);
          expect(await allPages({ limit: 2 })).toEqual(ORDER);
          // One a page: every row is a boundary once.
          expect(await allPages({ limit: 1 })).toEqual(ORDER);
        });

        it('pages on when each cursor row has left the filter', async () => {
          await prisma.vacancy.updateMany({ where: { userId }, data: { title: 'Listed' } });
          const left = (id: number) =>
            prisma.vacancy.update({ where: { id }, data: { title: 'Left' } });
          expect(await allPages({ title: 'Listed', limit: 2 }, left)).toEqual(ORDER);
        });
      });

      it('is the last move first without a sort', async () => {
        const { items } = await applications.list(userId);
        expect(items).toEqual((await applications.list(userId, { sort: 'newest' })).items);
      });

      it('pages on from a cursor row that has left the date range', async () => {
        const filters = { movedFrom: at(2), minScore: 0, sort: 'highestScore', limit: 2 } as const;
        const first = await applications.list(userId, filters);
        expect(companies(first.items)).toEqual(['B', 'C']);

        await prisma.vacancy.update({
          where: { id: first.items[1].id },
          data: { statusChangedAt: at(1) },
        });

        const next = await applications.list(userId, {
          ...filters,
          cursor: first.nextCursor ?? undefined,
        });
        expect(companies(next.items)).toEqual(['A', 'D']);
        expect(next.total).toBe(3);
      });

      const listed = async (filters: ListApplicationsFilters) =>
        companies((await applications.list(userId, filters)).items).sort();

      it('filters by any of several recommendations', async () => {
        expect(await listed({ recommendation: ['SKIP'] })).toEqual(['D']);
        expect(await listed({ recommendation: ['SKIP', 'APPLY'] })).toEqual(['A', 'B', 'D']);
        expect(await listed({ recommendation: [] })).toEqual(['A', 'B', 'C', 'D', 'E', 'F']);
      });

      it('filters by score, both ends included, never an unscored one', async () => {
        expect(await listed({ minScore: 0 })).toEqual(['A', 'B', 'C', 'D']);
        expect(await listed({ minScore: 70 })).toEqual(['A', 'B', 'C']);
        expect(await listed({ maxScore: 70 })).toEqual(['A', 'C', 'D']);
        expect(await listed({ minScore: 21, maxScore: 89 })).toEqual(['A', 'C']);
      });

      it('filters by the last move: from is included, to is not', async () => {
        expect(await listed({ movedFrom: at(3), movedTo: at(5) })).toEqual(['B', 'C', 'D', 'F']);
        expect(await listed({ movedFrom: at(4) })).toEqual(['A', 'F']);
        expect(await listed({ movedTo: at(3) })).toEqual(['E']);
      });

      it('ANDs state with the other filters, the date range included', async () => {
        const old = (company: string, day: number) =>
          prisma.vacancy.updateMany({
            where: { userId, company },
            data: { statusChangedAt: new Date(Date.UTC(2000, 0, day)) },
          });
        await old('A', 1);
        await old('D', 2);
        await old('B', 2); // REJECTED: closed, never timed out.

        expect(await listed({ state: 'timedOut' })).toEqual(['A', 'D']);
        expect(await listed({ state: 'timedOut', minScore: 50 })).toEqual(['A']);
        expect(await listed({ state: 'timedOut', recommendation: ['SKIP'] })).toEqual(['D']);
        expect(
          await listed({ state: 'timedOut', movedFrom: new Date(Date.UTC(2000, 0, 2)) }),
        ).toEqual(['D']);
        expect(await listed({ state: 'active', movedTo: at(1) })).toEqual([]);
        expect(await listed({ state: 'active', status: ['INTERVIEW', 'REJECTED'] })).toEqual(['C']);
      });
    });
  });

  describe('updateStatus', () => {
    it('throws VacancyNotFoundError for an unknown id', async () => {
      await expect(
        applications.updateStatus(userId, 999_999, 'INTERVIEW', undefined, 'USER'),
      ).rejects.toBeInstanceOf(VacancyNotFoundError);
    });

    it('writes one journal row and keeps the cache in step', async () => {
      const vacancy = await seedVacancy();
      await applications.record(userId, { vacancyId: vacancy.id });
      const updated = await applications.updateStatus(
        userId,
        vacancy.id,
        'INTERVIEW',
        undefined,
        'USER',
      );

      expect(updated?.status).toBe('INTERVIEW');
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'APPLIED', 'INTERVIEW']);
      await expectCacheInStep(vacancy.id);
      expect(notes(updated)).toEqual([ANALYZED]);
    });

    it('journals the status it already has as a new event — the next interview round', async () => {
      const vacancy = await seedVacancy();
      await applications.record(userId, { vacancyId: vacancy.id });
      const first = await applications.updateStatus(
        userId,
        vacancy.id,
        'INTERVIEW',
        'Round 1.',
        'AGENT',
      );

      const second = await applications.updateStatus(
        userId,
        vacancy.id,
        'INTERVIEW',
        'Round 2.',
        'AGENT',
      );

      expect(await journal(vacancy.id)).toEqual([
        'NEW',
        'NOT_REVIEWED',
        'APPLIED',
        'INTERVIEW',
        'INTERVIEW',
      ]);
      expect(second?.statusChangedAt.getTime()).toBeGreaterThanOrEqual(
        first?.statusChangedAt.getTime() ?? 0,
      );
      await expectCacheInStep(vacancy.id);
      expect(notes(second)).toEqual([ANALYZED, ['AGENT', 'Round 1.'], ['AGENT', 'Round 2.']]);
    });

    it('record writes one APPLIED row when told status APPLIED', async () => {
      const vacancy = await seedVacancy();
      await applications.record(userId, { vacancyId: vacancy.id, status: 'APPLIED' });
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'APPLIED']);
    });

    it('keeps appliedAt when the row moves on', async () => {
      const vacancy = await seedVacancy();
      const application = await applications.record(userId, { vacancyId: vacancy.id });
      const moved = await applications.updateStatus(userId, vacancy.id, 'OFFER', undefined, 'USER');
      expect(moved?.appliedAt).toEqual(application.appliedAt);
    });

    it('has no appliedAt for a row set straight past APPLIED', async () => {
      const vacancy = await seedVacancy();
      const moved = await applications.updateStatus(
        userId,
        vacancy.id,
        'INTERVIEW',
        undefined,
        'USER',
      );
      expect(moved?.appliedAt).toBeNull();
    });

    it("turns each status note into its own comment row, with the caller's source, oldest first", async () => {
      const vacancy = await seedVacancy();
      await applications.record(userId, { vacancyId: vacancy.id });

      const first = await applications.updateStatus(
        userId,
        vacancy.id,
        'ACTION_NEEDED',
        'Recruiter called.',
        'AGENT',
      );
      expect(notes(first)).toEqual([ANALYZED, ['AGENT', 'Recruiter called.']]);
      expect(first?.comments[1].createdAt).toBeInstanceOf(Date);

      await applications.updateStatus(
        userId,
        vacancy.id,
        'INTERVIEW',
        'Interview on 20.09.',
        'USER',
      );
      const third = await applications.updateStatus(
        userId,
        vacancy.id,
        'OFFER',
        'Offer received!',
        'AGENT',
      );
      expect(notes(third)).toEqual([
        ANALYZED,
        ['AGENT', 'Recruiter called.'],
        ['USER', 'Interview on 20.09.'],
        ['AGENT', 'Offer received!'],
      ]);
      expect(await prisma.comment.count({ where: { vacancyId: vacancy.id } })).toBe(4);
    });

    it('trims the comment and ignores a blank one', async () => {
      const vacancy = await seedVacancy();
      await applications.record(userId, { vacancyId: vacancy.id });
      const withSpaces = await applications.updateStatus(
        userId,
        vacancy.id,
        'INTERVIEW',
        '  padded  ',
        'USER',
      );
      expect(notes(withSpaces)).toEqual([ANALYZED, ['USER', 'padded']]);
      const unchanged = await applications.updateStatus(userId, vacancy.id, 'OFFER', '   ', 'USER');
      expect(notes(unchanged)).toEqual([ANALYZED, ['USER', 'padded']]);
    });

    it('throws VacancyNotFoundError for an unknown id even when a comment is given', async () => {
      await expect(
        applications.updateStatus(userId, 999_999, 'INTERVIEW', 'note', 'USER'),
      ).rejects.toBeInstanceOf(VacancyNotFoundError);
    });
  });

  describe('update', () => {
    it('changes only the fields given, and a blank string clears one', async () => {
      const vacancy = await seedVacancy();
      await applications.record(userId, {
        vacancyId: vacancy.id,
        salaryInApplication: '100 PLN/h',
      });

      const edited = await applications.update(userId, vacancy.id, {
        usedTailoredResume: true,
        sentCoverLetter: true,
      });
      expect(edited).toMatchObject({
        salaryInApplication: '100 PLN/h',
        usedTailoredResume: true,
        sentCoverLetter: true,
        status: 'APPLIED',
      });
      expect(notes(edited)).toEqual([ANALYZED]);

      const cleared = await applications.update(userId, vacancy.id, { salaryInApplication: '  ' });
      expect(cleared?.salaryInApplication).toBeNull();
      expect(cleared?.sentCoverLetter).toBe(true); // left out, so untouched
    });

    it('adds a non-blank comment as a USER row, and moves nothing', async () => {
      const vacancy = await seedVacancy();
      const application = await applications.record(userId, {
        vacancyId: vacancy.id,
        comment: 'First note',
      });

      const edited = await applications.update(userId, vacancy.id, { comment: '  Went well.  ' });
      expect(notes(edited)).toEqual([ANALYZED, ['USER', 'First note'], ['USER', 'Went well.']]);
      expect(edited?.statusChangedAt).toEqual(application.statusChangedAt);
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'APPLIED']);

      const blank = await applications.update(userId, vacancy.id, { comment: '   ' });
      expect(blank?.comments).toHaveLength(3);
    });

    it('throws VacancyNotFoundError for an unknown id', async () => {
      await expect(applications.update(userId, 999_999, { comment: 'x' })).rejects.toBeInstanceOf(
        VacancyNotFoundError,
      );
    });
  });

  describe('addComment', () => {
    it('adds a trimmed comment with the given source, and moves nothing', async () => {
      const vacancy = await seedVacancy();
      const application = await applications.record(userId, { vacancyId: vacancy.id });

      const edited = await applications.addComment(
        userId,
        vacancy.id,
        '  Recruiter wrote.  ',
        'AGENT',
      );
      expect(notes(edited)).toEqual([ANALYZED, ['AGENT', 'Recruiter wrote.']]);
      expect(edited?.statusChangedAt).toEqual(application.statusChangedAt);
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'APPLIED']);
    });

    it('refuses a blank body and throws VacancyNotFoundError for an unknown id', async () => {
      const vacancy = await seedVacancy();
      await expect(
        applications.addComment(userId, vacancy.id, '  ', 'USER'),
      ).rejects.toBeInstanceOf(InvalidApplicationInputError);
      await expect(applications.addComment(userId, 999_999, 'x', 'USER')).rejects.toBeInstanceOf(
        VacancyNotFoundError,
      );
    });
  });

  describe('updateStatusByVacancy', () => {
    it('resolves a unique (company, title) match and updates it', async () => {
      const vacancy = await seedVacancy({ company: 'Delta Co', title: 'Dev' });
      await applications.record(userId, { vacancyId: vacancy.id });

      const updated = await applications.updateStatusByVacancy(
        userId,
        'delta co',
        'DEV',
        'REJECTED',
        'Rejection email received.',
        'AGENT',
      );
      expect(updated?.id).toBe(vacancy.id);
      expect(updated?.status).toBe('REJECTED');
      expect(notes(updated)).toEqual([ANALYZED, ['AGENT', 'Rejection email received.']]);
    });

    it('matches across a legal form, as record does', async () => {
      const vacancy = await seedVacancy({ company: 'Echo GmbH', title: 'Dev' });
      await applications.record(userId, { vacancyId: vacancy.id });

      const updated = await applications.updateStatusByVacancy(
        userId,
        'Echo',
        'Dev',
        'INTERVIEW',
        undefined,
        'AGENT',
      );
      expect(updated.id).toBe(vacancy.id);
    });

    it('throws VacancyNotFoundError for a vacancy never applied to, and writes nothing', async () => {
      const vacancy = await seedVacancy({ company: 'Foxtrot Co', title: 'Dev' });
      await expect(
        applications.updateStatusByVacancy(
          userId,
          'Foxtrot Co',
          'Dev',
          'REJECTED',
          undefined,
          'AGENT',
        ),
      ).rejects.toBeInstanceOf(VacancyNotFoundError);
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED']);
    });

    it('ignores a triage duplicate of the applied vacancy', async () => {
      const applied = await seedVacancy({ company: 'Hotel Co', title: 'Dev' });
      await seedVacancy({ company: 'Hotel Co', title: 'Dev' });
      await applications.record(userId, { vacancyId: applied.id });
      const updated = await applications.updateStatusByVacancy(
        userId,
        'Hotel Co',
        'Dev',
        'INTERVIEW',
        undefined,
        'AGENT',
      );
      expect(updated?.id).toBe(applied.id);
    });

    it('throws VacancyNotFoundError when no vacancy matches', async () => {
      await expect(
        applications.updateStatusByVacancy(
          userId,
          'Nobody Inc',
          'Ghost Role',
          'REJECTED',
          undefined,
          'AGENT',
        ),
      ).rejects.toBeInstanceOf(VacancyNotFoundError);
    });

    it('throws AmbiguousVacancyMatchError for two applied vacancies with the same (company, title)', async () => {
      const first = await seedVacancy({ company: 'Golf Co', title: 'Dev' });
      const second = await seedVacancy({ company: 'Golf Co', title: 'Dev' });
      await applications.record(userId, { vacancyId: first.id });
      await applications.record(userId, { vacancyId: second.id });
      await expect(
        applications.updateStatusByVacancy(
          userId,
          'Golf Co',
          'Dev',
          'REJECTED',
          undefined,
          'AGENT',
        ),
      ).rejects.toThrow(AmbiguousVacancyMatchError);
    });

    it('throws InvalidApplicationInputError for blank company/title', async () => {
      await expect(
        applications.updateStatusByVacancy(userId, '  ', 'Dev', 'REJECTED', undefined, 'AGENT'),
      ).rejects.toThrow(InvalidApplicationInputError);
    });
  });

  describe('recordMany', () => {
    it('records a mixed batch in one call', async () => {
      const existing = await seedVacancy({ company: 'Batch Co', title: 'Dev' });
      const named = await seedVacancy({ company: 'Fresh Co', title: 'Engineer' });
      const results = await applications.recordMany(userId, [
        { vacancyId: existing.id },
        { company: 'Fresh Co', title: 'Engineer' },
      ]);
      expect(results.map((r) => r.id)).toEqual([existing.id, named.id]);
      expect((await applications.list(userId)).total).toBe(2);
    });

    it('a batch with one miss writes nothing', async () => {
      const vacancy = await seedVacancy({ company: 'Batch Co', title: 'Dev' });
      await expect(
        applications.recordMany(userId, [
          { vacancyId: vacancy.id },
          { company: 'Nobody Co', title: 'Ghost Role' },
        ]),
      ).rejects.toBeInstanceOf(VacancyNotFoundError);
      expect(await prisma.vacancy.count({ where: { userId } })).toBe(1);
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED']);
    });
  });
});
