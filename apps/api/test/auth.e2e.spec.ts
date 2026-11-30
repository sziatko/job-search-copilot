import { getPrisma, VacancyIntakeService } from '@job-search-copilot/core';
import { type ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CurrentUserId } from '../src/auth/api-key.guard';
import {
  createApiKey,
  createTestApp,
  deleteTestUsers,
  deleteTestVacancies,
  signIn,
} from './test-app';

// Every route is closed by default (ADR-0034); the domain routes are open to an API key
// too (ADR-0039). /health's anonymity is health.e2e.spec.ts's.
describe('Auth (e2e)', () => {
  let app: NestExpressApplication;
  const prisma = getPrisma();
  const analysis = { matchScore: 30, recommendation: 'SKIP', estimationComment: 'Backend.' };

  const createKey = () => createApiKey(app);

  async function queued(userId: string, url: string): Promise<number> {
    return (
      await new VacancyIntakeService(prisma).intake(userId, {
        applyUrl: url,
        company: 'Queued Co',
        title: url,
      })
    ).id;
  }

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterEach(deleteTestVacancies);

  afterAll(async () => {
    await deleteTestUsers(); // their sessions, keys and vacancies go with them
    await app.close();
    await prisma.$disconnect();
  });

  describe('a session', () => {
    it('401s without a cookie or with a forged one, 200s with a signed one', async () => {
      const server = app.getHttpServer();
      await request(server).get('/api/v1/vacancies').expect(401);

      const { cookie } = await signIn(app);
      await request(server).get('/api/v1/vacancies').set('Cookie', `${cookie}x`).expect(401);
      await request(server).get('/api/v1/vacancies').set('Cookie', cookie).expect(200);
    });
  });

  describe('an API key, on the domain routes', () => {
    /** [route, (the key owner's id) → [method, path, body?]]: the owner's rows, so 200. */
    const routes: [string, (userId: string) => Promise<['get' | 'post', string, object?]>][] = [
      ['GET /vacancies', async () => ['get', '/api/v1/vacancies']],
      ['GET /applications', async () => ['get', '/api/v1/applications']],
      ['GET /stats', async () => ['get', '/api/v1/stats']],
      ['GET /tags', async () => ['get', '/api/v1/tags']],
      [
        'POST /vacancies/intake',
        async () => [
          'post',
          '/api/v1/vacancies/intake',
          { items: [{ applyUrl: 'https://acme.com/jobs/1', company: 'Acme', title: 'Dev' }] },
        ],
      ],
      [
        'POST /vacancies/text',
        async (userId) => [
          'post',
          '/api/v1/vacancies/text',
          {
            items: [
              { id: await queued(userId, 'https://acme.com/q/t'), fullText: 'x'.repeat(200) },
            ],
          },
        ],
      ],
      [
        'GET /vacancies/batch',
        async (userId) => [
          'get',
          `/api/v1/vacancies/batch?ids=${await queued(userId, 'https://acme.com/q/1')}`,
        ],
      ],
      [
        'POST /vacancies/analysis',
        async (userId) => [
          'post',
          '/api/v1/vacancies/analysis',
          { items: [{ id: await queued(userId, 'https://acme.com/q/2'), ...analysis }] },
        ],
      ],
      [
        'POST /vacancies/unavailable',
        async (userId) => [
          'post',
          '/api/v1/vacancies/unavailable',
          { items: [{ id: await queued(userId, 'https://acme.com/q/3'), reason: 'Gone.' }] },
        ],
      ],
    ];

    it.each(routes)(
      '%s: 401 with no key, a bad or revoked one; 200 with a key',
      async (_, setup) => {
        const { key, userId } = await createKey();
        const revoked = await createKey();
        await prisma.apikey.delete({ where: { id: revoked.id } }); // what Revoke does
        const [method, path, body] = await setup(userId);
        const call = () => request(app.getHttpServer())[method](path).send(body);

        await call().expect(401);
        await call().set('Authorization', 'Bearer jsc_not-a-key').expect(401);
        await call().set('Authorization', `Bearer ${revoked.key}`).expect(401);
        await call().set('Authorization', key).expect(401); // no scheme
        await call().set('Authorization', `Bearer ${key}`).expect(200);
      },
    );

    /** [route, (a queued vacancy's id, the comment) → [method, path, body], its status] —
     * each writes a comment. */
    const commenting: [
      string,
      (id: number, text: string) => ['post' | 'patch', string, object],
      number,
    ][] = [
      [
        'PATCH /vacancies/:id/status',
        (id, comment) => [
          'patch',
          `/api/v1/vacancies/${id}/status`,
          { status: 'SAVED_FOR_LATER', comment },
        ],
        200,
      ],
      [
        'PATCH /applications/:id/status',
        (id, comment) => [
          'patch',
          `/api/v1/applications/${id}/status`,
          { status: 'INTERVIEW', comment },
        ],
        200,
      ],
      [
        'POST /applications',
        (id, comment) => ['post', '/api/v1/applications', { vacancyId: id, comment }],
        201,
      ],
      [
        'PATCH /applications/:id',
        (id, comment) => ['patch', `/api/v1/applications/${id}`, { comment }],
        200,
      ],
      [
        'POST /vacancies/:id/comments',
        (id, body) => ['post', `/api/v1/vacancies/${id}/comments`, { body }],
        204,
      ],
    ];

    it.each(commenting)(
      '%s: 401 with no key; with one, writes the comment as AGENT',
      async (route, setup, status) => {
        const { key, userId } = await createKey();
        const slug = route.replace(/\W+/g, '-').toLowerCase();
        const id = await queued(userId, `https://acme.com/c/${slug}`);
        const [method, path, body] = setup(id, 'From n8n.');
        const server = app.getHttpServer();
        await request(server)[method](path).send(body).expect(401);
        await request(server)
          [method](path)
          .set('Authorization', `Bearer ${key}`)
          .send(body)
          .expect(status);
        const { body: row } = await request(server)
          .get(`/api/v1/vacancies/${id}`)
          .set('Authorization', `Bearer ${key}`)
          .expect(200);
        expect(row.comments.at(-1)).toMatchObject({ body: 'From n8n.', source: 'AGENT' });
      },
    );

    it('answers 429 once the key is over its rate limit', async () => {
      const { key, id } = await createKey();
      await prisma.apikey.update({ where: { id }, data: { rateLimitMax: 1 } });
      const get = () =>
        request(app.getHttpServer()).get('/api/v1/stats').set('Authorization', `Bearer ${key}`);
      await get().expect(200);
      await get().expect(429);
    });

    it("leaves a session's comment USER", async () => {
      const { cookie, userId } = await signIn(app);
      const id = await queued(userId, 'https://acme.com/q/session');
      const { body } = await request(app.getHttpServer())
        .patch(`/api/v1/vacancies/${id}/status`)
        .set('Cookie', cookie)
        .send({ status: 'SAVED_FOR_LATER', comment: 'Later.' })
        .expect(200);
      expect(body.comments.at(-1)).toMatchObject({ body: 'Later.', source: 'USER' });
    });

    it('lets a session through too', async () => {
      await request(app.getHttpServer())
        .post('/api/v1/vacancies/intake')
        .set('Cookie', (await signIn(app)).cookie)
        .send({ items: [{ applyUrl: 'https://acme.com/jobs/2', company: 'Acme', title: 'Dev' }] })
        .expect(200);
    });
  });

  describe('@CurrentUserId()', () => {
    // Nest keeps a param decorator's factory in the route's metadata: resolved here on a
    // probe, for the branches the routes' tests do not each reach.
    class Probe {
      handler(@CurrentUserId() _userId: string) {}
    }
    const meta = Reflect.getMetadata(ROUTE_ARGS_METADATA, Probe, 'handler');
    const factory = (Object.values(meta)[0] as { factory: (d: unknown, c: unknown) => string })
      .factory;
    const resolve = (req: object) =>
      factory(undefined, {
        switchToHttp: () => ({ getRequest: () => req }),
      } as unknown as ExecutionContext);

    it("is the session's user, else the key's owner, else 401", () => {
      expect(resolve({ user: { id: 'u-session' }, apiKeyOwner: 'u-key' })).toBe('u-session');
      expect(resolve({ user: null, apiKeyOwner: 'u-key' })).toBe('u-key');
      expect(() => resolve({ user: null })).toThrow(UnauthorizedException);
    });
  });
});
