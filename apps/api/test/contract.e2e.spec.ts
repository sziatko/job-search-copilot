import 'reflect-metadata';
import {
  getPrisma,
  RECENT_STATUSES,
  TagTone,
  VacancyIntakeService,
} from '@job-search-copilot/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// The web's own schemas, imported as they are (the `@` alias in vitest.config.mts) —
// what its api.ts files parse each response with.
import { applicationPageSchema, applicationSortSchema } from '@/lib/applications/types';
import { recentStatusSchema, statsSchema } from '@/lib/stats/types';
import { tagListSchema, tagRefSchema, tagToneSchema } from '@/lib/tags/types';
import { vacancyDetailSchema, vacancyPageSchema, vacancySortSchema } from '@/lib/vacancies/types';
import {
  type Api,
  analysedVacancy,
  createTestApp,
  deleteTestUsers,
  deleteTestVacancies,
  signedInAgent,
} from './test-app';

/**
 * The web↔API contract (invariant 5): the web's zod schemas are hand-written, and its
 * MSW handlers serve what its tests made up, so a renamed API field leaves both suites
 * green. Here every response the web parses goes through the web's schema.
 */
describe('Web↔API contract (e2e)', () => {
  let app: NestExpressApplication;
  let api: Api;
  const prisma = getPrisma();
  /** The three shapes: no analysis and no text, no analysis with text, analysed. */
  let bare: number;
  let textOnly: number;
  let full: number;

  // `schema.parse` as the web's parseResponse does; a mismatch throws zod's issues. An
  // empty page passes any item schema, so a page must carry rows.
  function parsesPage(
    schema: typeof vacancyPageSchema | typeof applicationPageSchema,
    body: unknown,
  ) {
    expect(schema.parse(body).items.length).toBeGreaterThan(0);
  }

  async function intake(url: string, company: string, fullText?: string): Promise<number> {
    const intake = new VacancyIntakeService(prisma);
    const { id } = await intake.intake(api.userId, {
      applyUrl: url,
      company,
      title: 'Frontend Engineer',
    });
    if (fullText) await intake.saveTexts(api.userId, [{ id, fullText }]);
    return id;
  }

  beforeAll(async () => {
    app = await createTestApp();
    api = await signedInAgent(app);
  });

  beforeEach(async () => {
    bare = await intake('https://example.com/jobs/bare', 'Acme');
    textOnly = await intake('https://example.com/jobs/text', 'Acme Polska', 'Posting. '.repeat(30));
    full = (
      await analysedVacancy(api.userId, {
        company: 'Beta Corp',
        applyUrl: 'https://example.com/jobs/full',
      })
    ).id;
  });

  afterEach(deleteTestVacancies);

  afterAll(async () => {
    await deleteTestUsers();
    await app.close();
    await prisma.$disconnect();
  });

  it('GET /vacancies: vacancyPageSchema, unfiltered and with each filter the web sends', async () => {
    const all = await api.get('/api/v1/vacancies?limit=100').expect(200);
    parsesPage(vacancyPageSchema, all.body);
    expect(all.body.total).toBe(3);

    for (const query of [
      'status=NEW,NOT_REVIEWED',
      'search=acme',
      'sameCompanyAs=acme',
      'hasText=true',
      'hasText=false',
      'recommendation=APPLY,SKIP',
      'minScore=80&maxScore=100',
      'addedFrom=2026-01-01T00:00:00.000Z&addedTo=2100-01-01T00:00:00.000Z',
      ...vacancySortSchema.options.map((sort) => `sort=${sort}`),
    ]) {
      const res = await api.get(`/api/v1/vacancies?limit=100&${query}`).expect(200);
      parsesPage(vacancyPageSchema, res.body);
    }
  });

  it('GET /vacancies/:id: vacancyDetailSchema for each shape', async () => {
    await api
      .patch(`/api/v1/vacancies/${full}/status`)
      .send({ status: 'SAVED_FOR_LATER', comment: 'Later.' })
      .expect(204);
    for (const id of [bare, textOnly, full]) {
      const res = await api.get(`/api/v1/vacancies/${id}`).expect(200);
      vacancyDetailSchema.parse(res.body);
    }
  });

  it('the web knows every tag colour the database has', () => {
    expect([...tagToneSchema.options].sort()).toEqual(Object.values(TagTone).sort());
  });

  it("the feed's statuses are core's, in its order", () => {
    expect([...recentStatusSchema.options]).toEqual([...RECENT_STATUSES]);
  });

  it('GET, POST and PATCH /tags: their schemas', async () => {
    const created = await api
      .post('/api/v1/tags')
      .send({ name: 'On-site', tone: 'AMBER' })
      .expect(201);
    expect(tagRefSchema.parse(created.body).tone).toBe('AMBER');

    const list = await api.get('/api/v1/tags').expect(200);
    expect(tagListSchema.parse(list.body)).toEqual([
      { id: created.body.id, name: 'On-site', tone: 'AMBER', vacancyCount: 0 },
    ]);

    const updated = await api
      .patch(`/api/v1/tags/${created.body.id}`)
      .send({ name: 'Onsite', tone: 'RED' })
      .expect(200);
    expect(tagRefSchema.parse(updated.body)).toEqual({
      id: created.body.id,
      name: 'Onsite',
      tone: 'RED',
    });
  });

  it('the applications endpoints and /stats: their schemas', async () => {
    // An analysed one in APPLIED, an unanalysed one set straight past it (no appliedAt).
    await api
      .post(`/api/v1/vacancies/${full}/apply`)
      .send({ salaryInApplication: '100 PLN/h', comment: 'Sent.' })
      .expect(204);
    await api.post(`/api/v1/vacancies/${bare}/apply`).send({ status: 'INTERVIEW' }).expect(204);
    // The vacancy list carries the application, and null for a row not in the pipeline.
    const list = await api.get('/api/v1/vacancies?limit=100').expect(200);
    const application = new Map(
      vacancyPageSchema.parse(list.body).items.map((item) => [item.id, item.application]),
    );
    expect(application.get(full)).toEqual({
      salaryInApplication: '100 PLN/h',
      usedTailoredResume: false,
      sentCoverLetter: false,
      timedOut: false,
    });
    expect(application.get(textOnly)).toBeNull();
    // One timed out, so `state=timedOut` has a row.
    await prisma.vacancy.update({
      where: { id: bare },
      data: { statusChangedAt: new Date(Date.now() - 40 * 86_400_000) },
    });

    for (const query of [
      '',
      'state=active',
      'state=timedOut',
      'status=APPLIED',
      'status=APPLIED,INTERVIEW',
      'search=beta',
      'sameCompanyAs=acme',
      'recommendation=APPLY,SKIP',
      'minScore=80&maxScore=100',
      'movedFrom=2026-01-01T00:00:00.000Z&movedTo=2100-01-01T00:00:00.000Z',
      ...applicationSortSchema.options.map((sort) => `sort=${sort}`),
    ]) {
      const res = await api.get(`/api/v1/applications?limit=100&${query}`).expect(200);
      parsesPage(applicationPageSchema, res.body);
    }

    const stats = await api.get('/api/v1/stats').expect(200);
    expect(statsSchema.parse(stats.body).recent.length).toBeGreaterThan(0);
  });
});
