import type { VacancyStatus } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUser } from '../../tests/user';
import { ApplicationService } from '../applications/application.service';
import { forUser } from '../db/for-user';
import { getPrisma } from '../db/prisma-client';
import {
  AlreadyAnalysedError,
  AnalysedNotNewError,
  InvalidApplicationInputError,
  InvalidRecommendationError,
  InvalidTagsError,
  NotAnalysedError,
  SameStatusError,
  VacancyNotFoundError,
} from '../domain/errors';
import { companyGroupKey, matchKeys } from '../domain/identity';
import { writeStatus } from '../domain/status';
import { VacancyIntakeService } from '../intake/vacancy-intake.service';
import { TagService } from '../tags/tag.service';
import { TAGS_PER_VACANCY_MAX } from '../tags/tag.types';
import { VacancyService } from './vacancy.service';
import type { ListVacanciesFilters, SaveVacancyInput, VacancyListItem } from './vacancy.types';
import { ANALYSIS_BATCH_MAX, VACANCY_SORTS } from './vacancy.types';

/** Every call acts as this test's user (ADR-0038). */
let userId: string;
beforeEach(async () => {
  userId = await createUser();
});

// Integration tests: hit the real (test) Postgres database instead of mocking
// Prisma. A mocked Prisma client would just re-assert our own query calls and
// break on every harmless refactor — the DB round-trip is what actually matters.
const service = new VacancyService();
const intake = new VacancyIntakeService();

/** A vacancy intake took in: NEW, unanalysed, no text. Returns its id. */
async function queued(n: number): Promise<number> {
  const url = `https://example.com/queue/${n}`;
  return (await intake.intake(userId, { applyUrl: url, company: 'Queued Co', title: `Dev ${n}` }))
    .id;
}

/** Applied to before any analysis: intake took it in, then the user applied. Returns
 * its id. */
async function appliedUnanalysed(company: string): Promise<number> {
  const applyUrl = `https://example.com/unanalysed/${encodeURIComponent(company)}`;
  const { id } = await intake.intake(userId, { applyUrl, company, title: 'Imported Role' });
  await new ApplicationService().record(userId, { vacancyId: id });
  return id;
}

const analysis = { matchScore: 70, recommendation: 'APPLY', estimationComment: 'Good.' };

/** The vacancy's status journal, oldest first. */
async function journal(vacancyId: number) {
  const rows = await getPrisma().statusChange.findMany({
    where: { vacancyId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => row.status);
}

/** Posting text long enough to be stored (MIN_TEXT_LENGTH). */
const FULL_TEXT = 'Full vacancy text goes here. '.padEnd(200, 'x');

function input(overrides: Partial<SaveVacancyInput> = {}): SaveVacancyInput {
  return {
    company: 'Acme',
    title: 'Backend Engineer',
    applyUrl: 'https://example.com/jobs/1',
    fullText: FULL_TEXT,
    matchScore: 80,
    recommendation: 'APPLY',
    estimationComment: 'Strong match.',
    ...overrides,
  };
}

/** company → companyMatchCount, so a count can be asserted without depending on
 * the page's order (row order is createdAt desc, and rows saved in the same
 * millisecond have no order to depend on). */
function countsByCompany(items: VacancyListItem[]): Record<string, number> {
  return Object.fromEntries(items.map((item) => [item.company, item.companyMatchCount]));
}

// Made-up names, one per rule: a country or region, a note, a legal form, case and
// punctuation join; a substring, a prefix or a shared first word do not.
describe('companyGroupKey', () => {
  it('stays linear on a long run of "(" with no ")"', () => {
    // Quadratic, 50k took seconds — on every list, for every stored name.
    const started = performance.now();
    companyGroupKey('('.repeat(50_000));
    expect(performance.now() - started).toBeLessThan(200);
  });

  it.each([
    ['Contoso', 'Contoso Polska'],
    ['Globex Polska', 'Globex Poland'],
    ['Initech', 'Initech Spain'],
    ['Umbrella', 'Umbrella España & Latam'],
    ['Fabrikam', 'Fabrikam (partner company)'],
    ['Q7', 'Q7 Sp. z o. o.'],
    ['Hooli', 'Hooli Inc'],
    ['Vandelay', 'Vandelay_'],
    ['iAcme', 'Iacme'],
  ])('%j and %j are one company', (a, b) => {
    expect(companyGroupKey(a)).toBe(companyGroupKey(b));
  });

  it.each([
    ['iO', 'Globex.io'],
    ['Ark', 'Starkline'],
    ['Nord', 'Nordwind People'],
    ['Tailspin', 'Tenth Tailspinion Group'],
    ['Acme Grove', 'Acme Garden'],
  ])('%j and %j are not', (a, b) => {
    expect(companyGroupKey(a)).not.toBe(companyGroupKey(b));
  });

  it('keeps a name that is nothing but a country or a note', () => {
    expect(companyGroupKey('Polska')).toBe('polska');
    expect(companyGroupKey('(stealth)')).toBe('(stealth)');
  });
});

describe('VacancyService', () => {
  describe('save', () => {
    it('creates a new vacancy with its recommendation', async () => {
      const { created, vacancy } = await service.save(userId, input({ recommendation: 'APPLY' }));
      expect(created).toBe(true);
      expect(vacancy.recommendation).toBe('APPLY');
      expect(vacancy.status).toBe('NOT_REVIEWED');
    });

    it('journals NEW, then NOT_REVIEWED, both dated with the cache', async () => {
      const { vacancy } = await service.save(userId, input());
      const rows = await getPrisma().statusChange.findMany({
        where: { vacancyId: vacancy.id },
        orderBy: { id: 'asc' },
      });
      expect(rows.map((r) => [r.status, r.createdAt])).toEqual([
        ['NEW', vacancy.statusChangedAt],
        ['NOT_REVIEWED', vacancy.statusChangedAt],
      ]);
    });

    it('moves a SKIP out of NEW to FILTERED_OUT (ADR-0033)', async () => {
      const { vacancy } = await service.save(userId, input({ recommendation: 'SKIP' }));
      expect(vacancy).toMatchObject({ status: 'FILTERED_OUT', recommendation: 'SKIP' });
      expect(await journal(vacancy.id)).toEqual(['NEW', 'FILTERED_OUT']);
    });

    it('stores the match keys intake dedups on', async () => {
      const { vacancy } = await service.save(
        userId,
        input({ company: 'Acme Sp. z o.o.', title: 'Senior  Front-End Dev' }),
      );
      expect(vacancy).toMatchObject({ companyKey: 'acme', titleKey: 'senior front end dev' });
    });

    it('leaves an already-saved vacancy untouched on a second save (same applyUrl)', async () => {
      const first = await service.save(
        userId,
        input({ matchScore: 60, estimationComment: 'First pass.' }),
      );
      const second = await service.save(
        userId,
        input({ matchScore: 95, estimationComment: 'Re-analyzed.' }),
      );

      const all = await service.list(userId);
      expect(all.total).toBe(1);
      expect(first.created).toBe(true);
      expect([second.created, second.attached]).toEqual([false, false]);
      expect(second.vacancy.id).toBe(first.vacancy.id);
      expect(second.vacancy.matchScore).toBe(60);
      // Analyze-once covers the comment too: the repeat save wrote no second row.
      expect((await service.getById(userId, first.vacancy.id))?.estimationComment).toBe(
        'First pass.',
      );
      expect(all.items[0].estimationComment).toBe('First pass.');
      expect(await getPrisma().comment.count({ where: { vacancy: { userId } } })).toBe(1);
      expect(await getPrisma().statusChange.count({ where: { vacancy: { userId } } })).toBe(2);
    });

    it('writes the estimationComment as one ANALYZER comment', async () => {
      const { vacancy } = await service.save(
        userId,
        input({ estimationComment: '  Strong match.  ' }),
      );
      const rows = await getPrisma().comment.findMany({ where: { vacancyId: vacancy.id } });
      expect(rows.map((r) => [r.source, r.body])).toEqual([['ANALYZER', 'Strong match.']]);
    });

    it('a second save does not disturb a status set in between', async () => {
      const first = await service.save(userId, input());
      await service.updateStatus(userId, first.vacancy.id, 'SAVED_FOR_LATER');

      const resaved = await service.save(userId, input({ matchScore: 50 }));

      expect(resaved.created).toBe(false);
      expect(resaved.vacancy.id).toBe(first.vacancy.id);
      expect(resaved.vacancy.status).toBe('SAVED_FOR_LATER');
    });

    it('attaches the analysis to a row intake took in, and the text it lacked', async () => {
      await intake.intake(userId, {
        applyUrl: 'https://example.com/jobs/1',
        company: 'Acme',
        title: 'Dev',
      });

      const { created, attached, vacancy } = await service.save(
        userId,
        input({ recommendation: 'SKIP' }),
      );

      expect([created, attached]).toEqual([false, true]);
      expect(vacancy).toMatchObject({
        company: 'Acme',
        title: 'Dev',
        matchScore: 80,
        recommendation: 'SKIP',
        status: 'FILTERED_OUT',
        fullText: FULL_TEXT,
      });
      expect(await journal(vacancy.id)).toEqual(['NEW', 'FILTERED_OUT']);
      expect((await service.getById(userId, vacancy.id))?.estimationComment).toBe('Strong match.');
      expect(await getPrisma().vacancy.count({ where: { userId } })).toBe(1);
    });

    it('keeps the text a row intake took in already has', async () => {
      const fullText = 'From the source. '.padEnd(200, 'x');
      const { id } = await intake.intake(userId, {
        applyUrl: 'https://example.com/jobs/1',
        company: 'Acme',
        title: 'Dev',
      });
      await intake.saveTexts(userId, [{ id, fullText }]);
      const { attached, vacancy } = await service.save(userId, input());
      expect(attached).toBe(true);
      expect(vacancy.fullText).toBe(fullText);
    });

    it('stores a blank text as none, so saveTexts can still fill it in', async () => {
      const { vacancy } = await service.save(userId, input({ fullText: '' }));
      expect(vacancy.fullText).toBeNull();
      expect((await service.list(userId)).items[0].hasText).toBe(false);

      await intake.saveTexts(userId, [{ id: vacancy.id, fullText: FULL_TEXT }]);
      expect((await service.getById(userId, vacancy.id))?.fullText).toBe(FULL_TEXT);
    });

    it('takes text under 200 characters as none, created or attached', async () => {
      const short = 'Please sign in to see this job.';
      const created = await service.save(userId, input({ fullText: short }));
      expect(created.vacancy.fullText).toBeNull();

      await intake.intake(userId, {
        applyUrl: 'https://example.com/jobs/2',
        company: 'Acme',
        title: 'Dev',
      });
      const attached = await service.save(
        userId,
        input({ applyUrl: 'https://example.com/jobs/2', title: 'Dev', fullText: short }),
      );
      expect(attached.attached).toBe(true);
      expect(attached.vacancy.fullText).toBeNull();
    });

    it('collapses two tracking variants of one posting into a single row', async () => {
      // The payoff of canonicalizing applyUrl, asserted end-to-end rather than
      // through the pure function: same posting, two marketing links, one key.
      const first = await service.save(
        userId,
        input({ applyUrl: 'https://acme.com/jobs/3912345678?utm_source=linkedin&fbclid=x' }),
      );
      const second = await service.save(
        userId,
        input({ applyUrl: 'https://acme.com/jobs/3912345678?ref=telegram', matchScore: 95 }),
      );

      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.vacancy.id).toBe(first.vacancy.id);
      expect(second.vacancy.matchScore).toBe(80); // the duplicate's analysis is discarded
      expect(second.vacancy.applyUrl).toBe('https://acme.com/jobs/3912345678');
      expect((await service.list(userId)).total).toBe(1);
    });

    it('keeps two different Indeed postings from one locale apart', async () => {
      // The regression the site rule exists for. The vacancy id is the `jk` query
      // param, so before the rule every Indeed URL from one locale canonicalized
      // to the same `…/viewjob` key: the first posting took the row and each later
      // one was silently discarded as an already-analysed duplicate. Asserted here
      // rather than through the pure function, because this is where the loss was.
      const first = await service.save(
        userId,
        input({ applyUrl: 'https://pl.indeed.com/viewjob?jk=49a71fd8aa94f8a6' }),
      );
      const second = await service.save(
        userId,
        input({
          applyUrl: 'https://pl.indeed.com/viewjob?jk=aa11bb22cc33dd44',
          title: 'Data Engineer',
          matchScore: 95,
        }),
      );

      expect(first.created).toBe(true);
      expect(second.created).toBe(true);
      expect(second.vacancy.applyUrl).toBe('https://pl.indeed.com/viewjob?jk=aa11bb22cc33dd44');
      expect((await service.list(userId)).total).toBe(2);
    });

    it('still collapses one Indeed posting reached through two links', async () => {
      const first = await service.save(
        userId,
        input({ applyUrl: 'https://pl.indeed.com/viewjob?jk=49a71fd8aa94f8a6' }),
      );
      const second = await service.save(
        userId,
        input({
          applyUrl: 'https://pl.indeed.com/viewjob?from=serp&jk=49a71fd8aa94f8a6&vjs=3',
          matchScore: 95,
        }),
      );

      expect(second.created).toBe(false);
      expect(second.vacancy.id).toBe(first.vacancy.id);
      expect(second.vacancy.matchScore).toBe(80); // the duplicate's analysis is discarded
      expect(second.vacancy.applyUrl).toBe('https://pl.indeed.com/viewjob?jk=49a71fd8aa94f8a6');
      expect((await service.list(userId)).total).toBe(1);
    });

    it('keeps two locales of one Indeed posting apart, deliberately', async () => {
      // The accepted cost in ADR-0023. `jk` is global, so merging `pl.` and `us.`
      // would dedup one posting seen twice — and would also send the user to a
      // locale they never scraped. Two rows, two analyses, pinned so the trade is
      // not reversed by accident.
      await service.save(
        userId,
        input({ applyUrl: 'https://pl.indeed.com/viewjob?jk=49a71fd8aa94f8a6' }),
      );
      const us = await service.save(
        userId,
        input({ applyUrl: 'https://us.indeed.com/viewjob?jk=49a71fd8aa94f8a6', matchScore: 95 }),
      );

      expect(us.created).toBe(true);
      expect((await service.list(userId)).total).toBe(2);
    });

    describe('the synthetic key fallback', () => {
      // `save()` builds the stand-in key from `new Date()`, so these are the only
      // tests here that need a fixed clock. `toFake: ['Date']` and nothing else:
      // faking the whole timer set is what stalls Prisma's pool while a test
      // awaits real database I/O.
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-21T09:00:00.000Z'));
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('falls back to a tracker:// key when the applyUrl is unusable', async () => {
        // The `??` half of the fallback. A scraped `javascript:` URL is refused by
        // the scheme gate, and the cost of that refusal is the link — never the
        // analysis.
        const { created, vacancy } = await service.save(
          userId,
          input({ applyUrl: 'javascript:alert(1)', matchScore: 71 }),
        );

        expect(created).toBe(true);
        expect(vacancy.applyUrl).toBe('tracker://acme/backend-engineer/2026-09-21');
        expect(vacancy.matchScore).toBe(71);
        expect((await service.list(userId)).total).toBe(1);
      });

      it('does not dedup a URL-less posting across days — the date is part of the key', async () => {
        // A named cost, pinned rather than fixed (ADR-0023). The same company and
        // title saved again tomorrow lands on a different key and becomes a second
        // row — the duplicate the unique index exists to prevent. Changing the key
        // shape would move the 42 synthetic rows already stored, which would need a
        // collision-aware backfill, so it is recorded, not changed.
        const day1 = await service.save(userId, input({ applyUrl: 'not a url at all' }));
        expect(day1.created).toBe(true);

        vi.setSystemTime(new Date('2026-09-22T09:00:00.000Z'));
        const day2 = await service.save(userId, input({ applyUrl: 'not a url at all' }));

        expect(day2.created).toBe(true);
        expect(day2.vacancy.id).not.toBe(day1.vacancy.id);
        expect(day1.vacancy.applyUrl).toBe('tracker://acme/backend-engineer/2026-09-21');
        expect(day2.vacancy.applyUrl).toBe('tracker://acme/backend-engineer/2026-09-22');
      });
    });
  });

  describe('saveMany', () => {
    it('saves a mixed batch, keeping input order and per-item created flags', async () => {
      await service.save(userId, input({ applyUrl: 'https://example.com/jobs/existing' }));

      const { results } = await service.saveMany(userId, [
        input({ applyUrl: 'https://example.com/jobs/existing', matchScore: 1 }), // duplicate
        input({ applyUrl: 'https://example.com/jobs/new', company: 'Fresh Co' }),
      ]);

      expect(results).toMatchObject([
        // The score is untouched by the duplicate's payload.
        { created: false, vacancy: { matchScore: 80 } },
        { created: true, vacancy: { company: 'Fresh Co' } },
      ]);
      expect((await service.list(userId)).total).toBe(2);
    });

    it('saves the items around a rejected one', async () => {
      const { results } = await service.saveMany(userId, [
        input({ applyUrl: 'https://example.com/jobs/good' }),
        input({ applyUrl: 'https://example.com/jobs/bad', recommendation: 'NOT_A_REAL_VALUE' }),
        input({ applyUrl: 'https://example.com/jobs/after' }),
      ]);

      expect(results[1]).toMatchObject({ error: expect.any(InvalidRecommendationError) });
      expect((await service.list(userId)).total).toBe(2);
    });

    it('writes nothing of a rejected item', async () => {
      const id = await queued(1);
      const tags = Array.from({ length: TAGS_PER_VACANCY_MAX }, (_, i) => `tag ${i}`);
      const tagService = new TagService();
      await tagService.tagVacancies(userId, [{ vacancyId: id, add: tags }]);

      const { results } = await service.saveMany(userId, [
        input({ applyUrl: 'https://example.com/jobs/blank', tags: ['Fresh', '   '] }),
        input({ applyUrl: 'https://example.com/queue/1', tags: ['one more'] }),
      ]);

      expect(results).toMatchObject([
        { error: expect.any(InvalidTagsError) },
        { error: expect.any(InvalidTagsError) },
      ]);
      expect((await service.list(userId)).total).toBe(1);
      const stored = await service.getById(userId, id);
      expect(stored).toMatchObject({ status: 'NEW', recommendation: null, matchScore: null });
      expect(stored?.tags).toHaveLength(TAGS_PER_VACANCY_MAX);
      expect((await tagService.list(userId)).map((tag) => tag.name).sort()).toEqual(
        [...tags].sort(),
      );
    });

    it('skips an analysed vacancy even when the new tags are bad', async () => {
      await service.save(userId, input());

      const { results } = await service.saveMany(userId, [input({ tags: ['   '] })]);

      expect(results).toMatchObject([{ created: false, attached: false }]);
      expect(results[0]).not.toHaveProperty('error');
    });

    it('throws an error that is not a DomainError and keeps the items before it', async () => {
      const own = new VacancyService();
      const real = own.save.bind(own);
      const save = vi
        .spyOn(own, 'save')
        .mockImplementationOnce(real)
        .mockRejectedValueOnce(new Error('connection lost'));

      await expect(
        own.saveMany(userId, [
          input({ applyUrl: 'https://example.com/jobs/good' }),
          input({ applyUrl: 'https://example.com/jobs/lost' }),
          input({ applyUrl: 'https://example.com/jobs/after' }),
        ]),
      ).rejects.toThrow('connection lost');

      expect(save).toHaveBeenCalledTimes(2);
      expect((await service.list(userId)).total).toBe(1);
    });
  });

  describe('submitAnalysis', () => {
    it('moves a NEW vacancy to NOT_REVIEWED, journaled, with the ANALYZER comment', async () => {
      const id = await queued(1);
      const vacancy = await service.submitAnalysis(userId, { id, ...analysis });

      expect(vacancy).toMatchObject({ matchScore: 70, recommendation: 'APPLY' });
      expect(vacancy.status).toBe('NOT_REVIEWED');
      expect(await journal(id)).toEqual(['NEW', 'NOT_REVIEWED']);
      expect((await service.getById(userId, id))?.estimationComment).toBe('Good.');
    });

    it('moves a SKIP out of NEW to FILTERED_OUT', async () => {
      const id = await queued(1);
      const vacancy = await service.submitAnalysis(userId, {
        id,
        ...analysis,
        recommendation: 'SKIP',
      });
      expect(vacancy.status).toBe('FILTERED_OUT');
      expect(await journal(id)).toEqual(['NEW', 'FILTERED_OUT']);
    });

    it('refuses a second analysis and writes nothing', async () => {
      const id = await queued(1);
      await service.submitAnalysis(userId, { id, ...analysis });

      await expect(
        service.submitAnalysis(userId, { id, ...analysis, matchScore: 10, recommendation: 'SKIP' }),
      ).rejects.toThrow(AlreadyAnalysedError);

      expect(await service.getById(userId, id)).toMatchObject({
        matchScore: 70,
        recommendation: 'APPLY',
        status: 'NOT_REVIEWED',
      });
      expect(await journal(id)).toEqual(['NEW', 'NOT_REVIEWED']);
      expect(await getPrisma().comment.count({ where: { vacancy: { userId } } })).toBe(1);
    });

    it('scores a vacancy applied to before its analysis and leaves its status alone', async () => {
      const id = await appliedUnanalysed('Placeholder Co');
      const vacancy = await service.submitAnalysis(userId, { id, ...analysis });
      expect(vacancy).toMatchObject({ status: 'APPLIED', recommendation: 'APPLY' });
      expect(await journal(id)).toEqual(['NEW', 'APPLIED']);
    });

    it('refuses an unknown id', async () => {
      await expect(service.submitAnalysis(userId, { id: 999_999, ...analysis })).rejects.toThrow(
        VacancyNotFoundError,
      );
    });
  });

  describe('submitAnalyses', () => {
    it('writes each analysis, in order', async () => {
      const [a, b] = [await queued(1), await queued(2)];
      const rows = await service.submitAnalyses(userId, [
        { id: a, ...analysis },
        { id: b, ...analysis, recommendation: 'SKIP' },
      ]);
      expect(rows.map((row) => [row.id, row.status])).toEqual([
        [a, 'NOT_REVIEWED'],
        [b, 'FILTERED_OUT'],
      ]);
    });

    it('writes none of them when one fails', async () => {
      const [a, b] = [await queued(1), await queued(2)];
      await service.submitAnalysis(userId, { id: b, ...analysis });

      await expect(
        service.submitAnalyses(userId, [
          { id: a, ...analysis },
          { id: b, ...analysis },
        ]),
      ).rejects.toThrow(AlreadyAnalysedError);

      expect(await service.getById(userId, a)).toMatchObject({
        status: 'NEW',
        recommendation: null,
      });
      expect(await journal(a)).toEqual(['NEW']);
    });
  });

  describe('fullText with an analysis', () => {
    const OTHER_TEXT = 'Another text of this posting. '.padEnd(200, 'y');

    it('fills an empty text, alone and in a batch', async () => {
      const [a, b] = [await queued(1), await queued(2)];
      await service.submitAnalysis(userId, { id: a, ...analysis, fullText: FULL_TEXT });
      await service.submitAnalyses(userId, [
        { id: b, ...analysis, recommendation: 'SKIP', fullText: FULL_TEXT },
      ]);
      expect((await service.getById(userId, a))?.fullText).toBe(FULL_TEXT);
      expect((await service.getById(userId, b))?.fullText).toBe(FULL_TEXT);
    });

    it('never replaces a stored text, in a re-analysis either', async () => {
      const id = await queued(1);
      await intake.saveTexts(userId, [{ id, fullText: FULL_TEXT }]);
      await service.submitAnalysis(userId, { id, ...analysis, fullText: OTHER_TEXT });
      await service.reanalyze(userId, [{ id, ...analysis, fullText: OTHER_TEXT }]);
      expect((await service.getById(userId, id))?.fullText).toBe(FULL_TEXT);
    });

    it('is ignored under 200 characters, and filled in by a later re-analysis', async () => {
      const id = await queued(1);
      await service.submitAnalysis(userId, { id, ...analysis, fullText: 'Log in to see it.' });
      expect((await service.getById(userId, id))?.fullText).toBeNull();

      await service.reanalyze(userId, [{ id, ...analysis, fullText: FULL_TEXT }]);
      expect((await service.getById(userId, id))?.fullText).toBe(FULL_TEXT);
    });
  });

  describe('reanalyze', () => {
    const again = { matchScore: 35, recommendation: 'SKIP', estimationComment: 'Second look.' };

    /** Analysed with `recommendation`, then moved to `status` if the rule left it elsewhere. */
    async function analysed(
      n: number,
      recommendation = 'APPLY',
      status?: VacancyStatus,
    ): Promise<number> {
      const id = await queued(n);
      const row = await service.submitAnalysis(userId, { id, ...analysis, recommendation });
      if (status && row.status !== status) await service.updateStatus(userId, id, status);
      return id;
    }

    /** Everything a rejected re-analysis must leave as it was. */
    const stored = (ids: number[]) => service.getMany(userId, ids);

    it.each<[VacancyStatus, string, string, VacancyStatus]>([
      // The analyzer's own SKIP, taken back.
      ['FILTERED_OUT', 'SKIP', 'APPLY', 'NOT_REVIEWED'],
      ['FILTERED_OUT', 'SKIP', 'APPLY_WITH_CAVEATS', 'NOT_REVIEWED'],
      ['FILTERED_OUT', 'SKIP', 'SKIP', 'FILTERED_OUT'],
      // Put there by someone despite the score.
      ['FILTERED_OUT', 'APPLY', 'APPLY_WITH_CAVEATS', 'FILTERED_OUT'],
      ['FILTERED_OUT', 'APPLY', 'SKIP', 'FILTERED_OUT'],
      ['NOT_REVIEWED', 'APPLY', 'SKIP', 'FILTERED_OUT'],
      ['NOT_REVIEWED', 'APPLY_WITH_CAVEATS', 'SKIP', 'FILTERED_OUT'],
      ['NOT_REVIEWED', 'APPLY', 'APPLY_WITH_CAVEATS', 'NOT_REVIEWED'],
      // The user overruled a SKIP: a second one does not hide it again.
      ['NOT_REVIEWED', 'SKIP', 'SKIP', 'NOT_REVIEWED'],
      ['NOT_REVIEWED', 'SKIP', 'APPLY', 'NOT_REVIEWED'],
      // Acted on: never moved, either way.
      ['SAVED_FOR_LATER', 'APPLY', 'SKIP', 'SAVED_FOR_LATER'],
      ['DECLINED', 'SKIP', 'APPLY', 'DECLINED'],
      ['UNAVAILABLE', 'SKIP', 'APPLY', 'UNAVAILABLE'],
      ['APPLIED', 'APPLY', 'SKIP', 'APPLIED'],
      ['REJECTED', 'SKIP', 'APPLY', 'REJECTED'],
    ])('%s, scored %s, now %s → %s', async (status, before, after, expected) => {
      const id = await analysed(1, before, status);
      const journalBefore = await journal(id);

      const [row] = await service.reanalyze(userId, [{ id, ...again, recommendation: after }]);

      expect(row).toMatchObject({ id, status: expected, matchScore: 35, recommendation: after });
      expect(await journal(id)).toEqual(
        expected === status ? journalBefore : [...journalBefore, expected],
      );
    });

    it('shows the new comment in the list and the detail, and keeps the old one', async () => {
      const id = await analysed(1);
      await service.reanalyze(userId, [{ id, ...again }]);

      const detail = await service.getById(userId, id);
      expect(detail?.estimationComment).toBe('Second look.');
      expect(detail?.comments.map((c) => [c.source, c.body])).toEqual([
        ['ANALYZER', 'Good.'],
        ['ANALYZER', 'Second look.'],
      ]);
      expect((await service.list(userId)).items[0].estimationComment).toBe('Second look.');
    });

    it('twice in a row: each starts from the analysis before it', async () => {
      const id = await analysed(1);
      await service.reanalyze(userId, [{ id, ...again }]);
      await service.reanalyze(userId, [
        { id, matchScore: 90, recommendation: 'APPLY', estimationComment: 'Third look.' },
      ]);

      expect(await service.getById(userId, id)).toMatchObject({
        matchScore: 90,
        recommendation: 'APPLY',
        estimationComment: 'Third look.',
        status: 'NOT_REVIEWED',
      });
      expect(await journal(id)).toEqual(['NEW', 'NOT_REVIEWED', 'FILTERED_OUT', 'NOT_REVIEWED']);
    });

    it('writes several, in input order', async () => {
      const [a, b] = [await analysed(1), await analysed(2)];
      const rows = await service.reanalyze(userId, [
        { id: b, ...again },
        { id: a, ...again, recommendation: 'APPLY' },
      ]);
      expect(rows.map((row) => [row.id, row.status])).toEqual([
        [b, 'FILTERED_OUT'],
        [a, 'NOT_REVIEWED'],
      ]);
    });

    it('rejects the whole batch for one vacancy without an analysis', async () => {
      const [a, b] = [await analysed(1), await queued(2)];
      const before = await stored([a, b]);
      await expect(
        service.reanalyze(userId, [
          { id: a, ...again },
          { id: b, ...again },
        ]),
      ).rejects.toThrow(NotAnalysedError);
      expect(await stored([a, b])).toEqual(before);
    });

    it('rejects the whole batch for one unknown id', async () => {
      const a = await analysed(1);
      const before = await stored([a]);
      await expect(
        service.reanalyze(userId, [
          { id: a, ...again },
          { id: 999_999, ...again },
        ]),
      ).rejects.toThrow(VacancyNotFoundError);
      expect(await stored([a])).toEqual(before);
    });

    it('rejects the whole batch for one blank comment: the old one would stay beside the new score', async () => {
      const [a, b] = [await analysed(1), await analysed(2)];
      const before = await stored([a, b]);
      await expect(
        service.reanalyze(userId, [
          { id: a, ...again },
          { id: b, ...again, estimationComment: '  ' },
        ]),
      ).rejects.toThrow(InvalidApplicationInputError);
      expect(await stored([a, b])).toEqual(before);
    });

    it('adds tags to those the vacancy has, and over the limit rejects the whole batch', async () => {
      const [a, b] = [await analysed(1), await analysed(2)];
      await service.reanalyze(userId, [{ id: a, ...again, tags: ['Remote'] }]);
      await service.reanalyze(userId, [{ id: a, ...again, tags: ['Poland'] }]);
      expect((await service.getById(userId, a))?.tags.map((tag) => tag.name)).toEqual([
        'Poland',
        'Remote',
      ]);

      const before = await stored([a, b]);
      const tags = Array.from({ length: TAGS_PER_VACANCY_MAX - 1 }, (_, i) => `tag ${i}`);
      await expect(
        service.reanalyze(userId, [
          { id: b, ...again },
          { id: a, ...again, tags },
        ]),
      ).rejects.toThrow(InvalidTagsError);
      expect(await stored([a, b])).toEqual(before);
    });

    it('waits for a move by the user, and leaves it standing', async () => {
      const id = await analysed(1);
      let running: Promise<unknown> | undefined;
      await forUser(getPrisma(), userId).$transaction(async (db) => {
        await writeStatus(db, id, 'DECLINED');
        running = service.reanalyze(userId, [{ id, ...again }]);
        // Long enough for it to reach the row this transaction holds.
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      await running;

      expect(await service.getById(userId, id)).toMatchObject({
        status: 'DECLINED',
        recommendation: 'SKIP',
      });
      expect(await journal(id)).toEqual(['NEW', 'NOT_REVIEWED', 'DECLINED']);
    });
  });

  describe('getById', () => {
    it('returns null when the id does not exist', async () => {
      expect(await service.getById(userId, 999_999)).toBeNull();
    });

    it('returns the full record including fullText and every comment', async () => {
      const { vacancy } = await service.save(userId, input());
      await new ApplicationService().record(userId, { vacancyId: vacancy.id, comment: 'Applied.' });
      const found = await service.getById(userId, vacancy.id);
      expect(found?.fullText).toBe(vacancy.fullText);
      expect(found?.estimationComment).toBe('Strong match.');
      expect(found?.comments.map((c) => [c.source, c.body])).toEqual([
        ['ANALYZER', 'Strong match.'],
        ['USER', 'Applied.'],
      ]);
    });

    it('reads a missing analyzer comment as null', async () => {
      const id = await appliedUnanalysed('Placeholder Co');
      expect((await service.getById(userId, id))?.estimationComment).toBeNull();
    });

    it('carries the status journal as `timeline`, oldest first, a repeat included', async () => {
      const { vacancy } = await service.save(userId, input());
      await service.updateStatus(userId, vacancy.id, 'INTERVIEW');
      const updated = await service.updateStatus(userId, vacancy.id, 'INTERVIEW');

      const found = await service.getById(userId, vacancy.id);
      expect(found?.timeline.map((step) => step.status)).toEqual([
        'NEW',
        'NOT_REVIEWED',
        'INTERVIEW',
        'INTERVIEW',
      ]);
      expect(found?.timeline[0].createdAt).toEqual(vacancy.statusChangedAt);
      expect(found?.timeline.at(-1)?.createdAt).toEqual(found?.statusChangedAt);
      // The PATCH answers with the same shape.
      expect(updated?.timeline).toEqual(found?.timeline);
    });
  });

  describe('getMany', () => {
    it('returns each as getById does, fullText included, in ids order, a repeat twice', async () => {
      const { vacancy } = await service.save(userId, input());
      const queuedId = await queued(1);
      const rows = await service.getMany(userId, [queuedId, vacancy.id]);
      expect(rows).toEqual([
        await service.getById(userId, queuedId),
        await service.getById(userId, vacancy.id),
      ]);
      expect(rows[1].fullText).toBe(FULL_TEXT);
      expect(await service.getMany(userId, [queuedId, queuedId])).toHaveLength(2);
    });

    it("throws VacancyNotFoundError naming every unknown or another user's id", async () => {
      const mine = await queued(2);
      const theirs = (
        await intake.intake(await createUser(), {
          applyUrl: 'https://example.com/queue/theirs',
          company: 'Other Co',
          title: 'Dev',
        })
      ).id;
      await expect(service.getMany(userId, [mine, 999_999, theirs])).rejects.toThrow(
        new VacancyNotFoundError(`Vacancy 999999, ${theirs} not found`),
      );
    });
  });

  it('gives 50 rows without a limit', async () => {
    await getPrisma().vacancy.createMany({
      data: Array.from({ length: 51 }, (_, i) => ({
        userId,
        company: 'Acme',
        title: `Role ${i}`,
        applyUrl: `https://example.com/many/${i}`,
        ...matchKeys('Acme', `Role ${i}`),
      })),
    });

    const page = await service.list(userId);

    expect(page.items).toHaveLength(50);
    expect(page.total).toBe(51);
    expect(page.nextCursor).toEqual(expect.any(Number));
  });

  describe('application', () => {
    const applications = new ApplicationService();
    const saved = async () => (await service.save(userId, input())).vacancy.id;
    const listed = async () => (await service.list(userId)).items[0];
    const quietFor40Days = (id: number) =>
      getPrisma().vacancy.update({
        where: { id },
        data: { statusChangedAt: new Date(Date.now() - 40 * 86_400_000) },
      });

    it('is null for a vacancy never applied to', async () => {
      await saved();
      expect((await listed()).application).toBeNull();
    });

    it('carries what applying wrote', async () => {
      await applications.record(userId, {
        vacancyId: await saved(),
        salaryInApplication: '90 PLN/h',
        usedTailoredResume: true,
      });
      expect((await listed()).application).toEqual({
        salaryInApplication: '90 PLN/h',
        usedTailoredResume: true,
        sentCoverLetter: false,
        timedOut: false,
      });
    });

    it('is timed out when an open application has not moved for 40 days', async () => {
      const id = await saved();
      await applications.record(userId, { vacancyId: id, status: 'AWAITING' });
      await quietFor40Days(id);
      expect((await listed()).application?.timedOut).toBe(true);
    });

    it('is not timed out when the application is closed', async () => {
      const id = await saved();
      await applications.record(userId, { vacancyId: id, status: 'REJECTED' });
      await quietFor40Days(id);
      expect((await listed()).application?.timedOut).toBe(false);
    });

    it('is null once the vacancy is set back to triage', async () => {
      const id = await saved();
      await applications.record(userId, { vacancyId: id, salaryInApplication: '90 PLN/h' });
      await service.updateStatus(userId, id, 'SAVED_FOR_LATER');

      const item = await listed();

      expect(item.application).toBeNull();
      expect(item).not.toHaveProperty('salaryInApplication');
      expect(item).not.toHaveProperty('usedTailoredResume');
      expect(item).not.toHaveProperty('sentCoverLetter');
    });
  });

  describe('list', () => {
    beforeEach(async () => {
      await service.save(
        userId,
        input({
          applyUrl: 'https://example.com/jobs/a',
          company: 'Acme',
          title: 'Backend Engineer',
          recommendation: 'APPLY',
        }),
      );
      await service.save(
        userId,
        input({
          applyUrl: 'https://example.com/jobs/b',
          company: 'Beta Corp',
          title: 'Frontend Lead',
          recommendation: 'SKIP',
        }),
      );
    });

    it('omits fullText from list results', async () => {
      const { items } = await service.list(userId);
      expect(items[0]).not.toHaveProperty('fullText');
    });

    it('finds a vacancy by its applyUrl, normalized as save does', async () => {
      const tracked = 'https://example.com/jobs/a/?utm_source=mail#apply';
      expect(
        (await service.list(userId, { applyUrl: [tracked] })).items.map((i) => i.company),
      ).toEqual(['Acme']);
      expect(
        (await service.list(userId, { applyUrl: ['https://example.com/jobs/zzz'] })).total,
      ).toBe(0);

      // An unusable url is compared raw: a synthetic key still matches.
      const { vacancy } = await service.save(
        userId,
        input({ company: 'Placeholder Co', applyUrl: 'javascript:alert(1)' }),
      );
      expect(vacancy.applyUrl).toMatch(/^tracker:\/\//);
      const found = await service.list(userId, { applyUrl: [vacancy.applyUrl] });
      expect(found.items.map((i) => i.id)).toEqual([vacancy.id]);
    });

    it('finds several by applyUrl, each normalized', async () => {
      const { vacancy: linkedIn } = await service.save(
        userId,
        input({ company: 'Gamma Ltd', applyUrl: 'https://www.linkedin.com/jobs/view/1234567890' }),
      );
      const { items, total } = await service.list(userId, {
        applyUrl: [
          'https://pl.linkedin.com/jobs/view/1234567890/?trk=public_jobs',
          'https://example.com/jobs/b',
          'https://example.com/jobs/zzz',
        ],
      });
      expect(total).toBe(2);
      expect(items.map((i) => i.id).sort()).toEqual(
        [linkedIn.id, (await service.list(userId, { company: 'Beta Corp' })).items[0].id].sort(),
      );
    });

    it("does not return another user's row with the same url", async () => {
      await service.save(
        await createUser(),
        input({ company: 'Other Co', applyUrl: 'https://example.com/jobs/theirs' }),
      );
      expect(
        (await service.list(userId, { applyUrl: ['https://example.com/jobs/theirs'] })).total,
      ).toBe(0);
    });

    it('an empty applyUrl list matches nothing', async () => {
      expect((await service.list(userId, { applyUrl: [] })).total).toBe(0);
    });

    it('filters by any of several statuses', async () => {
      const { items } = await service.list(userId, { company: 'Beta Corp' });
      await service.updateStatus(userId, items[0].id, 'DECLINED');

      expect((await service.list(userId, { status: ['DECLINED'] })).total).toBe(1);
      expect((await service.list(userId, { status: ['NOT_REVIEWED', 'DECLINED'] })).total).toBe(2);
      expect((await service.list(userId, { status: ['APPLIED', 'REJECTED'] })).total).toBe(0);
      expect((await service.list(userId, { status: [] })).total).toBe(2);
    });

    it('filters by any of several recommendations', async () => {
      const { items, total } = await service.list(userId, { recommendation: ['SKIP'] });
      expect(total).toBe(1);
      expect(items[0].company).toBe('Beta Corp');

      const totalOf = async (recommendation: ListVacanciesFilters['recommendation']) =>
        (await service.list(userId, { recommendation })).total;
      expect(await totalOf(['APPLY', 'SKIP'])).toBe(2);
      expect(await totalOf(['APPLY_WITH_CAVEATS'])).toBe(0);
      expect(await totalOf([])).toBe(2);
    });

    it('lists the vacancies with any of the tags, each once', async () => {
      await service.save(userId, input({ company: 'Gamma', applyUrl: 'https://example.com/g' }));
      const tags = new TagService();
      const { id: a } = await tags.create(userId, { name: 'A', tone: 'GREY' });
      const { id: b } = await tags.create(userId, { name: 'B', tone: 'GREY' });
      const idOf = async (company: string) => (await service.list(userId, { company })).items[0].id;
      await tags.tagVacancies(userId, [
        { vacancyId: await idOf('Acme'), add: ['A'] },
        { vacancyId: await idOf('Beta Corp'), add: ['A', 'B'] },
      ]);
      const listed = async (tag: number[]) => {
        const { items, total } = await service.list(userId, { tag });
        return [items.map((item) => item.company).sort(), total];
      };

      expect(await listed([a, b])).toEqual([['Acme', 'Beta Corp'], 2]);
      expect(await listed([b])).toEqual([['Beta Corp'], 1]);
      expect(await listed([])).toEqual([['Acme', 'Beta Corp', 'Gamma'], 3]);
    });

    it('filters by score, both ends included, never an unscored one', async () => {
      await queued(1);
      for (const matchScore of [0, 60]) {
        await service.save(
          userId,
          input({ matchScore, applyUrl: `https://example.com/jobs/score-${matchScore}` }),
        );
      }
      const scores = async (filters: ListVacanciesFilters) =>
        (await service.list(userId, { ...filters, sort: 'lowestScore' })).items.map(
          (item) => item.matchScore,
        );
      expect(await scores({ minScore: 0 })).toEqual([0, 60, 80, 80]);
      expect(await scores({ minScore: 60 })).toEqual([60, 80, 80]);
      expect(await scores({ maxScore: 60 })).toEqual([0, 60]);
      expect(await scores({ minScore: 60, maxScore: 79 })).toEqual([60]);
      expect(await scores({ minScore: 81 })).toEqual([]);
    });

    it('filters by the date added: from is included, to is not', async () => {
      const from = new Date('2026-09-02T22:00:00.000Z');
      const to = new Date('2026-09-03T22:00:00.000Z');
      const at: Record<string, Date> = {
        before: new Date(from.getTime() - 1),
        first: from,
        last: new Date(to.getTime() - 1),
        after: to,
      };
      await getPrisma().vacancy.deleteMany({ where: { userId } });
      for (const [company, createdAt] of Object.entries(at)) {
        const { vacancy } = await service.save(
          userId,
          input({ company, applyUrl: `https://example.com/jobs/${company}` }),
        );
        await getPrisma().vacancy.update({ where: { id: vacancy.id }, data: { createdAt } });
      }
      const added = async (filters: ListVacanciesFilters) =>
        (await service.list(userId, { ...filters, sort: 'oldest' })).items.map((i) => i.company);
      expect(await added({ addedFrom: from, addedTo: to })).toEqual(['first', 'last']);
      expect(await added({ addedFrom: from })).toEqual(['first', 'last', 'after']);
      expect(await added({ addedTo: to })).toEqual(['before', 'first', 'last']);
    });

    it('filters by company, case-insensitively', async () => {
      const { items } = await service.list(userId, { company: 'acme' });
      expect(items).toHaveLength(1);
      expect(items[0].company).toBe('Acme');
    });

    it('filters by title, case-insensitively', async () => {
      const { items } = await service.list(userId, { title: 'frontend' });
      expect(items).toHaveLength(1);
      expect(items[0].title).toBe('Frontend Lead');
    });

    it('respects limit, and pages on by nextCursor', async () => {
      const first = await service.list(userId, { limit: 1 });
      const second = await service.list(userId, { limit: 1, cursor: first.nextCursor ?? -1 });
      expect([first.items.length, second.items.length]).toEqual([1, 1]);
      expect(second.items[0].id).not.toBe(first.items[0].id);
      expect([first.total, second.total, second.nextCursor]).toEqual([2, 2, null]);
    });

    it('filters by hasText, and marks each item', async () => {
      const id = await queued(1);

      const withText = await service.list(userId, { hasText: true });
      expect(withText.total).toBe(2);
      expect(withText.items.map((item) => item.hasText)).toEqual([true, true]);

      const without = await service.list(userId, { hasText: false });
      expect(without.items.map((item) => [item.id, item.hasText])).toEqual([[id, false]]);
      expect((await service.list(userId)).total).toBe(3);
    });

    describe('sort and cursor', () => {
      // Beside the two rows above (Acme APPLY 80, Beta Corp SKIP 80): three more, and
      // dates set by hand so the order has a createdAt tie (Beta Corp, Gamma, Delta)
      // and a matchScore tie (Acme, Echo) that only `id` can break.
      const NEWEST = ['Acme', 'Delta', 'Gamma', 'Beta Corp', 'Echo'];

      beforeEach(async () => {
        const more = [
          { company: 'Gamma', recommendation: 'APPLY', matchScore: 95 },
          { company: 'Delta', recommendation: 'APPLY_WITH_CAVEATS', matchScore: 70 },
          { company: 'Echo', recommendation: 'APPLY', matchScore: 80 },
        ];
        for (const row of more) {
          await service.save(
            userId,
            input({ ...row, applyUrl: `https://example.com/jobs/${row.company}` }),
          );
        }
        const dates = {
          Acme: '2026-09-03',
          'Beta Corp': '2026-09-02',
          Gamma: '2026-09-02',
          Delta: '2026-09-02',
          Echo: '2026-09-01',
        };
        for (const [company, date] of Object.entries(dates)) {
          await getPrisma().vacancy.updateMany({
            // userId: files run in parallel on one database, and others have an Acme too.
            where: { userId, company },
            data: { createdAt: new Date(date) },
          });
        }
      });

      const companies = (items: VacancyListItem[]) => items.map((item) => item.company);

      /** Every row, `limit` at a time, following `nextCursor` to the end. */
      async function allPages(filters: ListVacanciesFilters) {
        const seen: string[] = [];
        let cursor: number | undefined;
        do {
          const page = await service.list(userId, { ...filters, cursor });
          seen.push(...companies(page.items));
          cursor = page.nextCursor ?? undefined;
        } while (cursor !== undefined);
        return seen;
      }

      it('defaults to newest first, id breaking a createdAt tie', async () => {
        expect(companies((await service.list(userId)).items)).toEqual(NEWEST);
        expect(companies((await service.list(userId, { sort: 'newest' })).items)).toEqual(NEWEST);
      });

      it('pages by cursor to the end', async () => {
        expect(await allPages({ limit: 2 })).toEqual(NEWEST);
        const last = await service.list(userId, { limit: 5 });
        expect(last).toMatchObject({ total: 5, nextCursor: null });
      });

      describe.each(VACANCY_SORTS)('%s', (sort) => {
        // Two unanalysed, APPLIED rows more (Zeta, Eta, the newest): every order has a tie
        // only `id` breaks, and the empty scores are last in both directions.
        const ORDER = {
          newest: ['Eta', 'Zeta', ...NEWEST],
          oldest: ['Echo', 'Beta Corp', 'Gamma', 'Delta', 'Acme', 'Zeta', 'Eta'],
          recommended: ['Gamma', 'Echo', 'Acme', 'Delta', 'Beta Corp', 'Eta', 'Zeta'],
          leastRecommended: ['Beta Corp', 'Delta', 'Gamma', 'Echo', 'Acme', 'Eta', 'Zeta'],
          highestScore: ['Gamma', 'Echo', 'Beta Corp', 'Acme', 'Delta', 'Eta', 'Zeta'],
          lowestScore: ['Delta', 'Echo', 'Beta Corp', 'Acme', 'Gamma', 'Eta', 'Zeta'],
          statusAsc: ['Echo', 'Delta', 'Gamma', 'Acme', 'Beta Corp', 'Eta', 'Zeta'],
          statusDesc: ['Eta', 'Zeta', 'Beta Corp', 'Echo', 'Delta', 'Gamma', 'Acme'],
        }[sort];

        beforeEach(async () => {
          await appliedUnanalysed('Zeta');
          await appliedUnanalysed('Eta');
        });

        it('orders every row, and pages without gaps or repeats', async () => {
          expect(companies((await service.list(userId, { sort })).items)).toEqual(ORDER);
          expect(await allPages({ sort, limit: 2 })).toEqual(ORDER);
          // One a page: every row is a boundary once.
          expect(await allPages({ sort, limit: 1 })).toEqual(ORDER);
        });

        it('pages on when each cursor row has left the filter', async () => {
          const mine = getPrisma().vacancy;
          await mine.updateMany({ where: { userId }, data: { title: 'Listed' } });
          const seen: string[] = [];
          let cursor: number | undefined;
          do {
            const page = await service.list(userId, { title: 'Listed', sort, limit: 2, cursor });
            seen.push(...companies(page.items));
            cursor = page.nextCursor ?? undefined;
            if (cursor) await mine.update({ where: { id: cursor }, data: { title: 'Left' } });
          } while (cursor !== undefined);
          expect(seen).toEqual(ORDER);
        });
      });

      it('pages on from a cursor row that has left the filter', async () => {
        // The /vacancies case: the last loaded row is triaged out of NOT_REVIEWED
        // before the next page is asked for. Prisma's `skip: 1` assumes the cursor
        // row is in the result — here it is not (ADR-0030).
        const filters = {
          status: ['NOT_REVIEWED' as const],
          sort: 'recommended' as const,
          limit: 2,
        };
        const first = await service.list(userId, filters);
        expect(companies(first.items)).toEqual(['Gamma', 'Echo']);

        await service.updateStatus(userId, first.items[1].id, 'SAVED_FOR_LATER');

        const next = await service.list(userId, {
          ...filters,
          cursor: first.nextCursor ?? undefined,
        });
        expect(companies(next.items)).toEqual(['Acme', 'Delta']);
        // Beta Corp, a SKIP, was never NOT_REVIEWED: it went to FILTERED_OUT.
        expect(next.total).toBe(3);
      });

      it('pages on from a cursor row that has left the date range', async () => {
        const filters = {
          addedFrom: new Date('2000-01-01T00:00:00Z'),
          minScore: 0,
          sort: 'highestScore' as const,
          limit: 2,
        };
        const first = await service.list(userId, filters);
        expect(companies(first.items)).toEqual(['Gamma', 'Echo']);

        await getPrisma().vacancy.update({
          where: { id: first.items[1].id },
          data: { createdAt: new Date('1999-12-31T00:00:00Z') },
        });

        const next = await service.list(userId, {
          ...filters,
          cursor: first.nextCursor ?? undefined,
        });
        expect(companies(next.items)).toEqual(['Beta Corp', 'Acme']);
        expect(next.total).toBe(4);
      });
    });

    describe('companyMatchCount', () => {
      it('counts the row itself, so a company with no siblings reports 1', async () => {
        const { items } = await service.list(userId);
        expect(countsByCompany(items)).toEqual({ Acme: 1, 'Beta Corp': 1 });
      });

      it('counts every row of the same company', async () => {
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/c', title: 'Data Engineer' }),
        );

        const { items } = await service.list(userId);

        expect(countsByCompany(items).Acme).toBe(2);
      });

      it('is the same from every spelling of the company (ADR-0032)', async () => {
        // The substring rule this replaced counted 'Acme Polska' into Acme's 2 and
        // gave 'Acme Polska' itself 1 — 11 vs 4 on the dev DB.
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/d', company: 'Acme Polska' }),
        );
        // A longer name is another company now, not a match from the short side.
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/d2', company: 'Acme Recruiting' }),
        );

        const { items } = await service.list(userId);

        expect(countsByCompany(items)).toEqual({
          Acme: 2,
          'Acme Polska': 2,
          'Acme Recruiting': 1,
          'Beta Corp': 1,
        });
      });

      it('matches a differently-cased name with a legal form', async () => {
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/e', company: 'ACME Sp. z o.o.' }),
        );

        const { items } = await service.list(userId);

        expect(countsByCompany(items).Acme).toBe(2);
      });

      it('counts rows that are not on the page', async () => {
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/f', title: 'Data Engineer' }),
        );

        // limit=1 -> one Acme row comes back, but both exist.
        const { items } = await service.list(userId, { company: 'Acme', limit: 1 });

        expect(items).toHaveLength(1);
        expect(items[0].companyMatchCount).toBe(2);
      });
    });

    describe('sameCompanyAs', () => {
      it('lists the same rows from either spelling', async () => {
        const polska = await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/s1', company: 'Acme Polska' }),
        );
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/s2', company: 'Acme Recruiting' }),
        );
        const ids = async (sameCompanyAs: string) =>
          (await service.list(userId, { sameCompanyAs })).items.map((item) => item.id).sort();

        const acme = await ids('Acme');
        expect(acme).toHaveLength(2);
        expect(acme).toContain(polska.vacancy.id);
        expect(await ids('Acme Polska')).toEqual(acme);
        expect(await ids('acme sp. z o.o.')).toEqual(acme);
      });

      it('ANDs with the other filters, `company` included', async () => {
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/s3', company: 'Acme Polska' }),
        );

        expect(
          (await service.list(userId, { sameCompanyAs: 'Acme', company: 'polska' })).total,
        ).toBe(1);
        expect(
          (await service.list(userId, { sameCompanyAs: 'Acme', status: ['DECLINED'] })).total,
        ).toBe(0);
      });

      it('lists nothing for a company with no vacancies', async () => {
        expect((await service.list(userId, { sameCompanyAs: 'Nobody' })).total).toBe(0);
      });

      it('leaves FILTERED_OUT out of both the list and the count', async () => {
        // A SKIP moves the new row to FILTERED_OUT.
        const skipped = await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/s4', recommendation: 'SKIP' }),
        );
        expect(skipped.vacancy.status).toBe('FILTERED_OUT');

        const { items } = await service.list(userId, { sameCompanyAs: 'Acme' });
        expect(items.map((item) => item.id)).not.toContain(skipped.vacancy.id);
        expect(items).toHaveLength(1);
        // The button's count is the modal's row count.
        expect(items[0].companyMatchCount).toBe(1);
        // From the FILTERED_OUT row itself (/inbox): itself + the one row the modal
        // lists, so its button still reads "1 other".
        const own = await service.list(userId, { status: ['FILTERED_OUT'] });
        expect(own.items[0].companyMatchCount).toBe(2);
      });
    });

    describe('hasAnalysis', () => {
      it('is true for a row the analyzer saved', async () => {
        const { items } = await service.list(userId);
        expect(items.map((item) => item.hasAnalysis)).toEqual([true, true]);
      });

      it('is false for a vacancy applied to before its analysis', async () => {
        const id = await appliedUnanalysed('Placeholder Co');

        const { items } = await service.list(userId, { company: 'Placeholder Co' });

        expect(items).toHaveLength(1);
        expect(items[0].id).toBe(id);
        expect(items[0].hasAnalysis).toBe(false);
        expect(items[0].estimationComment).toBeNull();
      });
    });

    describe('search', () => {
      it('matches on the company', async () => {
        const { items, total } = await service.list(userId, { search: 'acme' });
        expect(total).toBe(1);
        expect(items[0].company).toBe('Acme');
      });

      it('matches on the title', async () => {
        const { items, total } = await service.list(userId, { search: 'frontend' });
        expect(total).toBe(1);
        expect(items[0].title).toBe('Frontend Lead');
      });

      it('is case-insensitive', async () => {
        expect((await service.list(userId, { search: 'BACKEND' })).total).toBe(1);
      });

      it('ANDs with the other filters rather than replacing them', async () => {
        // `search` widens (company OR title); it must not also *drop* the narrowing
        // filters — Acme matches, but no Acme row is SKIP.
        expect(
          (await service.list(userId, { search: 'acme', recommendation: ['SKIP'] })).total,
        ).toBe(0);
        expect(
          (await service.list(userId, { search: 'acme', recommendation: ['APPLY'] })).total,
        ).toBe(1);
      });

      it('counts every match in total while the page stays limited', async () => {
        // Same term reaching two rows through different columns — the OR half of the
        // clause — and `total` staying the match count rather than the page size.
        await service.save(
          userId,
          input({
            applyUrl: 'https://example.com/jobs/c',
            company: 'Gamma',
            title: 'Acme Support Lead',
          }),
        );

        const page = await service.list(userId, { search: 'acme', limit: 1 });

        expect(page.items).toHaveLength(1);
        expect(page.total).toBe(2); // Acme (company) + Acme Support Lead (title)
      });
    });

    describe('search by id', () => {
      const INT4_MAX = 2147483647;
      const acmeId = async () => (await service.list(userId, { search: 'acme' })).items[0].id;
      const companies = async (search: string) =>
        (await service.list(userId, { search })).items.map((item) => item.company);

      it('finds a vacancy by its id, with or without the #', async () => {
        const id = await acmeId();
        expect(await companies(String(id))).toEqual(['Acme']);
        expect(await companies(`#${id}`)).toEqual(['Acme']);
      });

      it('finds the largest id Int4 holds', async () => {
        await getPrisma().vacancy.update({
          where: { id: await acmeId() },
          data: { id: INT4_MAX },
        });
        expect(await companies(String(INT4_MAX))).toEqual(['Acme']);
      });

      it('a number past Int4 finds nothing, it is not a 500', async () => {
        expect(await companies(String(INT4_MAX + 1))).toEqual([]);
        expect(await companies('99999999999')).toEqual([]);
      });

      it("finds nothing by another user's id", async () => {
        const id = await acmeId();
        const other = await createUser();
        expect((await service.list(other, { search: String(id) })).total).toBe(0);
      });

      it('a number still matches company and title as text', async () => {
        await service.save(
          userId,
          input({
            applyUrl: 'https://example.com/jobs/c',
            company: '2147483000 Labs',
            title: 'Dev',
          }),
        );
        expect(await companies('2147483000')).toEqual(['2147483000 Labs']);
        expect(await companies('#2147483000')).toEqual([]);
      });
    });

    // Every term here reaches the pattern Prisma builds from `contains`, where
    // `%`, `_` and `\` each mean something. A user's typing means none of them.
    describe('LIKE metacharacters in a term are literal', () => {
      it('does not treat % as a wildcard', async () => {
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/pct', company: '100% Remote' }),
        );

        // Unescaped, all three of these match every row in the table.
        expect((await service.list(userId, { search: '%' })).total).toBe(1);
        expect((await service.list(userId, { company: '%' })).total).toBe(1);
        expect((await service.list(userId, { search: '100% Rem' })).total).toBe(1);
      });

      it('does not treat _ as a wildcard', async () => {
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/und', company: 'A_B' }),
        );
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/und2', company: 'AXB' }),
        );

        const { items, total } = await service.list(userId, { search: 'A_B' });

        expect(total).toBe(1);
        expect(items[0].company).toBe('A_B');
      });

      it('does not treat a backslash as an escape', async () => {
        // `A\B` is also the case where the *unescaped* pattern (`%A\B%`) matches
        // something else — here `AB` — rather than the row that was typed.
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/bs', company: 'A\\B' }),
        );
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/bs2', company: 'AB' }),
        );

        const { items, total } = await service.list(userId, { search: 'A\\B' });

        expect(total).toBe(1);
        expect(items[0].company).toBe('A\\B');
      });

      it('counts a company whose own name contains a backslash', async () => {
        // The count once fed each row's company back through `contains`; unescaped,
        // that pattern missed the row it came from, so the duplicates button hid on
        // a company's own page.
        await service.save(
          userId,
          input({ applyUrl: 'https://example.com/jobs/bs', company: 'A\\B' }),
        );

        const { items } = await service.list(userId, { company: 'A\\B' });

        expect(countsByCompany(items)['A\\B']).toBe(1);
      });
    });
  });

  describe('tags', () => {
    const tagService = new TagService();
    const tagNames = async () => (await tagService.list(userId)).map((tag) => tag.name);
    /** The names on a vacancy, as the detail reads them. */
    const on = async (id: number) =>
      ((await service.getById(userId, id))?.tags ?? []).map((tag) => tag.name);

    it('save writes them with a new row', async () => {
      const { vacancy } = await service.save(userId, input({ tags: ['Remote', 'poland'] }));
      expect(await on(vacancy.id)).toEqual(['poland', 'Remote']);
    });

    it('save writes them when it attaches an analysis', async () => {
      const id = await queued(1);
      await service.save(
        userId,
        input({ applyUrl: 'https://example.com/queue/1', tags: ['Remote'] }),
      );
      expect(await on(id)).toEqual(['Remote']);
    });

    it('save on an analysed row drops them, as it drops the analysis', async () => {
      const { vacancy } = await service.save(userId, input());
      const again = await service.save(userId, input({ tags: ['Remote'] }));

      expect([again.created, again.attached]).toEqual([false, false]);
      expect(await on(vacancy.id)).toEqual([]);
      expect(await tagNames()).toEqual([]);
    });

    it('submitAnalysis writes them', async () => {
      const id = await queued(1);
      await service.submitAnalysis(userId, { id, ...analysis, tags: ['Remote'] });
      expect(await on(id)).toEqual(['Remote']);
    });

    it('submitAnalysis on an analysed row writes no tag', async () => {
      const id = await queued(1);
      await service.submitAnalysis(userId, { id, ...analysis });

      await expect(
        service.submitAnalysis(userId, { id, ...analysis, tags: ['Remote'] }),
      ).rejects.toBeInstanceOf(AlreadyAnalysedError);

      expect(await tagNames()).toEqual([]);
    });

    it('a bad tag rejects the analysis, and the row stays in the queue', async () => {
      const id = await queued(1);

      await expect(
        service.submitAnalysis(userId, { id, ...analysis, tags: ['Remote', '  '] }),
      ).rejects.toBeInstanceOf(InvalidTagsError);

      expect((await service.getById(userId, id))?.status).toBe('NEW');
      expect(await tagNames()).toEqual([]);
    });

    it('a batch with one rejected item writes no tag at all', async () => {
      const [a, b] = [await queued(1), await queued(2)];
      await service.submitAnalysis(userId, { id: b, ...analysis });

      await expect(
        service.submitAnalyses(userId, [
          { id: a, ...analysis, tags: ['Remote'] },
          { id: b, ...analysis, tags: ['Poland'] },
        ]),
      ).rejects.toBeInstanceOf(AlreadyAnalysedError);

      expect(await on(a)).toEqual([]);
      expect(await tagNames()).toEqual([]);
    });

    it('parallel batches whose items add new names in opposite orders all land', async () => {
      const ids: number[] = [];
      for (let n = 0; n < 6; n++) ids.push(await queued(n));
      const zeta = (id: number) => ({ id, ...analysis, tags: ['Zeta'] });
      const alpha = (id: number) => ({ id, ...analysis, tags: ['Alpha'] });

      await Promise.all([
        service.submitAnalyses(userId, [zeta(ids[0]), alpha(ids[1])]),
        service.submitAnalyses(userId, [alpha(ids[2]), zeta(ids[3])]),
        service.submitAnalyses(userId, [zeta(ids[4]), alpha(ids[5])]),
      ]);

      expect(await tagNames()).toEqual(['Alpha', 'Zeta']);
    });

    it('one vacancy analysed at once alone and in a batch: one wins, no deadlock', async () => {
      for (let n = 0; n < 5; n++) {
        const id = await queued(n);
        const tags = [`New ${n}`];

        const results = await Promise.allSettled([
          service.submitAnalysis(userId, { id, ...analysis, tags }),
          service.submitAnalyses(userId, [{ id, ...analysis, tags }]),
        ]);

        const lost = results.flatMap((result) =>
          result.status === 'rejected' ? [result.reason] : [],
        );
        expect(lost).toHaveLength(1);
        expect(lost[0]).toBeInstanceOf(AlreadyAnalysedError);
      }
    });

    it('a bad tag in save leaves no new row, and a queued row in the queue', async () => {
      await expect(service.save(userId, input({ tags: ['  '] }))).rejects.toBeInstanceOf(
        InvalidTagsError,
      );
      expect((await service.list(userId, { applyUrl: [input().applyUrl] })).total).toBe(0);

      const id = await queued(1);
      await expect(
        service.save(userId, input({ applyUrl: 'https://example.com/queue/1', tags: ['  '] })),
      ).rejects.toBeInstanceOf(InvalidTagsError);
      expect(await service.getById(userId, id)).toMatchObject({
        status: 'NEW',
        recommendation: null,
      });
    });

    it('an analysis over the tag limit is rejected whole', async () => {
      const id = await queued(1);
      const tags = Array.from({ length: TAGS_PER_VACANCY_MAX + 1 }, (_, i) => `tag ${i}`);

      await expect(
        service.submitAnalysis(userId, { id, ...analysis, tags }),
      ).rejects.toBeInstanceOf(InvalidTagsError);

      expect(await service.getById(userId, id)).toMatchObject({ status: 'NEW', tags: [] });
      expect(await tagNames()).toEqual([]);
    });

    it('a full batch at the limit fits the transaction timeout', async () => {
      const ids: number[] = [];
      for (let n = 0; n < ANALYSIS_BATCH_MAX; n++) ids.push(await queued(n));
      const tags = Array.from({ length: TAGS_PER_VACANCY_MAX }, (_, i) => `tag ${i}`);

      await service.submitAnalyses(
        userId,
        ids.map((id) => ({ id, ...analysis, tags })),
      );

      expect(await on(ids[0])).toHaveLength(TAGS_PER_VACANCY_MAX);
    });

    it('list, getById and a status change carry them by name, with id and tone', async () => {
      const { vacancy } = await service.save(userId, input({ tags: ['Remote', 'poland'] }));
      const { id: dream } = await tagService.create(userId, { name: 'Dream', tone: 'GREEN' });
      await tagService.tagVacancies(userId, [{ vacancyId: vacancy.id, add: ['dream'] }]);
      const expected = [
        { id: dream, name: 'Dream', tone: 'GREEN' },
        { id: expect.any(Number), name: 'poland', tone: 'GREY' },
        { id: expect.any(Number), name: 'Remote', tone: 'GREY' },
      ];

      expect((await service.list(userId)).items[0].tags).toEqual(expected);
      expect((await service.getById(userId, vacancy.id))?.tags).toEqual(expected);
      expect((await service.updateStatus(userId, vacancy.id, 'DECLINED')).tags).toEqual(expected);
    });

    it('an untagged vacancy reads as an empty list', async () => {
      const { vacancy } = await service.save(userId, input());
      expect((await service.list(userId)).items[0].tags).toEqual([]);
      expect((await service.getById(userId, vacancy.id))?.tags).toEqual([]);
    });
  });

  describe('the DB rules (ADR-0033)', () => {
    const row = { company: 'Acme', title: 'Dev', applyUrl: 'https://example.com/jobs/check' };

    it('refuses half an analysis', async () => {
      await expect(
        getPrisma().vacancy.create({
          data: { ...row, userId, status: 'NOT_REVIEWED', matchScore: 50 },
        }),
      ).rejects.toThrow(/Vacancy_analysis_both_or_neither/);
      await expect(
        getPrisma().vacancy.create({
          data: { ...row, userId, status: 'NOT_REVIEWED', recommendation: 'APPLY' },
        }),
      ).rejects.toThrow(/Vacancy_analysis_both_or_neither/);
    });

    it('refuses an analysis on a NEW row', async () => {
      await expect(
        getPrisma().vacancy.create({
          data: { ...row, userId, matchScore: 50, recommendation: 'APPLY' },
        }),
      ).rejects.toThrow(/Vacancy_new_is_unanalysed/);
      expect(await getPrisma().vacancy.count({ where: { userId } })).toBe(0);
    });
  });

  describe('updateStatus', () => {
    it('throws VacancyNotFoundError when the id does not exist', async () => {
      await expect(service.updateStatus(userId, 999_999, 'DECLINED')).rejects.toBeInstanceOf(
        VacancyNotFoundError,
      );
    });

    it('writes one journal row and keeps the cache in step', async () => {
      const { vacancy } = await service.save(userId, input());
      const updated = await service.updateStatus(userId, vacancy.id, 'DECLINED');
      expect(updated?.status).toBe('DECLINED');
      expect(updated?.statusChangedAt.getTime()).toBeGreaterThanOrEqual(
        vacancy.statusChangedAt.getTime(),
      );
      expect(updated?.estimationComment).toBe('Strong match.');

      const latest = await getPrisma().statusChange.findFirstOrThrow({
        where: { vacancyId: vacancy.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      expect([latest.status, latest.createdAt]).toEqual(['DECLINED', updated?.statusChangedAt]);
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'DECLINED']);
    });

    it('journals a pipeline status the vacancy already has as a new event', async () => {
      const { vacancy } = await service.save(userId, input());
      await service.updateStatus(userId, vacancy.id, 'INTERVIEW');
      const before = await service.getById(userId, vacancy.id);

      const same = await service.updateStatus(userId, vacancy.id, 'INTERVIEW');

      expect(same?.statusChangedAt.getTime()).toBeGreaterThanOrEqual(
        before?.statusChangedAt.getTime() ?? 0,
      );
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'INTERVIEW', 'INTERVIEW']);
    });

    it('refuses a triage status the vacancy already has, and journals nothing', async () => {
      const { vacancy } = await service.save(userId, input());
      await service.updateStatus(userId, vacancy.id, 'DECLINED');
      const before = await service.getById(userId, vacancy.id);

      await expect(service.updateStatus(userId, vacancy.id, 'DECLINED')).rejects.toThrow(
        SameStatusError,
      );
      expect((await service.getById(userId, vacancy.id))?.statusChangedAt).toEqual(
        before?.statusChangedAt,
      );
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'DECLINED']);
    });

    it('moves to UNAVAILABLE, a triage status: a repeat is refused', async () => {
      const { vacancy } = await service.save(userId, input());
      expect((await service.updateStatus(userId, vacancy.id, 'UNAVAILABLE'))?.status).toBe(
        'UNAVAILABLE',
      );
      expect((await service.list(userId, { status: ['UNAVAILABLE'] })).total).toBe(1);

      await expect(service.updateStatus(userId, vacancy.id, 'UNAVAILABLE')).rejects.toThrow(
        SameStatusError,
      );
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED', 'UNAVAILABLE']);
    });

    it('refuses NOT_REVIEWED on a vacancy that was never moved', async () => {
      const { vacancy } = await service.save(userId, input());
      await expect(service.updateStatus(userId, vacancy.id, 'NOT_REVIEWED')).rejects.toThrow(
        SameStatusError,
      );
      const found = await service.getById(userId, vacancy.id);
      expect(found?.statusChangedAt).toEqual(vacancy.statusChangedAt);
      expect(await journal(vacancy.id)).toEqual(['NEW', 'NOT_REVIEWED']);
    });

    it('sets an unanalysed vacancy back to NEW, and refuses an analysed one', async () => {
      // Back to the queue (ADR-0033): fine while there is no analysis.
      const id = await queued(1);
      await service.updateStatus(userId, id, 'FILTERED_OUT');
      expect((await service.updateStatus(userId, id, 'NEW'))?.status).toBe('NEW');
      expect(await journal(id)).toEqual(['NEW', 'FILTERED_OUT', 'NEW']);

      // An analysed one would break the CHECK — refused as a DomainError, nothing written.
      const { vacancy } = await service.save(userId, input({ recommendation: 'SKIP' }));
      await expect(service.updateStatus(userId, vacancy.id, 'NEW')).rejects.toThrow(
        AnalysedNotNewError,
      );
      expect(await journal(vacancy.id)).toEqual(['NEW', 'FILTERED_OUT']);
      // A NEW row asked for NEW again is still a plain repeat.
      await expect(service.updateStatus(userId, await queued(2), 'NEW')).rejects.toThrow(
        SameStatusError,
      );
    });

    it('can set a vacancy back to NOT_REVIEWED', async () => {
      const { vacancy } = await service.save(userId, input());
      await service.updateStatus(userId, vacancy.id, 'DECLINED');
      const back = await service.updateStatus(userId, vacancy.id, 'NOT_REVIEWED');
      expect(back?.status).toBe('NOT_REVIEWED');
      expect(await journal(vacancy.id)).toEqual([
        'NEW',
        'NOT_REVIEWED',
        'DECLINED',
        'NOT_REVIEWED',
      ]);
    });

    it('saves a comment with the move, as a USER comment', async () => {
      const { vacancy } = await service.save(userId, input());
      const saved = await service.updateStatus(
        userId,
        vacancy.id,
        'SAVED_FOR_LATER',
        '  Back in May.  ',
      );
      expect(saved?.status).toBe('SAVED_FOR_LATER');
      expect(saved?.comments.map((c) => [c.source, c.body])).toEqual([
        ['ANALYZER', 'Strong match.'],
        ['USER', 'Back in May.'],
      ]);
    });

    it('adds no comment for a blank one', async () => {
      const { vacancy } = await service.save(userId, input());
      const saved = await service.updateStatus(userId, vacancy.id, 'SAVED_FOR_LATER', '   ');
      expect(saved?.status).toBe('SAVED_FOR_LATER');
      expect(await getPrisma().comment.count({ where: { vacancyId: vacancy.id } })).toBe(1);
    });

    it('throws VacancyNotFoundError for an unknown id with a comment, and writes nothing', async () => {
      await expect(
        service.updateStatus(userId, 999_999, 'SAVED_FOR_LATER', 'note'),
      ).rejects.toBeInstanceOf(VacancyNotFoundError);
      expect(await getPrisma().comment.count({ where: { vacancy: { userId } } })).toBe(0);
    });

    it('writes no comment when the move is refused', async () => {
      const { vacancy } = await service.save(userId, input());
      await service.updateStatus(userId, vacancy.id, 'SAVED_FOR_LATER');
      await expect(
        service.updateStatus(userId, vacancy.id, 'SAVED_FOR_LATER', 'Again.'),
      ).rejects.toThrow(SameStatusError);
      expect(await getPrisma().comment.count({ where: { vacancyId: vacancy.id } })).toBe(1);
    });
  });

  describe('markUnavailable', () => {
    it('moves the queue to UNAVAILABLE with an AGENT comment, and skips the rest untouched', async () => {
      const fresh = await queued(1); // NEW
      const { vacancy: unseen } = await service.save(userId, input()); // NOT_REVIEWED
      const { vacancy: later } = await service.save(
        userId,
        input({ applyUrl: 'https://acme.com/later' }),
      );
      await service.updateStatus(userId, later.id, 'SAVED_FOR_LATER');
      const { vacancy: declined } = await service.save(
        userId,
        input({ applyUrl: 'https://acme.com/no' }),
      );
      await service.updateStatus(userId, declined.id, 'DECLINED');
      const ids = [fresh, unseen.id, later.id, declined.id, 999_999];

      const result = await service.markUnavailable(
        userId,
        ids.map((id) => ({ id, reason: '  No longer accepting applications.  ' })),
      );

      expect(result).toEqual({
        moved: [fresh, unseen.id, later.id],
        skipped: [declined.id, 999_999],
      });
      const moved = await service.getById(userId, unseen.id);
      expect(moved?.status).toBe('UNAVAILABLE');
      expect(moved?.comments.at(-1)).toMatchObject({
        source: 'AGENT',
        body: 'No longer accepting applications.',
      });
      expect(await journal(later.id)).toEqual([
        'NEW',
        'NOT_REVIEWED',
        'SAVED_FOR_LATER',
        'UNAVAILABLE',
      ]);
      // The user's DECLINED stands: no move, no journal row, no comment.
      expect(await journal(declined.id)).toEqual(['NEW', 'NOT_REVIEWED', 'DECLINED']);
      expect(await getPrisma().comment.count({ where: { vacancyId: declined.id } })).toBe(1);
    });

    it('skips one already UNAVAILABLE, and the second copy of an id in one batch', async () => {
      const id = await queued(1);
      const reason = 'Closed.';
      expect(
        await service.markUnavailable(userId, [
          { id, reason },
          { id, reason },
        ]),
      ).toEqual({
        moved: [id],
        skipped: [id],
      });
      expect(await journal(id)).toEqual(['NEW', 'UNAVAILABLE']);
    });

    it('writes the comment with the source given', async () => {
      const id = await queued(1);
      await service.markUnavailable(userId, [{ id, reason: 'Gone.' }], 'USER');
      expect((await service.getById(userId, id))?.comments.at(-1)?.source).toBe('USER');
    });
  });
});
