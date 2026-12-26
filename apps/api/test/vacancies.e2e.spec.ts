import 'reflect-metadata';
import {
  ANALYSIS_BATCH_MAX,
  getPrisma,
  MAX_LENGTH,
  POSTING_TEXTS_MAX,
  VACANCY_SORTS,
  VacancyIntakeService,
} from '@job-search-copilot/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  type Api,
  analysedVacancy,
  createApiKey,
  createTestApp,
  deleteTestUsers,
  deleteTestVacancies,
  signedInAgent,
} from './test-app';

// End-to-end: boots the real Nest app (same ValidationPipe as setup-app.ts) against
// the real test database, and hits it over HTTP via supertest. This is what
// actually exercises DTO validation + the class-validator/class-transformer
// pipeline, which a controller-only unit test with a mocked service would miss.
describe('Vacancies (e2e)', () => {
  let app: NestExpressApplication;
  let api: Api;
  const prisma = getPrisma();

  /** A vacancy intake took in (NEW, unanalysed, no text); returns its id. */
  async function queued(url: string): Promise<number> {
    return (
      await new VacancyIntakeService(prisma).intake(api.userId, {
        applyUrl: url,
        company: 'Queued Co',
        title: url,
      })
    ).id;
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

  it('has no POST /vacancies nor POST /vacancies/:id/analysis: 404', async () => {
    const id = await queued('https://example.com/q/1');
    const analysis = { matchScore: 30, recommendation: 'SKIP', estimationComment: 'Backend.' };
    await api
      .post('/api/v1/vacancies')
      .send({ ...analysis, applyUrl: 'https://a.com/1' })
      .expect(404);
    await api.post(`/api/v1/vacancies/${id}/analysis`).send(analysis).expect(404);
    expect((await prisma.vacancy.findUniqueOrThrow({ where: { id } })).recommendation).toBeNull();
  });

  describe('POST /api/v1/vacancies/intake', () => {
    const intake = (items: unknown[], tags?: string[]) =>
      api.post('/api/v1/vacancies/intake').send({ tags, items });
    const entry = { applyUrl: 'https://acme.com/jobs/1', company: 'Acme', title: 'Dev' };

    it('refuses a company over MAX_LENGTH.name: 400, nothing taken in', async () => {
      await intake([{ ...entry, company: 'A'.repeat(MAX_LENGTH.name + 1) }]).expect(400);
      expect(await prisma.vacancy.count({ where: { userId: api.userId } })).toBe(0);
    });

    // A form is the one cross-site POST the session cookie still rides on: not parsed.
    it('refuses a form body (no urlencoded parser): 400, nothing taken in', async () => {
      await api
        .post('/api/v1/vacancies/intake')
        .type('form')
        .send(
          'items[0][applyUrl]=https://acme.com/jobs/9&items[0][company]=Acme&items[0][title]=Dev',
        )
        .expect(400);
      expect(await prisma.vacancy.count({ where: { userId: api.userId } })).toBe(0);
    });

    it('answers one result per entry in order: a duplicate by url only, the same name under a new link created', async () => {
      const raw = 'https://pl.linkedin.com/jobs/view/dev-at-acme-3900000001?trk=x';
      const first = await intake(
        [{ applyUrl: raw, company: 'Acme Sp. z o.o.', title: 'Senior Dev', source: 'linkedin' }],
        ['Remote'],
      ).expect(200);
      const stored = await prisma.vacancy.findFirstOrThrow({ where: { userId: api.userId } });
      expect(first.body).toEqual({
        items: [{ applyUrl: raw, outcome: 'created', id: stored.id, needsText: true }],
      });
      expect(stored).toMatchObject({
        applyUrl: 'https://www.linkedin.com/jobs/view/3900000001',
        status: 'NEW',
        recommendation: null,
        source: 'linkedin',
        fullText: null,
      });

      const again = await intake(
        [
          { applyUrl: 'https://www.linkedin.com/jobs/view/3900000001/', company: 'X', title: 'Y' },
          { applyUrl: 'https://acme.com/careers/42', company: 'Acme', title: 'Senior Dev!' },
        ],
        ['EU'],
      ).expect(200);
      expect(again.body.items).toEqual([
        {
          applyUrl: 'https://www.linkedin.com/jobs/view/3900000001/',
          outcome: 'duplicate',
          id: stored.id,
          needsText: true,
        },
        {
          applyUrl: 'https://acme.com/careers/42',
          outcome: 'created',
          id: expect.any(Number),
          needsText: true,
        },
      ]);
      expect(again.body.items[1].id).not.toBe(stored.id);
      expect(await prisma.vacancy.count({ where: { userId: api.userId } })).toBe(2);
      const { body } = await api.get(`/api/v1/vacancies/${stored.id}`).expect(200);
      expect(body.tags.map((tag: { name: string }) => tag.name)).toEqual(['Remote']);
    });

    it('400s on a missing or blank company or title, a non-URL, an empty or oversized batch', async () => {
      for (const bad of [
        { ...entry, company: undefined },
        { ...entry, title: undefined },
        { ...entry, title: '  ' },
        { ...entry, applyUrl: undefined },
        { ...entry, applyUrl: 'acme.com/jobs/1' },
        { ...entry, applyUrl: 'javascript:alert(1)' },
        { ...entry, applyUrl: 'ftp://acme.com/jobs/1' },
      ]) {
        await intake([bad]).expect(400);
      }
      await intake([]).expect(400);
      await intake(
        Array.from({ length: 101 }, (_, i) => ({ ...entry, applyUrl: `https://a.com/${i}` })),
      ).expect(400);
      await intake([entry], ['A'.repeat(MAX_LENGTH.tag + 1)]).expect(422);
      expect(await prisma.vacancy.count({ where: { userId: api.userId } })).toBe(0);
    });
  });

  describe('POST /api/v1/vacancies/text', () => {
    const saveTexts = (items: unknown[]) => api.post('/api/v1/vacancies/text').send({ items });
    const fullText = 'The posting. '.padEnd(200, 'x');

    it('saves a text by id and skips the rest: 200 { saved, skipped }, no status moved', async () => {
      const [empty, short] = [
        await queued('https://acme.com/t/1'),
        await queued('https://acme.com/t/2'),
      ];
      const res = await saveTexts([
        { id: empty, fullText },
        { id: short, fullText: 'Sign in.' },
        { id: 2_000_000_000, fullText },
      ]).expect(200);

      expect(res.body).toEqual({ saved: [empty], skipped: [short, 2_000_000_000] });
      expect((await api.get(`/api/v1/vacancies/${empty}`).expect(200)).body).toMatchObject({
        fullText,
        status: 'NEW',
      });
      expect((await saveTexts([{ id: empty, fullText: `${fullText}!` }]).expect(200)).body).toEqual(
        {
          saved: [],
          skipped: [empty],
        },
      );
    });

    it('400s over POSTING_TEXTS_MAX items, on a repeated id, an empty batch or a bad id', async () => {
      const id = await queued('https://acme.com/t/3');
      await saveTexts(
        Array.from({ length: POSTING_TEXTS_MAX + 1 }, (_, i) => ({ id: i + 1, fullText })),
      ).expect(400);
      await saveTexts([
        { id, fullText },
        { id, fullText },
      ]).expect(400);
      await saveTexts([]).expect(400);
      await saveTexts([{ id: 'abc', fullText }]).expect(400);
      await saveTexts([{ id, fullText: 'x'.repeat(MAX_LENGTH.fullText + 1) }]).expect(400);
      expect((await prisma.vacancy.findUniqueOrThrow({ where: { id } })).fullText).toBeNull();
    });

    it('takes POSTING_TEXTS_MAX full texts in Cyrillic, two bytes a character, under the body limit', async () => {
      const ids: number[] = [];
      for (let i = 0; i < POSTING_TEXTS_MAX; i++) ids.push(await queued(`https://acme.com/c/${i}`));
      const res = await saveTexts(
        ids.map((id) => ({ id, fullText: 'ж'.repeat(MAX_LENGTH.fullText) })),
      ).expect(200);
      expect(res.body.saved).toEqual(ids);
    });
  });

  describe('POST /api/v1/vacancies/unavailable', () => {
    const mark = (items: unknown[]) => api.post('/api/v1/vacancies/unavailable').send({ items });

    it('moves the queue, skips a row the user moved since', async () => {
      const open = await queued('https://example.com/q/1');
      const declined = await queued('https://example.com/q/2');
      await api.patch(`/api/v1/vacancies/${declined}/status`).send({ status: 'DECLINED' });

      const res = await mark([
        { id: open, reason: 'Closed on LinkedIn.' },
        { id: declined, reason: 'Closed on LinkedIn.' },
      ]).expect(200);

      expect(res.body).toEqual({ moved: [open], skipped: [declined] });
      const statuses = await prisma.vacancy.findMany({
        where: { id: { in: [open, declined] } },
        orderBy: { id: 'asc' },
        select: { status: true },
      });
      expect(statuses.map((v) => v.status)).toEqual(['UNAVAILABLE', 'DECLINED']);
    });

    it('400s on an empty batch, more than 100, or an item without a reason', async () => {
      await mark([]).expect(400);
      await mark(Array.from({ length: 101 }, (_, i) => ({ id: i + 1, reason: 'Gone.' }))).expect(
        400,
      );
      await mark([{ id: 1 }]).expect(400);
      await mark([{ id: 1, reason: '' }]).expect(400);
    });
  });

  describe('POST /api/v1/vacancies/analysis', () => {
    const analysis = { matchScore: 80, recommendation: 'APPLY', estimationComment: 'Fits.' };
    const post = (items: unknown[]) => api.post('/api/v1/vacancies/analysis').send({ items });

    it('writes a batch, in order, moving NEW by the rule', async () => {
      const a = await queued('https://example.com/q/1');
      const b = await queued('https://example.com/q/2');
      const res = await post([
        { id: b, ...analysis },
        { id: a, ...analysis, matchScore: 30, recommendation: 'SKIP' },
      ]).expect(200);
      expect(res.body).toMatchObject([
        { id: b, recommendation: 'APPLY', status: 'NOT_REVIEWED' },
        { id: a, recommendation: 'SKIP', status: 'FILTERED_OUT' },
      ]);
    });

    it('writes none of a batch with an analysed row in it: 409', async () => {
      const a = await queued('https://example.com/q/1');
      const b = await queued('https://example.com/q/2');
      await post([{ id: b, ...analysis }]).expect(200);
      const res = await post([
        { id: a, ...analysis },
        { id: b, ...analysis, matchScore: 10 },
      ]).expect(409);
      expect(res.body).toMatchObject({ statusCode: 409, error: 'AlreadyAnalysedError' });
      expect(await prisma.vacancy.findUniqueOrThrow({ where: { id: a } })).toMatchObject({
        status: 'NEW',
        recommendation: null,
      });
      expect((await prisma.vacancy.findUniqueOrThrow({ where: { id: b } })).matchScore).toBe(80);
    });

    it('404s for an unknown id; 400s on a bad body, an empty batch or more than 10', async () => {
      await post([{ id: 999999, ...analysis }]).expect(404);
      const id = await queued('https://example.com/q/1');
      await post([{ id, ...analysis, recommendation: 'MAYBE' }]).expect(400);
      await api
        .post('/api/v1/vacancies/analysis')
        .send({ analyses: [{ id, ...analysis }] })
        .expect(400);
      await post([]).expect(400);
      await post(Array.from({ length: 11 }, (_, i) => ({ id: i + 1, ...analysis }))).expect(400);
    });
  });

  describe('GET /api/v1/vacancies/batch', () => {
    it('returns the rows in ids order, each as GET /:id does', async () => {
      const a = await analysedVacancy(api.userId);
      const b = await queued('https://example.com/q/1');
      const res = await api.get(`/api/v1/vacancies/batch?ids=${b},${a.id}`).expect(200);
      expect(res.body).toEqual([
        (await api.get(`/api/v1/vacancies/${b}`)).body,
        (await api.get(`/api/v1/vacancies/${a.id}`)).body,
      ]);
      expect(res.body[1].fullText).toBe(a.fullText);
    });

    it('404s naming the unknown ids', async () => {
      const a = await analysedVacancy(api.userId);
      const res = await api.get(`/api/v1/vacancies/batch?ids=999998,${a.id},999999`).expect(404);
      expect(res.body.message).toBe('Vacancy 999998, 999999 not found');
    });

    it('400s with no ids, a bad id or over ANALYSIS_BATCH_MAX', async () => {
      await api.get('/api/v1/vacancies/batch').expect(400);
      await api.get('/api/v1/vacancies/batch?ids=').expect(400);
      await api.get('/api/v1/vacancies/batch?ids=1,abc').expect(400);
      await api.get('/api/v1/vacancies/batch?ids=0').expect(400);
      const ids = Array.from({ length: ANALYSIS_BATCH_MAX + 1 }, (_, i) => i + 1).join(',');
      await api.get(`/api/v1/vacancies/batch?ids=${ids}`).expect(400);
    });
  });

  describe('GET /api/v1/vacancies', () => {
    it('lists saved vacancies without fullText', async () => {
      await analysedVacancy(api.userId);

      const res = await api.get('/api/v1/vacancies').expect(200);
      expect(res.body.total).toBe(1);
      expect(res.body.items[0]).not.toHaveProperty('fullText');
    });

    it('filters by ?hasText=; each item carries hasText', async () => {
      await analysedVacancy(api.userId);
      const id = await queued('https://example.com/q/1');

      const without = await api.get('/api/v1/vacancies?hasText=false').expect(200);
      expect(without.body.items).toMatchObject([{ id, hasText: false }]);
      const withText = await api.get('/api/v1/vacancies?hasText=true').expect(200);
      expect(withText.body.items).toMatchObject([{ hasText: true }]);
      await api.get('/api/v1/vacancies?hasText=yes').expect(400);
    });

    it('filters by ?status=, any of a comma-separated list', async () => {
      const a = await analysedVacancy(api.userId, { applyUrl: 'https://example.com/a' });
      await analysedVacancy(api.userId, { applyUrl: 'https://example.com/b' });
      await api.patch(`/api/v1/vacancies/${a.id}/status`).send({ status: 'DECLINED' }).expect(204);

      const declined = await api.get('/api/v1/vacancies?status=DECLINED').expect(200);
      expect(declined.body.total).toBe(1);
      const either = await api.get('/api/v1/vacancies?status=NOT_REVIEWED,DECLINED').expect(200);
      expect(either.body.total).toBe(2);
      await api.get('/api/v1/vacancies?status=DECLINED,MAYBE').expect(400);
    });

    it('filters by ?tag=, any of them', async () => {
      await analysedVacancy(api.userId, { applyUrl: 'https://example.com/a', tags: ['A'] });
      await analysedVacancy(api.userId, { applyUrl: 'https://example.com/b', tags: ['B'] });
      await analysedVacancy(api.userId, { applyUrl: 'https://example.com/c' });
      const { body: tags } = await api.get('/api/v1/tags').expect(200);
      const [a, b] = ['A', 'B'].map(
        (name) => tags.find((tag: { name: string }) => tag.name === name).id,
      );
      const ids = async (query: string) =>
        (await api.get(`/api/v1/vacancies?${query}`).expect(200)).body.items.map(
          (item: { id: number }) => item.id,
        );

      const either = await ids(`tag=${a},${b}`);
      expect(either).toHaveLength(2);
      expect(await ids(`tag=${a}&tag=${b}`)).toEqual(either);
      expect(await ids('')).toHaveLength(3);
      for (const junk of ['a', '0', '-1']) {
        await api.get(`/api/v1/vacancies?tag=${junk}`).expect(400);
      }
    });

    it('takes 20 ids in ?tag= and 400s for 21', async () => {
      const tag = (count: number) => Array.from({ length: count }, (_, i) => i + 1).join(',');

      await api.get(`/api/v1/vacancies?tag=${tag(20)}`).expect(200);
      await api.get(`/api/v1/vacancies?tag=${tag(21)}`).expect(400);
    });

    it('rejects limit above 100 with 400', async () => {
      await api.get('/api/v1/vacancies?limit=100').expect(200);
      await api.get('/api/v1/vacancies?limit=101').expect(400);
    });

    describe('?applyUrl=', () => {
      const byUrls = (urls: string[]) =>
        `/api/v1/vacancies?${new URLSearchParams(urls.map((url) => ['applyUrl', url]))}`;

      it('lists by repeated applyUrl with an API key', async () => {
        const { key, userId } = await createApiKey(app);
        const a = await analysedVacancy(userId, {
          applyUrl: 'https://www.linkedin.com/jobs/view/1234567890',
        });
        const b = await analysedVacancy(userId, { applyUrl: 'https://example.com/b' });
        await analysedVacancy(userId, { applyUrl: 'https://example.com/c' });

        const { body } = await request(app.getHttpServer())
          .get(
            `${byUrls([
              'https://pl.linkedin.com/jobs/view/1234567890/?trk=public_jobs',
              'https://example.com/b',
              'https://example.com/zzz',
            ])}&limit=100`,
          )
          .set('Authorization', `Bearer ${key}`)
          .expect(200);
        expect(body.items.map((i: { id: number }) => i.id).sort()).toEqual([a.id, b.id].sort());
        // The stored canonical url, not the one sent: what the extension maps back by.
        expect(body.items).toContainEqual(
          expect.objectContaining({
            id: a.id,
            applyUrl: 'https://www.linkedin.com/jobs/view/1234567890',
            status: 'NOT_REVIEWED',
            matchScore: 80,
            recommendation: 'APPLY',
          }),
        );
      });

      it('takes a single applyUrl', async () => {
        const a = await analysedVacancy(api.userId, { applyUrl: 'https://example.com/a' });
        await analysedVacancy(api.userId, { applyUrl: 'https://example.com/b' });
        const { body } = await api.get(byUrls(['https://example.com/a'])).expect(200);
        expect(body.items).toMatchObject([{ id: a.id }]);
      });

      it('keeps a comma inside a url', async () => {
        const a = await analysedVacancy(api.userId, { applyUrl: 'https://example.com/a,b' });
        // What a split on the comma would find instead.
        await analysedVacancy(api.userId, { applyUrl: 'https://example.com/a' });
        const { body } = await api.get(byUrls(['https://example.com/a,b'])).expect(200);
        expect(body.items).toMatchObject([{ id: a.id }]);
      });

      it('400 on an empty applyUrl or one over MAX_LENGTH.url', async () => {
        await api.get('/api/v1/vacancies?applyUrl=').expect(400);
        const long = `https://e.co/${'a'.repeat(MAX_LENGTH.url)}`;
        await api.get(byUrls(['https://e.co/ok', long])).expect(400);
      });

      it('400 on 101 urls', async () => {
        const urls = Array.from({ length: 101 }, (_, i) => `https://e.co/${i}`);
        await api.get(byUrls(urls)).expect(400);
        await api.get(byUrls(urls.slice(0, 100))).expect(200);
      });
    });

    it('pages by ?cursor= in ?sort=recommended order', async () => {
      for (const [n, recommendation, matchScore] of [
        [1, 'SKIP', 90],
        [2, 'APPLY', 60],
        [3, 'APPLY_WITH_CAVEATS', 70],
      ] as const) {
        await analysedVacancy(api.userId, {
          company: `Co ${n}`,
          applyUrl: `https://example.com/p/${n}`,
          recommendation,
          matchScore,
        });
      }

      const first = await api.get('/api/v1/vacancies?sort=recommended&limit=2').expect(200);
      expect(first.body.items.map((item: { company: string }) => item.company)).toEqual([
        'Co 2',
        'Co 3',
      ]);
      expect(first.body).toMatchObject({ total: 3, nextCursor: first.body.items[1].id });

      const next = await api
        .get(`/api/v1/vacancies?sort=recommended&limit=2&cursor=${first.body.nextCursor}`)
        .expect(200);
      expect(next.body).toMatchObject({ items: [{ company: 'Co 1' }], total: 3, nextCursor: null });
    });

    it('takes every sort; 400s on a bad cursor or an unknown sort', async () => {
      for (const sort of VACANCY_SORTS) {
        await api.get(`/api/v1/vacancies?sort=${sort}`).expect(200);
      }
      await api.get('/api/v1/vacancies?cursor=abc').expect(400);
      await api.get('/api/v1/vacancies?sort=company').expect(400);
    });

    describe('?recommendation=, ?minScore= / ?maxScore=, ?addedFrom= / ?addedTo=', () => {
      const companies = async (query: string) => {
        const { body } = await api.get(`/api/v1/vacancies?sort=oldest&${query}`).expect(200);
        return body.items.map((item: { company: string }) => item.company);
      };

      beforeEach(async () => {
        for (const [company, recommendation, matchScore, createdAt] of [
          ['Low', 'SKIP', 30, '2026-09-01T10:00:00.000Z'],
          ['Mid', 'APPLY_WITH_CAVEATS', 60, '2026-09-02T10:00:00.000Z'],
          ['High', 'APPLY', 90, '2026-09-03T10:00:00.000Z'],
        ] as const) {
          const { id } = await analysedVacancy(api.userId, {
            company,
            recommendation,
            matchScore,
            applyUrl: `https://example.com/f/${company}`,
          });
          await prisma.vacancy.update({ where: { id }, data: { createdAt } });
        }
      });

      it('filters by one recommendation, or any of a comma-separated list', async () => {
        expect(await companies('recommendation=SKIP')).toEqual(['Low']);
        expect(await companies('recommendation=SKIP,APPLY')).toEqual(['Low', 'High']);
      });

      it('filters by the score and date bounds', async () => {
        expect(await companies('minScore=60')).toEqual(['Mid', 'High']);
        expect(await companies('minScore=30&maxScore=60')).toEqual(['Low', 'Mid']);
        expect(await companies('addedFrom=2026-09-02T10:00:00.000Z')).toEqual(['Mid', 'High']);
        expect(await companies('addedTo=2026-09-02T10:00:00.000Z')).toEqual(['Low']);
        // An offset counts: this is 10:00 UTC.
        expect(
          await companies(`addedFrom=${encodeURIComponent('2026-09-03T12:00:00+02:00')}`),
        ).toEqual(['High']);
      });

      it.each([
        'recommendation=',
        'recommendation=SKIP,MAYBE',
        'minScore=',
        'minScore=%20',
        'minScore=abc',
        'minScore=-1',
        'maxScore=101',
        'maxScore=59.5',
        'addedFrom=',
        'addedFrom=today',
        // No zone: whose midnight?
        'addedFrom=2026-09-02',
        'addedTo=2026-09-02T10:00:00',
        'addedTo=2026-02-31T10:00:00Z',
        'addedTo=0000-01-01T00:00:00Z',
      ])('400 on ?%s', async (query) => {
        await api.get(`/api/v1/vacancies?${query}`).expect(400);
      });
    });

    it('filters by ?search= on either the company or the title', async () => {
      await analysedVacancy(api.userId);
      await analysedVacancy(api.userId, {
        company: 'Beta Corp',
        title: 'Frontend Lead',
        applyUrl: 'https://example.com/jobs/2',
        recommendation: 'SKIP',
      });

      const byCompany = await api.get('/api/v1/vacancies?search=ACME').expect(200);
      expect(byCompany.body.total).toBe(1);
      expect(byCompany.body.items[0].company).toBe('Acme');

      const byTitle = await api.get('/api/v1/vacancies?search=frontend').expect(200);
      expect(byTitle.body.total).toBe(1);
      expect(byTitle.body.items[0].title).toBe('Frontend Lead');
    });

    it('treats a LIKE metacharacter in ?search= as a literal', async () => {
      await analysedVacancy(api.userId);

      // Unescaped, `%` is a wildcard and this matches every row in the table.
      const res = await api
        .get('/api/v1/vacancies?search=%25') // %25 is a URL-encoded '%'
        .expect(200);

      expect(res.body.total).toBe(0);
    });

    it('ANDs ?search= with the other query filters', async () => {
      await analysedVacancy(api.userId);

      const res = await api.get('/api/v1/vacancies?search=acme&recommendation=SKIP').expect(200);
      expect(res.body.total).toBe(0);
    });

    it('carries the derived companyMatchCount, counted across the whole table', async () => {
      await analysedVacancy(api.userId);
      await analysedVacancy(api.userId, {
        title: 'Data Engineer',
        applyUrl: 'https://example.com/jobs/3',
      });

      // limit=1: the count still spans both Acme rows, so it is a property of the
      // row, not of the page it arrived on.
      const res = await api.get('/api/v1/vacancies?company=Acme&limit=1').expect(200);

      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0].companyMatchCount).toBe(2);
    });

    it('lists every spelling of a company with ?sameCompanyAs=', async () => {
      await analysedVacancy(api.userId);
      await analysedVacancy(api.userId, {
        company: 'Acme Polska',
        applyUrl: 'https://example.com/jobs/4',
      });

      for (const name of ['Acme', 'Acme Polska']) {
        const res = await api
          .get(`/api/v1/vacancies?sameCompanyAs=${encodeURIComponent(name)}`)
          .expect(200);
        expect(res.body.total).toBe(2);
      }
    });
  });

  describe('GET /api/v1/vacancies/:id', () => {
    it('404s for an unknown id', async () => {
      await api.get('/api/v1/vacancies/999999').expect(404);
    });

    it('returns the full record, including fullText, for a known id', async () => {
      const created = await analysedVacancy(api.userId);
      const res = await api.get(`/api/v1/vacancies/${created.id}`).expect(200);
      expect(res.body.fullText).toBe(created.fullText);
      expect(res.body.estimationComment).toBe('Strong match.');
      expect(res.body.timeline).toEqual([
        { status: 'NEW', createdAt: res.body.statusChangedAt },
        { status: 'NOT_REVIEWED', createdAt: res.body.statusChangedAt },
      ]);
    });
  });

  describe('POST /api/v1/vacancies/:id/comments', () => {
    it('adds a USER comment to an unapplied vacancy: 204, no body, no status moved', async () => {
      const id = await queued('https://acme.com/c/1');
      const res = await api
        .post(`/api/v1/vacancies/${id}/comments`)
        .send({ body: 'Ask about the rate.' })
        .expect(204);
      expect(res.text).toBe('');
      const { body } = await api.get(`/api/v1/vacancies/${id}`).expect(200);
      expect(body.status).toBe('NEW');
      expect(body.comments.at(-1)).toMatchObject({ body: 'Ask about the rate.', source: 'USER' });
    });

    it('422s on a blank body, 400s on a missing or oversized one, 404s on an unknown id', async () => {
      const id = await queued('https://acme.com/c/2');
      const post = (body: object, vacancyId = id) =>
        api.post(`/api/v1/vacancies/${vacancyId}/comments`).send(body);
      await post({ body: '   ' }).expect(422);
      await post({}).expect(400);
      await post({ body: 'x'.repeat(MAX_LENGTH.note + 1) }).expect(400);
      await post({ body: 'Hi.' }, 999_999).expect(404);
      const { body } = await api.get(`/api/v1/vacancies/${id}`).expect(200);
      expect(body.comments).toEqual([]);
    });
  });

  describe('PATCH /api/v1/vacancies/:id/status', () => {
    it('404s for an unknown id', async () => {
      await api.patch('/api/v1/vacancies/999999/status').send({ status: 'DECLINED' }).expect(404);
    });

    it('updates the status for a known id: 204, no body', async () => {
      const created = await analysedVacancy(api.userId);
      const res = await api
        .patch(`/api/v1/vacancies/${created.id}/status`)
        .send({ status: 'SAVED_FOR_LATER' })
        .expect(204);
      expect(res.text).toBe('');
      const { body } = await api.get(`/api/v1/vacancies/${created.id}`).expect(200);
      expect(body.status).toBe('SAVED_FOR_LATER');
    });

    it('adds the comment as a USER comment with the move', async () => {
      const created = await analysedVacancy(api.userId);
      await api
        .patch(`/api/v1/vacancies/${created.id}/status`)
        .send({ status: 'SAVED_FOR_LATER', comment: 'After the holidays.' })
        .expect(204);
      const { body } = await api.get(`/api/v1/vacancies/${created.id}`).expect(200);
      expect(body.status).toBe('SAVED_FOR_LATER');
      expect(body.comments.at(-1)).toMatchObject({
        source: 'USER',
        body: 'After the holidays.',
      });
      await api
        .patch(`/api/v1/vacancies/${created.id}/status`)
        .send({ status: 'DECLINED', comment: 42 })
        .expect(400);
    });

    it('sets UNAVAILABLE, and filters by it', async () => {
      const created = await analysedVacancy(api.userId);
      await api
        .patch(`/api/v1/vacancies/${created.id}/status`)
        .send({ status: 'UNAVAILABLE' })
        .expect(204);
      const listed = await api.get('/api/v1/vacancies?status=UNAVAILABLE').expect(200);
      expect(listed.body.total).toBe(1);
    });

    it('refuses a repeated triage status with 422', async () => {
      const created = await analysedVacancy(api.userId);
      const res = await api
        .patch(`/api/v1/vacancies/${created.id}/status`)
        .send({ status: 'NOT_REVIEWED' })
        .expect(422);
      expect(res.body.error).toBe('SameStatusError');
    });

    it('sets an unanalysed vacancy back to NEW; an analysed one is a 422', async () => {
      const id = await queued('https://example.com/jobs/queued');
      await api
        .patch(`/api/v1/vacancies/${id}/status`)
        .send({ status: 'FILTERED_OUT' })
        .expect(204);
      await api.patch(`/api/v1/vacancies/${id}/status`).send({ status: 'NEW' }).expect(204);
      const back = await api.get(`/api/v1/vacancies/${id}`).expect(200);
      expect(back.body.status).toBe('NEW');

      // Saved with an analysis: the CHECK would make it a 500, core refuses it first.
      const created = await analysedVacancy(api.userId);
      const res = await api
        .patch(`/api/v1/vacancies/${created.id}/status`)
        .send({ status: 'NEW' })
        .expect(422);
      expect(res.body.error).toBe('AnalysedNotNewError');
    });

    it('rejects an invalid status with 400', async () => {
      const created = await analysedVacancy(api.userId);
      await api
        .patch(`/api/v1/vacancies/${created.id}/status`)
        .send({ status: 'MAYBE' })
        .expect(400);
    });
  });
});
