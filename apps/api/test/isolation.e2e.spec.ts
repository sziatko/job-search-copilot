import 'reflect-metadata';
import { getPrisma } from '@job-search-copilot/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  type Api,
  analysedVacancy,
  createApiKey,
  createTestApp,
  deleteTestUsers,
  deleteTestVacancies,
  signedInAgent,
} from './test-app';

// Every row has an owner (ADR-0038): another user's row is a 404, never a 403, and a
// key acts as its owner. core's isolation.spec.ts covers each service method; this is
// the same promise over HTTP.
describe('Isolation between users (e2e)', () => {
  let app: NestExpressApplication;
  let a: Api;
  let b: Api;
  const prisma = getPrisma();

  beforeAll(async () => {
    app = await createTestApp();
    a = await signedInAgent(app);
    b = await signedInAgent(app);
  });

  afterEach(deleteTestVacancies);

  afterAll(async () => {
    await deleteTestUsers();
    await app.close();
    await prisma.$disconnect();
  });

  it("404s B on A's vacancy and application, the reads and the writes, and leaves A's row as it was", async () => {
    const vacancy = await analysedVacancy(a.userId, { applyUrl: 'https://example.com/jobs/1' });
    await a.post(`/api/v1/vacancies/${vacancy.id}/apply`).send({}).expect(204);
    const before = (await a.get(`/api/v1/vacancies/${vacancy.id}`).expect(200)).body;

    await b.get(`/api/v1/vacancies/${vacancy.id}`).expect(404);
    await b
      .patch(`/api/v1/vacancies/${vacancy.id}/status`)
      .send({ status: 'DECLINED' })
      .expect(404);
    await b.patch(`/api/v1/vacancies/${vacancy.id}`).send({ comment: 'Mine.' }).expect(404);
    await b.post(`/api/v1/vacancies/${vacancy.id}/comments`).send({ body: 'Mine.' }).expect(404);

    expect((await a.get(`/api/v1/vacancies/${vacancy.id}`).expect(200)).body).toEqual(before);
  });

  it("refuses B the batch read and every write on A's row taken in by intake: analysis, unavailable, application", async () => {
    const url = 'https://acme.com/jobs/7';
    await a
      .post('/api/v1/vacancies/intake')
      .send({ items: [{ applyUrl: url, company: 'Acme', title: 'Dev' }] })
      .expect(200);
    const { body: list } = await a.get('/api/v1/vacancies').expect(200);
    const id = list.items[0].id;
    const analysis = { matchScore: 90, recommendation: 'APPLY', estimationComment: 'Mine.' };

    await b.get(`/api/v1/vacancies/batch?ids=${id}`).expect(404);
    await b
      .post('/api/v1/vacancies/analysis')
      .send({ items: [{ id, ...analysis }] })
      .expect(404);
    const { body: unavailable } = await b
      .post('/api/v1/vacancies/unavailable')
      .send({ items: [{ id, reason: 'Gone.' }] })
      .expect(200);
    expect(unavailable).toEqual({ moved: [], skipped: [id] });
    await b.post(`/api/v1/vacancies/${id}/apply`).send({}).expect(404);

    const { body: row } = await a.get(`/api/v1/vacancies/${id}`).expect(200);
    expect(row).toMatchObject({ status: 'NEW', matchScore: null, comments: [] });
  });

  it("404s B on A's tag and vacancy, leaves A's as they were, and shows B none of A's tags", async () => {
    const vacancy = await analysedVacancy(a.userId, {
      applyUrl: 'https://example.com/jobs/2',
      tags: ['Remote'],
    });
    const { body: before } = await a.get('/api/v1/tags').expect(200);
    const { vacancyCount, ...tag } = before[0];
    expect(vacancyCount).toBe(1);

    expect((await b.get('/api/v1/tags').expect(200)).body).toEqual([]);
    await b.patch(`/api/v1/tags/${tag.id}`).send({ name: 'Mine' }).expect(404);
    await b.delete(`/api/v1/tags/${tag.id}`).expect(404);
    // Not a P2003 and a 500, with or without a name to add, and B gets no tag out of it.
    for (const change of [{ add: ['Remote'] }, { remove: ['Remote'] }]) {
      await b
        .post('/api/v1/vacancies/tags')
        .send({ items: [{ vacancyId: vacancy.id, ...change }] })
        .expect(404);
    }

    expect((await b.get('/api/v1/tags').expect(200)).body).toEqual([]);
    expect((await a.get('/api/v1/tags').expect(200)).body).toEqual(before);
    expect((await a.get(`/api/v1/vacancies/${vacancy.id}`).expect(200)).body.tags).toEqual([tag]);
  });

  it("shows B nothing for A's tag id", async () => {
    await analysedVacancy(a.userId, { applyUrl: 'https://example.com/jobs/3', tags: ['Chase'] });
    const own = await analysedVacancy(b.userId, { applyUrl: 'https://example.com/jobs/4' });
    await b.post(`/api/v1/vacancies/${own.id}/apply`).send({}).expect(204);
    const { body: tags } = await a.get('/api/v1/tags').expect(200);
    const chase = tags.find((tag: { name: string }) => tag.name === 'Chase').id;

    for (const path of ['/api/v1/vacancies', '/api/v1/applications']) {
      expect((await b.get(path).expect(200)).body.total).toBe(1);
      expect((await b.get(`${path}?tag=${chase}`).expect(200)).body.items).toEqual([]);
    }
  });

  it("lands an intake with B's key in B: new to B though A has the same url, unseen by A", async () => {
    const items = [{ applyUrl: 'https://acme.com/jobs/1', company: 'Acme', title: 'Dev' }];
    await a.post('/api/v1/vacancies/intake').send({ items }).expect(200);
    const owner = await createApiKey(app);

    const res = await request(app.getHttpServer())
      .post('/api/v1/vacancies/intake')
      .set('Authorization', `Bearer ${owner.key}`)
      .send({ items })
      .expect(200);

    expect(res.body.items).toMatchObject([{ applyUrl: items[0].applyUrl, outcome: 'created' }]);
    expect(await prisma.vacancy.count({ where: { userId: owner.userId } })).toBe(1);
    expect((await a.get('/api/v1/vacancies').expect(200)).body.total).toBe(1);
  });
});
