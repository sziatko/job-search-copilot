import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  type Auth,
  getPrisma,
  type SaveVacancyInput,
  type Vacancy,
  VacancyService,
} from '@job-search-copilot/core';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { AuthService } from '@thallesp/nestjs-better-auth';
import { makeSignature } from 'better-auth/crypto';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import type { Env } from '../src/config/env.validation';
import { configureApp } from '../src/setup-app';

/** The users `signIn` and `createApiKey` made in this file, not yet deleted. */
const users: string[] = [];

/** Deletes the vacancies and tags of the users made here (an `afterEach`); comments and
 * status changes go with them, and a tag's unique name cannot conflict with the next test.
 * Other files' rows stay, so files can run at the same time. */
export async function deleteTestVacancies(): Promise<void> {
  const where = { userId: { in: users } };
  await getPrisma().vacancy.deleteMany({ where });
  await getPrisma().tag.deleteMany({ where });
}

/** Deletes the users made here (an `afterAll`); sessions, keys and vacancies go with
 * them (ON DELETE CASCADE). */
export async function deleteTestUsers(): Promise<void> {
  await getPrisma().user.deleteMany({ where: { id: { in: users.splice(0) } } });
}

/** The app as main.ts boots it: Nest's body parser off (AuthModule owns parsing).
 * `env` overrides what `configureApp` reads, nothing else: the modules keep the test env,
 * and `process.env` (which the files of a worker share) is not touched. */
export async function createTestApp(env: Partial<Env> = {}): Promise<NestExpressApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
  // A ConfigService reads its own values first, then process.env, which ConfigModule filled.
  configureApp(
    app,
    Object.keys(env).length ? new ConfigService<Env, true>(env) : app.get(ConfigService),
  );
  await app.init();
  return app;
}

/**
 * A signed-in user: a `User` and a `Session` row in the test DB, and the session cookie,
 * the token signed the way Better Auth signs its cookie (what its `testUtils` plugin
 * does, without putting a test plugin in `createAuth`). `deleteTestUsers` deletes it.
 */
export async function signIn(
  app: NestExpressApplication,
): Promise<{ cookie: string; userId: string }> {
  const user = await getPrisma().user.create({
    data: { id: randomUUID(), name: 'Test User', email: `${randomUUID()}@example.com` },
  });
  users.push(user.id);
  const ctx = await app.get<AuthService<Auth>>(AuthService).instance.$context;
  const { token } = await ctx.internalAdapter.createSession(user.id);
  const value = `${token}.${await makeSignature(token, ctx.secret)}`;
  return { cookie: `${ctx.authCookies.sessionToken.name}=${value}`, userId: user.id };
}

/** supertest with the session cookie on every request; `userId` is whose data it sees. */
export async function signedInAgent(app: NestExpressApplication) {
  const { cookie, userId } = await signIn(app);
  return Object.assign(request.agent(app.getHttpServer()).set('Cookie', cookie), { userId });
}

export type Api = Awaited<ReturnType<typeof signedInAgent>>;

/** An analysed vacancy of `userId`, as MCP's `save_vacancy` writes it (REST has no route
 * that creates one with its analysis): Acme's Backend Engineer, APPLY at 80, "Strong
 * match." — a fresh `applyUrl` unless `overrides` names one. */
export async function analysedVacancy(
  userId: string,
  overrides: Partial<SaveVacancyInput> = {},
): Promise<Vacancy> {
  const { vacancy } = await new VacancyService(getPrisma()).save(userId, {
    company: 'Acme',
    title: 'Backend Engineer',
    applyUrl: `https://example.com/jobs/${randomUUID()}`,
    fullText: 'Full vacancy text goes here. '.padEnd(200, 'x'),
    matchScore: 80,
    recommendation: 'APPLY',
    estimationComment: 'Strong match.',
    ...overrides,
  });
  return vacancy;
}

/** What /settings's "Create" does: a key for a new user, shown once; `userId` its owner. */
export async function createApiKey(app: NestExpressApplication) {
  const user = await getPrisma().user.create({
    data: { id: randomUUID(), name: 'Key Owner', email: `${randomUUID()}@example.com` },
  });
  users.push(user.id);
  const auth = app.get<AuthService<Auth>>(AuthService);
  const created = await auth.api.createApiKey({ body: { name: 'n8n', userId: user.id } });
  return { key: created.key, id: created.id, userId: user.id };
}
