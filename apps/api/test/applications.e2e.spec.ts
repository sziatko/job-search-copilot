import 'reflect-metadata';
import { APPLICATION_SORTS, getPrisma, type SaveVacancyInput } from '@job-search-copilot/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Api,
  analysedVacancy,
  createTestApp,
  deleteTestUsers,
  deleteTestVacancies,
  signedInAgent,
} from './test-app';

/** [source, body] per comment, in the order the API returned them. */
const notes = (item: { comments: { source: string; body: string }[] }) =>
  item.comments.map((c) => [c.source, c.body]);

/** Every seeded vacancy was saved by the analyzer, so its comments start with this. */
const ANALYZED = ['ANALYZER', 'Strong match.'];

describe('Applications (e2e)', () => {
  let app: NestExpressApplication;
  let api: Api;
  const prisma = getPrisma();

  async function seedVacancy(overrides: Partial<SaveVacancyInput> = {}): Promise<number> {
    return (await analysedVacancy(api.userId, overrides)).id;
  }

  beforeAll(async () => {
    app = await createTestApp();
    api = await signedInAgent(app);
  });

  afterEach(deleteTestVacancies);

  afterAll(async () => {
    await deleteTestUsers();
    await app.close();
    await prisma.$disconnect();
  });

  /** Applies through the vacancy's route → its id; the 204 carries no body. */
  async function apply(vacancyId: number, extra: Record<string, unknown> = {}): Promise<number> {
    await api.post(`/api/v1/vacancies/${vacancyId}/apply`).send(extra).expect(204);
    return vacancyId;
  }

  /** The pipeline row, read the way the web reads it: the list, found by id. */
  async function readApplication(id: number) {
    const { body } = await api.get(`/api/v1/applications?search=${id}`).expect(200);
    expect(body.items).toHaveLength(1);
    return body.items[0];
  }

  describe('POST /api/v1/vacancies/:id/apply', () => {
    it('204, no body; the vacancy is APPLIED with what the dialog wrote', async () => {
      const vacancyId = await seedVacancy();

      const res = await api
        .post(`/api/v1/vacancies/${vacancyId}/apply`)
        .send({
          salaryInApplication: '90 PLN/h',
          usedTailoredResume: true,
          sentCoverLetter: true,
          comment: 'Adapted CV.',
        })
        .expect(204);
      expect(res.text).toBe('');

      const application = await readApplication(vacancyId);
      expect(application).toMatchObject({
        id: vacancyId,
        status: 'APPLIED',
        company: 'Acme',
        matchScore: 80,
        salaryInApplication: '90 PLN/h',
        usedTailoredResume: true,
        sentCoverLetter: true,
      });
      expect(application.appliedAt).toBe(application.statusChangedAt);
      expect(notes(application)).toEqual([ANALYZED, ['USER', 'Adapted CV.']]);
    });

    it('moves on to `status` when given', async () => {
      const vacancyId = await apply(await seedVacancy(), { status: 'REJECTED' });
      expect((await readApplication(vacancyId)).status).toBe('REJECTED');
    });

    it('409s for a vacancy already in the pipeline, and changes nothing', async () => {
      const vacancyId = await apply(await seedVacancy(), {
        salaryInApplication: '90 PLN/h',
        usedTailoredResume: true,
      });

      const res = await api
        .post(`/api/v1/vacancies/${vacancyId}/apply`)
        .send({
          salaryInApplication: '120 PLN/h',
          usedTailoredResume: false,
          sentCoverLetter: true,
          comment: 'Second try.',
        })
        .expect(409);

      expect(res.body.error).toBe('AlreadyAppliedError');
      const application = await readApplication(vacancyId);
      expect(application).toMatchObject({
        salaryInApplication: '90 PLN/h',
        usedTailoredResume: true,
        sentCoverLetter: false,
      });
      expect(notes(application)).toEqual([ANALYZED]);
    });

    it('404s for an unknown vacancy id', async () => {
      await api.post('/api/v1/vacancies/999999/apply').send({}).expect(404);
    });

    it('400s for a status outside the pipeline', async () => {
      const vacancyId = await seedVacancy();
      for (const status of ['MAYBE', 'DECLINED']) {
        await api.post(`/api/v1/vacancies/${vacancyId}/apply`).send({ status }).expect(400);
      }
    });
  });

  it.each([
    ['post', '/api/v1/applications'],
    ['get', '/api/v1/applications/1'],
    ['patch', '/api/v1/applications/1'],
    ['patch', '/api/v1/applications/1/status'],
  ] as const)('%s %s is gone: /applications is read-only', async (method, path) => {
    await api[method](path).send({}).expect(404);
  });

  describe('GET /api/v1/applications', () => {
    it('lists pipeline rows, the last move first; filters by status and search', async () => {
      const a = await seedVacancy({ applyUrl: 'https://example.com/a', company: 'Acme' });
      const b = await seedVacancy({ applyUrl: 'https://example.com/b', company: 'Beta Corp' });
      await seedVacancy({ applyUrl: 'https://example.com/c', company: 'Not Applied' });
      await apply(a);
      await apply(b, { status: 'REJECTED' });

      const all = await api.get('/api/v1/applications').expect(200);
      expect(all.body.total).toBe(2);
      expect(all.body.items.map((i: { company: string }) => i.company)).toEqual([
        'Beta Corp',
        'Acme',
      ]);

      const rejected = await api.get('/api/v1/applications?status=REJECTED').expect(200);
      expect(rejected.body.total).toBe(1);
      expect(rejected.body.items[0].company).toBe('Beta Corp');

      const searched = await api.get('/api/v1/applications?search=beta').expect(200);
      expect(searched.body.total).toBe(1);
    });

    it('carries the derived companyMatchCount, counted over every vacancy', async () => {
      const a = await seedVacancy({ company: 'Acme' });
      await seedVacancy({ company: 'Acme Polska' }); // not applied to — still counted
      await apply(a);

      const res = await api.get('/api/v1/applications').expect(200);
      expect(res.body.items[0].companyMatchCount).toBe(2);
    });

    it('filters by ?sameCompanyAs=, whatever the spelling', async () => {
      const a = await seedVacancy({ company: 'Acme' });
      const b = await seedVacancy({ company: 'Acme Polska' });
      const c = await seedVacancy({ company: 'Beta Corp' });
      for (const vacancyId of [a, b, c]) {
        await apply(vacancyId);
      }

      const res = await api.get('/api/v1/applications?sameCompanyAs=acme%20polska').expect(200);
      expect(res.body.items.map((i: { id: number }) => i.id).sort()).toEqual([a, b].sort());
    });

    it('filters by ?state=, flags timedOut, and pages by ?cursor=', async () => {
      const a = await seedVacancy({ applyUrl: 'https://example.com/a', company: 'Acme' });
      const b = await seedVacancy({ applyUrl: 'https://example.com/b', company: 'Beta Corp' });
      await apply(a);
      await apply(b);
      await prisma.vacancy.update({
        where: { id: a },
        data: { statusChangedAt: new Date(Date.now() - 40 * 86_400_000) },
      });

      const timedOut = await api.get('/api/v1/applications?state=timedOut').expect(200);
      expect(timedOut.body).toMatchObject({ total: 1, nextCursor: null });
      expect(timedOut.body.items).toMatchObject([{ id: a, timedOut: true }]);
      const active = await api.get('/api/v1/applications?state=active&status=APPLIED').expect(200);
      expect(active.body.items).toMatchObject([{ id: b, timedOut: false }]);

      const first = await api.get('/api/v1/applications?limit=1').expect(200);
      expect(first.body.nextCursor).toBe(b);
      const second = await api
        .get(`/api/v1/applications?limit=1&cursor=${first.body.nextCursor}`)
        .expect(200);
      expect(second.body).toMatchObject({ items: [{ id: a }], total: 2, nextCursor: null });
    });

    it('filters the pipeline by ?tag=', async () => {
      const a = await seedVacancy({ applyUrl: 'https://example.com/a', tags: ['A'] });
      const b = await seedVacancy({ applyUrl: 'https://example.com/b', tags: ['B'] });
      const c = await seedVacancy({ applyUrl: 'https://example.com/c' });
      for (const vacancyId of [a, b, c]) {
        await apply(vacancyId);
      }
      const { body: tags } = await api.get('/api/v1/tags').expect(200);
      const tagIds = tags
        .filter((tag: { name: string }) => ['A', 'B'].includes(tag.name))
        .map((tag: { id: number }) => tag.id);

      const res = await api.get(`/api/v1/applications?tag=${tagIds.join(',')}`).expect(200);
      expect(res.body.items.map((i: { id: number }) => i.id).sort()).toEqual([a, b].sort());
      expect(res.body.total).toBe(2);
      await api.get('/api/v1/applications?tag=a').expect(400);
    });

    it('takes 20 ids in ?tag= and 400s for 21', async () => {
      const tag = (count: number) => Array.from({ length: count }, (_, i) => i + 1).join(',');

      await api.get(`/api/v1/applications?tag=${tag(20)}`).expect(200);
      await api.get(`/api/v1/applications?tag=${tag(21)}`).expect(400);
    });

    it('400s for limit above 100, a status outside the pipeline, or a bad state', async () => {
      await api.get('/api/v1/applications?limit=100').expect(200);
      await api.get('/api/v1/applications?limit=101').expect(400);
      await api.get('/api/v1/applications?status=DECLINED').expect(400);
      await api.get('/api/v1/applications?state=TIMEOUT').expect(400);
    });

    it('takes every sort of its own; 400s on any other', async () => {
      for (const sort of APPLICATION_SORTS) {
        await api.get(`/api/v1/applications?sort=${sort}`).expect(200);
      }
      // A sort of /vacancies only: this table has no recommendation column.
      await api.get('/api/v1/applications?sort=recommended').expect(400);
    });

    describe('?status= lists, ?recommendation=, the score and last-move ranges', () => {
      const companies = async (query: string) => {
        const { body } = await api.get(`/api/v1/applications?sort=oldest&${query}`).expect(200);
        return body.items.map((item: { company: string }) => item.company);
      };

      beforeEach(async () => {
        for (const [company, status, recommendation, matchScore, statusChangedAt] of [
          ['Low', 'APPLIED', 'SKIP', 30, '2026-09-01T10:00:00.000Z'],
          ['Mid', 'INTERVIEW', 'APPLY_WITH_CAVEATS', 60, '2026-09-02T10:00:00.000Z'],
          ['High', 'REJECTED', 'APPLY', 90, '2026-09-03T10:00:00.000Z'],
        ] as const) {
          const id = await seedVacancy({
            company,
            recommendation,
            matchScore,
            applyUrl: `https://example.com/f/${company}`,
          });
          await apply(id, { status });
          await prisma.vacancy.update({ where: { id }, data: { statusChangedAt } });
        }
      });

      it('filters by one value, or any of a comma-separated list', async () => {
        expect(await companies('status=INTERVIEW')).toEqual(['Mid']);
        expect(await companies('status=APPLIED,REJECTED')).toEqual(['Low', 'High']);
        expect(await companies('recommendation=SKIP')).toEqual(['Low']);
        expect(await companies('recommendation=SKIP,APPLY')).toEqual(['Low', 'High']);
      });

      it('filters by the score and date bounds, beside state', async () => {
        expect(await companies('minScore=60')).toEqual(['Mid', 'High']);
        expect(await companies('minScore=30&maxScore=60')).toEqual(['Low', 'Mid']);
        expect(await companies('movedFrom=2026-09-02T10:00:00.000Z')).toEqual(['Mid', 'High']);
        expect(await companies('movedTo=2026-09-02T10:00:00.000Z')).toEqual(['Low']);
        expect(await companies('state=timedOut&minScore=60')).toEqual(['Mid']);
      });

      it.each([
        'status=',
        'status=APPLIED,DECLINED',
        'recommendation=SKIP,MAYBE',
        'minScore=',
        'minScore=-1',
        'maxScore=101',
        'movedFrom=2026-09-02',
        'movedTo=',
      ])('400 on ?%s', async (query) => {
        await api.get(`/api/v1/applications?${query}`).expect(400);
      });
    });
  });

  // The pipeline moves through the one status route (phase 10); /applications reads it.
  describe('PATCH /api/v1/vacancies/:id/status on an application', () => {
    it('moves it; the applied date stays the journal APPLIED row', async () => {
      const id = await apply(await seedVacancy());
      const applied = await readApplication(id);
      await api.patch(`/api/v1/vacancies/${id}/status`).send({ status: 'INTERVIEW' }).expect(204);
      const body = await readApplication(id);
      expect(body.status).toBe('INTERVIEW');
      expect(new Date(body.statusChangedAt).getTime()).toBeGreaterThanOrEqual(
        new Date(applied.statusChangedAt).getTime(),
      );
      expect(body.appliedAt).toBe(applied.appliedAt);
      expect(notes(body)).toEqual([ANALYZED]);
    });

    it('turns each comment into a dated USER comment, oldest first', async () => {
      const id = await apply(await seedVacancy());
      const move = (body: object) =>
        api.patch(`/api/v1/vacancies/${id}/status`).send(body).expect(204);

      await move({ status: 'ACTION_NEEDED', comment: 'Recruiter called.' });
      await move({ status: 'INTERVIEW', comment: 'Interview on 20.09.' });
      await move({ status: 'OFFER' });
      const body = await readApplication(id);
      expect(notes(body)).toEqual([
        ANALYZED,
        ['USER', 'Recruiter called.'],
        ['USER', 'Interview on 20.09.'],
      ]);
      expect(typeof body.comments[1].createdAt).toBe('string');
    });

    // Not statuses: the enum refuses them.
    it.each(['MAYBE', 'REPLIED', 'RECRUITER_SCREEN'])('400s for the status %s', async (status) => {
      const vacancyId = await apply(await seedVacancy());
      await api.patch(`/api/v1/vacancies/${vacancyId}/status`).send({ status }).expect(400);
    });
  });

  describe('PATCH /api/v1/vacancies/:id', () => {
    it('204; edits the given fields, leaves the rest, and adds the comment', async () => {
      const id = await apply(await seedVacancy(), {
        salaryInApplication: '100 PLN/h',
        comment: 'Old',
      });

      const res = await api
        .patch(`/api/v1/vacancies/${id}`)
        .send({ usedTailoredResume: true, sentCoverLetter: true, comment: 'New', status: 'OFFER' })
        .expect(204);
      expect(res.text).toBe('');
      const body = await readApplication(id);
      expect(body).toMatchObject({
        salaryInApplication: '100 PLN/h',
        usedTailoredResume: true,
        sentCoverLetter: true,
        // not a field of this DTO — stripped by whitelist, so the status stays
        status: 'APPLIED',
      });
      expect(notes(body)).toEqual([ANALYZED, ['USER', 'Old'], ['USER', 'New']]);
    });

    it('400s on a flag sent as null: it has no empty value to clear to', async () => {
      const id = await apply(await seedVacancy());
      await api.patch(`/api/v1/vacancies/${id}`).send({ usedTailoredResume: null }).expect(400);
      await api.patch(`/api/v1/vacancies/${id}`).send({ sentCoverLetter: null }).expect(400);
    });

    it('clears a field sent as null', async () => {
      const id = await apply(await seedVacancy(), { salaryInApplication: '100 PLN/h' });
      await api.patch(`/api/v1/vacancies/${id}`).send({ salaryInApplication: null }).expect(204);
      expect((await readApplication(id)).salaryInApplication).toBeNull();
    });

    it('404s for an unknown id; 400s on a bad field', async () => {
      await api.patch('/api/v1/vacancies/999999').send({ comment: 'x' }).expect(404);
      const id = await apply(await seedVacancy());
      await api.patch(`/api/v1/vacancies/${id}`).send({ usedTailoredResume: 'yes' }).expect(400);
      await api.patch(`/api/v1/vacancies/${id}`).send({ sentCoverLetter: 'yes' }).expect(400);
    });
  });
});
