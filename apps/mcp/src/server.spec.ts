import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ANALYSIS_BATCH_MAX,
  ApplicationService,
  getPrisma,
  INT4_MAX,
  MAX_LENGTH,
  POSTING_TEXTS_MAX,
  TAGS_PER_VACANCY_MAX,
  VacancyIntakeService,
  VacancyService,
} from '@job-search-copilot/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer } from './server';

/** The user the server acts as (ADR-0038): a real row, its vacancies' owner. */
const userId = randomUUID();

// Connects a real MCP Client to createServer() over an in-memory transport pair
// (the SDK's own recommended way to test a server) instead of spawning stdio —
// exercises the actual registerTool handlers, input schemas, and error shapes.
async function connectedClient(
  as = userId,
  services: Omit<Parameters<typeof createServer>[0], 'userId'> = {},
) {
  const server = createServer({ userId: as, ...services });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return client;
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  return CallToolResultSchema.parse(result).content.find((c) => c.type === 'text')?.text ?? '';
}

/** A vacancy intake took in (NEW, unanalysed); returns its id. */
async function queued(url: string, fullText?: string): Promise<number> {
  const intake = new VacancyIntakeService();
  const { id } = await intake.intake(userId, { applyUrl: url, company: 'Queued Co', title: url });
  if (fullText) await intake.saveTexts(userId, [{ id, fullText }]);
  return id;
}

/** A vacancy intake took in under this name, for record_application to find; returns
 * its id. */
async function named(company: string, title: string): Promise<number> {
  const applyUrl = `https://example.com/named/${encodeURIComponent(`${company}-${title}`)}`;
  return (await new VacancyIntakeService().intake(userId, { applyUrl, company, title })).id;
}

const validArgs = {
  company: 'Acme',
  title: 'Backend Engineer',
  applyUrl: 'https://example.com/jobs/1',
  fullText: 'Full vacancy text goes here.',
  matchScore: 80,
  recommendation: 'APPLY',
  estimationComment: 'Strong match.',
};

describe('job-search-copilot MCP server', () => {
  const prisma = getPrisma();

  beforeAll(async () => {
    await prisma.user.create({
      data: { id: userId, name: 'Test User', email: `${userId}@example.com` },
    });
  });

  afterEach(async () => {
    await prisma.vacancy.deleteMany({ where: { userId } });
    await prisma.tag.deleteMany({ where: { userId } });
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it('save_vacancy persists the vacancy and its analysis', async () => {
    const client = await connectedClient();
    const saveResult = await client.callTool({
      name: 'save_vacancy',
      arguments: validArgs,
    });
    const { success, vacancy } = JSON.parse(textOf(saveResult));
    expect(success).toBe(true);
    expect(vacancy.company).toBe('Acme');
    expect(vacancy.title).toBe('Backend Engineer');

    const getResult = await client.callTool({
      name: 'get_vacancy',
      arguments: { id: vacancy.id },
    });
    const full = JSON.parse(textOf(getResult));
    expect(full.applyUrl).toBe(validArgs.applyUrl);
    expect(full.recommendation).toBe('APPLY');
    expect(full.status).toBe('NOT_REVIEWED');
    expect(full.comments).toMatchObject([{ source: 'ANALYZER', body: 'Strong match.' }]);
  });

  it('save_vacancy takes the English recommendation only', async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: 'save_vacancy',
      arguments: { ...validArgs, recommendation: 'ПОДАВАТИСЯ' },
    });
    expect(result.isError).toBe(true);
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
  });

  it('sends the cross-tool rules as its instructions', async () => {
    const client = await connectedClient();
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain('intake_vacancy before analysing');
    expect(instructions).toContain('update_vacancy_status');
    expect(instructions).toContain('list_tags');
  });

  it('registers exactly these tools', async () => {
    const client = await connectedClient();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'add_comment',
      'get_vacancies_batch',
      'get_vacancy',
      'intake_vacancies_batch',
      'intake_vacancy',
      'list_applications',
      'list_tags',
      'list_vacancies',
      'reanalyze_vacancies',
      'record_application',
      'record_applications_batch',
      'save_vacancies_batch',
      'save_vacancy',
      'save_vacancy_texts',
      'submit_analyses_batch',
      'submit_analysis',
      'tag_vacancies',
      'update_application',
      'update_vacancy_status',
    ]);
  });

  // The owner's skills call these tools by name, so a rename here leaves them calling a
  // tool that no longer exists — silently. They are a plugin in a separate private repo
  // cloned into skills/ (gitignored): without that clone (CI, a fresh checkout) there is
  // nothing to check.
  const skillsDir = path.resolve(import.meta.dirname, '../../../skills/plugins/job-search/skills');
  it.skipIf(!existsSync(skillsDir))('every JSC tool a skill names is registered', async () => {
    const client = await connectedClient();
    const { tools } = await client.listTools();
    const registered = new Set(tools.map((t) => t.name));

    // A tool is recognised by its noun (`<verb>_vacanc…/application…/analys…/tag…`); one
    // named after another noun goes unchecked — widen the pattern when one appears.
    const referenced = readdirSync(skillsDir, { withFileTypes: true })
      // A skill is a folder with a SKILL.md — not the clone's own .git.
      .filter((entry) => existsSync(path.join(skillsDir, entry.name, 'SKILL.md')))
      .flatMap((entry) => {
        const text = readFileSync(path.join(skillsDir, entry.name, 'SKILL.md'), 'utf8');
        return [...text.matchAll(/`([a-z]+_(?:vacanc|application|analys|tag)[a-z_]*)`/g)].map(
          (m) => `${entry.name}: ${m[1]}`,
        );
      });

    expect(referenced.length).toBeGreaterThan(0);
    expect(referenced.filter((ref) => !registered.has(ref.split(': ')[1] ?? ''))).toEqual([]);
  });

  // The email sync maps each Gmail label to a status in a table (`| label | \`STATUS\` |`):
  // a status the server no longer takes would fail only on the day such an email comes.
  it.skipIf(!existsSync(skillsDir))(
    'every status a skill table maps to is one update_vacancy_status takes',
    async () => {
      const client = await connectedClient();
      const { tools } = await client.listTools();
      const tool = tools.find((t) => t.name === 'update_vacancy_status');
      const status = tool?.inputSchema.properties?.status as { enum: string[] } | undefined;
      const accepted = status?.enum ?? [];

      const mapped = readdirSync(skillsDir, { withFileTypes: true })
        .filter((entry) => existsSync(path.join(skillsDir, entry.name, 'SKILL.md')))
        .flatMap((entry) => {
          const text = readFileSync(path.join(skillsDir, entry.name, 'SKILL.md'), 'utf8');
          return [...text.matchAll(/\| `([A-Z_]+)`/g)].map((m) => m[1] ?? '');
        });

      expect(mapped).toContain('AWAITING');
      expect(mapped.filter((status) => !accepted.includes(status))).toEqual([]);
    },
  );

  it('works the analysis queue: list NEW with text → get_vacancies_batch → submit_analyses_batch', async () => {
    const client = await connectedClient();
    // Intake stores posting text from 200 characters (a shorter one is a login wall).
    const one = 'Posting one. '.padEnd(200, 'x');
    const two = 'Posting two. '.padEnd(200, 'x');
    await queued('https://example.com/q/1', one);
    await queued('https://example.com/q/2', two);
    await queued('https://example.com/q/3'); // no text: not in the queue

    const listed = await client.callTool({
      name: 'list_vacancies',
      arguments: { status: ['NEW'], hasText: true },
    });
    const { items, total } = JSON.parse(textOf(listed));
    expect(total).toBe(2);
    const ids = items.map((item: { id: number }) => item.id);

    const got = await client.callTool({ name: 'get_vacancies_batch', arguments: { ids } });
    expect(
      JSON.parse(textOf(got))
        .map((v: { fullText: string }) => v.fullText)
        .sort(),
    ).toEqual([one, two]);

    const submitted = await client.callTool({
      name: 'submit_analyses_batch',
      arguments: {
        analyses: [
          { id: ids[0], matchScore: 80, recommendation: 'APPLY', estimationComment: 'Fits.' },
          { id: ids[1], matchScore: 20, recommendation: 'SKIP', estimationComment: 'Backend.' },
        ],
      },
    });
    expect(JSON.parse(textOf(submitted))).toMatchObject([
      { success: true, vacancy: { id: ids[0] } },
      { success: true, vacancy: { id: ids[1] } },
    ]);
    const statuses = await prisma.vacancy.findMany({ where: { id: { in: ids } } });
    expect(Object.fromEntries(statuses.map((v) => [v.id, v.status]))).toEqual({
      [ids[0]]: 'NOT_REVIEWED',
      [ids[1]]: 'FILTERED_OUT',
    });
  });

  it('submit_analysis isError for a vacancy already analysed', async () => {
    const client = await connectedClient();
    const id = await queued('https://example.com/q/1');
    const args = { id, matchScore: 80, recommendation: 'APPLY', estimationComment: 'Fits.' };

    const first = await client.callTool({ name: 'submit_analysis', arguments: args });
    expect(JSON.parse(textOf(first))).toEqual({
      success: true,
      vacancy: { id, company: 'Queued Co', title: 'https://example.com/q/1' },
    });
    const again = await client.callTool({
      name: 'submit_analysis',
      arguments: { ...args, matchScore: 10 },
    });
    expect(again.isError).toBe(true);
    expect(textOf(again)).toContain('already analysed');
  });

  describe('posting texts and the re-analysis', () => {
    const TEXT = 'A made-up posting. '.padEnd(200, 'x');

    async function submitted(url: string, analysis: Record<string, unknown> = {}) {
      const client = await connectedClient();
      const id = await queued(url);
      const result = await client.callTool({
        name: 'submit_analysis',
        arguments: {
          id,
          matchScore: 20,
          recommendation: 'SKIP',
          estimationComment: 'Old reasoning.',
          ...analysis,
        },
      });
      expect(result.isError).toBeFalsy();
      return { client, id };
    }

    async function stored(client: Client, id: number) {
      return JSON.parse(textOf(await client.callTool({ name: 'get_vacancy', arguments: { id } })));
    }

    it('save_vacancy_texts fills an analysed vacancy without a text, and skips the rest', async () => {
      const { client, id } = await submitted('https://example.com/text/1');
      const full = await queued('https://example.com/text/2', TEXT);
      const short = await queued('https://example.com/text/3');

      const result = await client.callTool({
        name: 'save_vacancy_texts',
        arguments: {
          items: [
            { id, fullText: TEXT },
            { id: full, fullText: `${TEXT} another` },
            { id: short, fullText: 'Sign in to continue' },
            { id: 999_999_999, fullText: TEXT },
          ],
        },
      });
      expect(JSON.parse(textOf(result))).toEqual({
        saved: [id],
        skipped: [full, short, 999_999_999],
      });
      expect(await stored(client, id)).toMatchObject({
        fullText: TEXT,
        status: 'FILTERED_OUT',
        matchScore: 20,
      });
      expect((await stored(client, full)).fullText).toBe(TEXT);
    });

    it('submit_analysis and submit_analyses_batch store the text sent with a SKIP', async () => {
      const { client, id } = await submitted('https://example.com/text/1', { fullText: TEXT });
      const second = await queued('https://example.com/text/2');
      await client.callTool({
        name: 'submit_analyses_batch',
        arguments: {
          analyses: [
            {
              id: second,
              matchScore: 10,
              recommendation: 'SKIP',
              estimationComment: 'No.',
              fullText: TEXT,
            },
          ],
        },
      });
      for (const each of [id, second]) {
        expect(await stored(client, each)).toMatchObject({
          fullText: TEXT,
          status: 'FILTERED_OUT',
        });
      }
    });

    it('reanalyze_vacancies brings a vacancy out of Filtered out, with the new score and comment', async () => {
      const { client, id } = await submitted('https://example.com/re/1');
      const result = await client.callTool({
        name: 'reanalyze_vacancies',
        arguments: {
          analyses: [
            {
              id,
              matchScore: 85,
              recommendation: 'APPLY',
              estimationComment: 'New reasoning.',
              fullText: TEXT,
            },
          ],
        },
      });
      expect(JSON.parse(textOf(result))).toEqual([
        {
          success: true,
          vacancy: { id, company: 'Queued Co', title: 'https://example.com/re/1' },
        },
      ]);
      const vacancy = await stored(client, id);
      expect(vacancy).toMatchObject({
        status: 'NOT_REVIEWED',
        matchScore: 85,
        recommendation: 'APPLY',
        estimationComment: 'New reasoning.',
        fullText: TEXT,
      });
      expect(vacancy.comments.map((c: { body: string }) => c.body)).toEqual([
        'Old reasoning.',
        'New reasoning.',
      ]);
    });

    it('reanalyze_vacancies isError for a vacancy without an analysis, writing none of the batch', async () => {
      const { client, id } = await submitted('https://example.com/re/1');
      const unanalysed = await queued('https://example.com/re/2');
      const analysis = { matchScore: 85, recommendation: 'APPLY', estimationComment: 'New.' };
      const result = await client.callTool({
        name: 'reanalyze_vacancies',
        arguments: {
          analyses: [
            { id, ...analysis },
            { id: unanalysed, ...analysis },
          ],
        },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('has no analysis to replace');
      expect(await stored(client, id)).toMatchObject({ matchScore: 20, status: 'FILTERED_OUT' });
    });

    it.each([
      ['unknown', 999_999_999],
      ['past Int4', 99_999_999_999],
    ])('reanalyze_vacancies reports an id %s as not found', async (_label, id) => {
      const client = await connectedClient();
      const result = await client.callTool({
        name: 'reanalyze_vacancies',
        arguments: {
          analyses: [{ id, matchScore: 85, recommendation: 'APPLY', estimationComment: 'New.' }],
        },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(`${id} not found`);
    });

    it('save_vacancy_texts and reanalyze_vacancies refuse a repeated id, writing nothing', async () => {
      const { client, id } = await submitted('https://example.com/re/1');
      const texts = await client.callTool({
        name: 'save_vacancy_texts',
        arguments: {
          items: [
            { id, fullText: TEXT },
            { id, fullText: TEXT },
          ],
        },
      });
      const item = { id, matchScore: 85, recommendation: 'APPLY', estimationComment: 'New.' };
      const analyses = await client.callTool({
        name: 'reanalyze_vacancies',
        arguments: { analyses: [item, { ...item, matchScore: 90 }] },
      });
      for (const result of [texts, analyses]) {
        expect(result.isError).toBe(true);
        expect(textOf(result)).toContain('An id is repeated');
      }
      expect(await stored(client, id)).toMatchObject({ matchScore: 20, fullText: null });
    });

    it('the descriptions keep a re-analysis to the user asking for it', async () => {
      const client = await connectedClient();
      const { tools } = await client.listTools();
      const description = (name: string) => tools.find((t) => t.name === name)?.description;
      expect(description('reanalyze_vacancies')).toContain('Only when the user asks');
      for (const name of ['save_vacancy', 'submit_analysis']) {
        expect(description(name)).toContain(
          'Only reanalyze_vacancies replaces one, and only when the user asks.',
        );
      }
    });

    it('both cap the batch, and the client sees the cap in the schema', async () => {
      const client = await connectedClient();
      const { tools } = await client.listTools();
      const items = (tool: string, field: string) =>
        tools.find((t) => t.name === tool)?.inputSchema.properties?.[field];
      expect(items('save_vacancy_texts', 'items')).toMatchObject({
        minItems: 1,
        maxItems: POSTING_TEXTS_MAX,
      });
      expect(items('reanalyze_vacancies', 'analyses')).toMatchObject({
        minItems: 1,
        maxItems: ANALYSIS_BATCH_MAX,
      });
    });
  });

  it('get_vacancies_batch and submit_analyses_batch cap at 10; an unknown id isError', async () => {
    const client = await connectedClient();
    const ids = Array.from({ length: 11 }, (_, i) => i + 1);
    const tooMany = await client.callTool({ name: 'get_vacancies_batch', arguments: { ids } });
    expect(tooMany.isError).toBe(true);
    const oversized = await client.callTool({
      name: 'submit_analyses_batch',
      arguments: {
        analyses: ids.map((id) => ({
          id,
          matchScore: 1,
          recommendation: 'SKIP',
          estimationComment: '',
        })),
      },
    });
    expect(oversized.isError).toBe(true);

    const unknown = await client.callTool({
      name: 'get_vacancies_batch',
      arguments: { ids: [999_999] },
    });
    expect(unknown.isError).toBe(true);
    expect(textOf(unknown)).toContain('999999 not found');
  });

  it('save_vacancy attaches the analysis to a vacancy intake created: success true', async () => {
    const client = await connectedClient();
    const id = await queued(validArgs.applyUrl);
    const saved = await client.callTool({ name: 'save_vacancy', arguments: validArgs });
    expect(JSON.parse(textOf(saved))).toMatchObject({ success: true, vacancy: { id } });
    expect((await prisma.vacancy.findUniqueOrThrow({ where: { id } })).status).toBe('NOT_REVIEWED');
  });

  it('save_vacancy reports success:false and drops the analysis on a re-save', async () => {
    const client = await connectedClient();
    await client.callTool({ name: 'save_vacancy', arguments: validArgs });

    const again = await client.callTool({
      name: 'save_vacancy',
      arguments: { ...validArgs, matchScore: 5, estimationComment: 'changed' },
    });
    const { success, vacancy } = JSON.parse(textOf(again));
    expect(success).toBe(false);
    expect(vacancy.company).toBe('Acme');

    const got = await client.callTool({
      name: 'get_vacancy',
      arguments: { id: vacancy.id },
    });
    const full = JSON.parse(textOf(got));
    expect(full.matchScore).toBe(80);
    expect(full.estimationComment).toBe('Strong match.');
  });

  it('save_vacancies_batch saves a mixed batch and skips a duplicate applyUrl', async () => {
    const client = await connectedClient();
    await client.callTool({ name: 'save_vacancy', arguments: validArgs });

    const batchResult = await client.callTool({
      name: 'save_vacancies_batch',
      arguments: {
        vacancies: [
          validArgs, // duplicate applyUrl — should be skipped
          { ...validArgs, applyUrl: 'https://example.com/jobs/2', title: 'Frontend Engineer' },
        ],
      },
    });
    expect(JSON.parse(textOf(batchResult))).toStrictEqual([
      {
        success: false,
        vacancy: { id: expect.any(Number), company: 'Acme', title: validArgs.title },
      },
      {
        success: true,
        vacancy: { id: expect.any(Number), company: 'Acme', title: 'Frontend Engineer' },
      },
    ]);

    const list = await client.callTool({ name: 'list_vacancies', arguments: {} });
    expect(JSON.parse(textOf(list)).total).toBe(2);
  });

  it('save_vacancies_batch rejects an empty or oversized array', async () => {
    const client = await connectedClient();
    const empty = await client.callTool({
      name: 'save_vacancies_batch',
      arguments: { vacancies: [] },
    });
    expect(empty.isError).toBe(true);

    const tooMany = Array.from({ length: 101 }, (_, i) => ({
      ...validArgs,
      applyUrl: `https://example.com/jobs/${i}`,
    }));
    const oversized = await client.callTool({
      name: 'save_vacancies_batch',
      arguments: { vacancies: tooMany },
    });
    expect(oversized.isError).toBe(true);
  });

  it('record_applications_batch records a mixed batch in one call', async () => {
    const client = await connectedClient();
    await named('Batch Co', 'Backend Engineer');
    await named('Batch Co', 'Frontend Engineer');
    const batchResult = await client.callTool({
      name: 'record_applications_batch',
      arguments: {
        applications: [
          { company: 'Batch Co', title: 'Backend Engineer' },
          { company: 'Batch Co', title: 'Frontend Engineer', status: 'INTERVIEW' },
        ],
      },
    });
    const items = JSON.parse(textOf(batchResult));
    expect(items).toHaveLength(2);
    expect(items[0].success).toBe(true);
    expect(items[0].application.title).toBe('Backend Engineer');
    expect(items[1].application.title).toBe('Frontend Engineer');

    const list = await client.callTool({
      name: 'list_applications',
      arguments: { company: 'Batch Co' },
    });
    expect(JSON.parse(textOf(list)).total).toBe(2);
  });

  it('record_applications_batch rolls back the whole batch if one item fails', async () => {
    const client = await connectedClient();
    await named('Never Inserted Co', 'Dev');
    await named('Existing Co', 'Dev');
    await client.callTool({
      name: 'record_application',
      arguments: { company: 'Existing Co', title: 'Dev' },
    });

    const result = await client.callTool({
      name: 'record_applications_batch',
      arguments: {
        applications: [
          { company: 'Never Inserted Co', title: 'Dev' },
          { company: 'Existing Co', title: 'Dev' }, // already has an application — fails
        ],
      },
    });
    expect(result.isError).toBe(true);

    const list = await client.callTool({
      name: 'list_applications',
      arguments: { company: 'Never Inserted Co' },
    });
    expect(JSON.parse(textOf(list)).total).toBe(0);
  });

  it('record_applications_batch rejects an empty or oversized array', async () => {
    const client = await connectedClient();
    const empty = await client.callTool({
      name: 'record_applications_batch',
      arguments: { applications: [] },
    });
    expect(empty.isError).toBe(true);

    const tooMany = Array.from({ length: 101 }, (_, i) => ({
      company: `Co ${i}`,
      title: 'Dev',
    }));
    const oversized = await client.callTool({
      name: 'record_applications_batch',
      arguments: { applications: tooMany },
    });
    expect(oversized.isError).toBe(true);
  });

  it('get_vacancy reports isError for an unknown id', async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: 'get_vacancy',
      arguments: { id: 999_999 },
    });
    expect(result.isError).toBe(true);
  });

  describe('an id past Int4, such as a LinkedIn job id', () => {
    const PAST_INT4 = INT4_MAX + 1;

    /** Every number in a JSON Schema, nested ones included, as [path, maximum]. */
    function numbers(schema: unknown, at: string): [string, unknown][] {
      if (typeof schema !== 'object' || schema === null) return [];
      const own: [string, unknown][] =
        'type' in schema && (schema.type === 'integer' || schema.type === 'number')
          ? [[at, 'maximum' in schema ? schema.maximum : undefined]]
          : [];
      return [
        ...own,
        ...Object.entries(schema).flatMap(([key, value]) => numbers(value, `${at}.${key}`)),
      ];
    }

    it('every number a tool takes is capped at Int4 or lower in its schema', async () => {
      const client = await connectedClient();
      const { tools } = await client.listTools();
      const found = tools.flatMap((tool) => numbers(tool.inputSchema, tool.name));
      // The walk reaches a nested item, not only the top level.
      expect(found.map(([at]) => at)).toContain(
        'tag_vacancies.properties.items.items.properties.vacancyId',
      );
      expect(found.filter(([, max]) => typeof max !== 'number' || max > INT4_MAX)).toEqual([]);
    });

    it.each([
      ['get_vacancy', { id: PAST_INT4 }],
      ['record_application', { vacancyId: PAST_INT4 }],
      ['update_vacancy_status', { id: PAST_INT4, status: 'DECLINED' }],
    ])('%s reports it as not found', async (name, args) => {
      const client = await connectedClient();
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(`Vacancy ${PAST_INT4} not found`);
    });

    it('save_vacancy_texts refuses the whole call, the good item beside it not written', async () => {
      const client = await connectedClient();
      const id = await queued('https://example.com/int4/1');
      const fullText = 'A made-up posting. '.padEnd(200, 'x');
      const result = await client.callTool({
        name: 'save_vacancy_texts',
        arguments: {
          items: [
            { id, fullText },
            { id: PAST_INT4, fullText },
          ],
        },
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(`Vacancy ${PAST_INT4} not found`);
      expect((await prisma.vacancy.findUniqueOrThrow({ where: { id } })).fullText).toBeNull();
    });
  });

  describe('an unexpected fault', () => {
    const vacancies = new VacancyService();
    const applications = new ApplicationService();
    afterEach(() => vi.restoreAllMocks());

    it.each([
      ['get_vacancy', { id: 1 }, () => vi.spyOn(vacancies, 'getById')],
      ['list_vacancies', {}, () => vi.spyOn(vacancies, 'list')],
      ['list_applications', {}, () => vi.spyOn(applications, 'list')],
    ])('%s answers "Internal error", the real one only logged', async (name, args, method) => {
      const fault = new Error('Invalid `prisma.vacancy.findMany()` invocation: column x');
      method().mockRejectedValue(fault);
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const client = await connectedClient(userId, { vacancies, applications });

      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe('Internal error');
      expect(log).toHaveBeenCalledWith(fault);
    });
  });

  it('list_vacancies returns saved vacancies without fullText', async () => {
    const client = await connectedClient();
    await client.callTool({ name: 'save_vacancy', arguments: validArgs });

    const result = await client.callTool({ name: 'list_vacancies', arguments: {} });
    const { items, total } = JSON.parse(textOf(result));
    expect(total).toBe(1);
    expect(items[0]).not.toHaveProperty('fullText');
  });

  it('list_vacancies finds by a locale LinkedIn url with ?trk=', async () => {
    const client = await connectedClient();
    const id = await queued('https://www.linkedin.com/jobs/view/1234567890');
    await queued('https://example.com/other');

    const result = await client.callTool({
      name: 'list_vacancies',
      arguments: { applyUrl: 'https://pl.linkedin.com/jobs/view/1234567890/?trk=public_jobs' },
    });
    expect(JSON.parse(textOf(result)).items.map((i: { id: number }) => i.id)).toEqual([id]);
  });

  it('list_vacancies with applyUrl "" finds nothing', async () => {
    const client = await connectedClient();
    await queued('https://example.com/other');

    const result = await client.callTool({ name: 'list_vacancies', arguments: { applyUrl: '' } });
    expect(JSON.parse(textOf(result)).total).toBe(0);
  });

  it('list_vacancies filters by one recommendation', async () => {
    const client = await connectedClient();
    await client.callTool({ name: 'save_vacancy', arguments: validArgs });

    const total = async (recommendation: string) =>
      JSON.parse(
        textOf(await client.callTool({ name: 'list_vacancies', arguments: { recommendation } })),
      ).total;
    expect(await total('APPLY')).toBe(1);
    expect(await total('SKIP')).toBe(0);
  });

  it('both list tools take a limit of 1 to 100 and refuse the rest', async () => {
    // Nothing else exercises the bounds — every other call goes through at the defaults.
    const client = await connectedClient();

    for (const name of ['list_vacancies', 'list_applications']) {
      const atCeiling = await client.callTool({ name, arguments: { limit: 100 } });
      expect(atCeiling.isError, `${name} should take 100`).toBeFalsy();

      for (const limit of [0, -1, 101]) {
        const result = await client.callTool({ name, arguments: { limit } });
        expect(result.isError, `${name} should reject limit ${limit}`).toBe(true);
      }
    }
  });

  it('list_vacancies pages through by nextCursor without shrinking total', async () => {
    const client = await connectedClient();
    await client.callTool({
      name: 'save_vacancies_batch',
      arguments: {
        vacancies: [1, 2, 3, 4, 5].map((i) => ({
          ...validArgs,
          applyUrl: `https://example.com/jobs/${i}`,
          title: `Role ${i}`,
        })),
      },
    });

    const titles: string[] = [];
    let cursor: number | undefined;
    for (let call = 0; call < 3; call += 1) {
      const page = await client.callTool({
        name: 'list_vacancies',
        arguments: { limit: 2, cursor },
      });
      const body = JSON.parse(textOf(page));
      // `total` is the match count, not the size of the page — the same contract the
      // web app leans on to use `limit=1` as a count endpoint.
      expect(body.total).toBe(5);
      titles.push(...body.items.map((item: { title: string }) => item.title));
      cursor = body.nextCursor ?? undefined;
    }

    expect(titles).toEqual(['Role 5', 'Role 4', 'Role 3', 'Role 2', 'Role 1']);
    expect(cursor).toBeUndefined();
  });

  it('update_vacancy_status triages a vacancy; list_vacancies filters by several statuses', async () => {
    const client = await connectedClient();
    const saveResult = await client.callTool({
      name: 'save_vacancy',
      arguments: validArgs,
    });
    const { vacancy } = JSON.parse(textOf(saveResult));
    await client.callTool({
      name: 'save_vacancy',
      arguments: { ...validArgs, applyUrl: 'https://example.com/jobs/2' },
    });

    const updateResult = await client.callTool({
      name: 'update_vacancy_status',
      arguments: { id: vacancy.id, status: 'SAVED_FOR_LATER' },
    });
    const body = JSON.parse(textOf(updateResult));
    expect(body.success).toBe(true);
    expect(body.vacancy.id).toBe(vacancy.id);

    const got = await client.callTool({
      name: 'get_vacancy',
      arguments: { id: vacancy.id },
    });
    expect(JSON.parse(textOf(got)).status).toBe('SAVED_FOR_LATER');

    // A triage repeat carries no event: refused.
    const repeat = await client.callTool({
      name: 'update_vacancy_status',
      arguments: { id: vacancy.id, status: 'SAVED_FOR_LATER' },
    });
    expect(repeat.isError).toBe(true);
    expect(textOf(repeat)).toContain('already SAVED_FOR_LATER');

    const saved = await client.callTool({
      name: 'list_vacancies',
      arguments: { status: ['SAVED_FOR_LATER', 'DECLINED'] },
    });
    expect(JSON.parse(textOf(saved)).total).toBe(1);
    const applications = await client.callTool({ name: 'list_applications', arguments: {} });
    expect(JSON.parse(textOf(applications)).total).toBe(0);
  });

  it('record_application never creates: no match is "not found", nothing written', async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: 'record_application',
      arguments: { company: 'Never Analyzed Co', title: 'Staff Engineer' },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('not found');
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
  });

  it('record_application links to an analyzed vacancy and moves it to APPLIED', async () => {
    const client = await connectedClient();
    const saved = await client.callTool({ name: 'save_vacancy', arguments: validArgs });
    const { vacancy } = JSON.parse(textOf(saved));

    const recorded = await client.callTool({
      name: 'record_application',
      // `matchScore` is not in the schema: stripped, so only the analyzer writes a score.
      arguments: {
        company: 'acme',
        title: 'backend engineer',
        salaryInApplication: '100 PLN/h',
        matchScore: 12,
      },
    });
    const { success, application } = JSON.parse(textOf(recorded));
    expect(success).toBe(true);
    expect(application.id).toBe(vacancy.id);

    const got = await client.callTool({
      name: 'get_vacancy',
      arguments: { id: vacancy.id },
    });
    expect(JSON.parse(textOf(got))).toMatchObject({
      status: 'APPLIED',
      salaryInApplication: '100 PLN/h',
      matchScore: validArgs.matchScore,
    });

    const again = await client.callTool({
      name: 'record_application',
      arguments: { company: 'acme', title: 'backend engineer' },
    });
    expect(again.isError).toBe(true);

    const list = await client.callTool({ name: 'list_vacancies', arguments: {} });
    const { items, total } = JSON.parse(textOf(list));
    expect(total).toBe(1); // linked, no new vacancy created
    expect(items[0].application).toEqual({
      salaryInApplication: '100 PLN/h',
      usedTailoredResume: false,
      sentCoverLetter: false,
      timedOut: false,
    });
  });

  it('record_application takes a vacancyId instead of company + title, never both', async () => {
    const client = await connectedClient();
    const saved = await client.callTool({ name: 'save_vacancy', arguments: validArgs });
    const { vacancy } = JSON.parse(textOf(saved));

    const both = await client.callTool({
      name: 'record_application',
      arguments: { vacancyId: vacancy.id, company: 'Acme', title: 'Backend Engineer' },
    });
    expect(both.isError).toBe(true);
    const neither = await client.callTool({ name: 'record_application', arguments: {} });
    expect(neither.isError).toBe(true);

    const recorded = await client.callTool({
      name: 'record_application',
      arguments: { vacancyId: vacancy.id, salaryInApplication: '100 PLN/h', sentCoverLetter: true },
    });
    expect(JSON.parse(textOf(recorded)).application.id).toBe(vacancy.id);
    const got = await client.callTool({ name: 'get_vacancy', arguments: { id: vacancy.id } });
    expect(JSON.parse(textOf(got))).toMatchObject({
      status: 'APPLIED',
      salaryInApplication: '100 PLN/h',
      sentCoverLetter: true,
    });
  });

  it('list_applications finds an application by the posting link from an email', async () => {
    const client = await connectedClient();
    await client.callTool({
      name: 'save_vacancy',
      arguments: { ...validArgs, applyUrl: 'https://www.linkedin.com/jobs/view/3900000001/' },
    });
    await client.callTool({
      name: 'record_application',
      arguments: { company: 'Acme', title: 'Backend Engineer' },
    });

    const found = await client.callTool({
      name: 'list_applications',
      arguments: { applyUrl: 'https://www.linkedin.com/comm/jobs/view/3900000001/?trk=eml' },
    });
    expect(JSON.parse(textOf(found)).items.map((i: { company: string }) => i.company)).toEqual([
      'Acme',
    ]);
  });

  it('list_applications filters by status and search, and rejects a triage status', async () => {
    const client = await connectedClient();
    await named('Alpha Co', 'Dev');
    await client.callTool({
      name: 'record_application',
      arguments: { company: 'Alpha Co', title: 'Dev', status: 'REJECTED' },
    });
    await named('Beta Co', 'Dev');
    await client.callTool({
      name: 'record_application',
      arguments: { company: 'Beta Co', title: 'Dev' },
    });

    const rejected = await client.callTool({
      name: 'list_applications',
      arguments: { status: 'REJECTED' },
    });
    expect(JSON.parse(textOf(rejected)).total).toBe(1);

    const searched = await client.callTool({
      name: 'list_applications',
      arguments: { search: 'beta' },
    });
    expect(JSON.parse(textOf(searched)).total).toBe(1);

    const triage = await client.callTool({
      name: 'list_applications',
      arguments: { status: 'DECLINED' },
    });
    expect(triage.isError).toBe(true);
  });

  it('list_applications filters by company and title independently, AND-ed when both given', async () => {
    const client = await connectedClient();
    await named('Kappa Co', 'Backend Engineer');
    await client.callTool({
      name: 'record_application',
      arguments: { company: 'Kappa Co', title: 'Backend Engineer' },
    });
    await named('Kappa Co', 'Frontend Lead');
    await client.callTool({
      name: 'record_application',
      arguments: { company: 'Kappa Co', title: 'Frontend Lead' },
    });

    const byCompany = await client.callTool({
      name: 'list_applications',
      arguments: { company: 'kappa' },
    });
    expect(JSON.parse(textOf(byCompany)).total).toBe(2);

    const byTitle = await client.callTool({
      name: 'list_applications',
      arguments: { title: 'lead' },
    });
    expect(JSON.parse(textOf(byTitle)).total).toBe(1);

    const byBoth = await client.callTool({
      name: 'list_applications',
      arguments: { company: 'kappa', title: 'backend' },
    });
    expect(JSON.parse(textOf(byBoth)).total).toBe(1);
  });

  it('update_vacancy_status moves the pipeline stage; isError for an unknown id', async () => {
    const client = await connectedClient();
    await named('Gamma Co', 'Dev');
    const recorded = await client.callTool({
      name: 'record_application',
      arguments: { company: 'Gamma Co', title: 'Dev' },
    });
    const { application } = JSON.parse(textOf(recorded));

    const updated = await client.callTool({
      name: 'update_vacancy_status',
      arguments: { id: application.id, status: 'INTERVIEW' },
    });
    const body = JSON.parse(textOf(updated));
    expect(body.success).toBe(true);
    expect(body.vacancy.id).toBe(application.id);
    expect(body.vacancy.company).toBe('Gamma Co');

    const list = await client.callTool({
      name: 'list_applications',
      arguments: { company: 'Gamma Co' },
    });
    expect(JSON.parse(textOf(list)).items[0].status).toBe('INTERVIEW');

    const missing = await client.callTool({
      name: 'update_vacancy_status',
      arguments: { id: 999_999, status: 'INTERVIEW' },
    });
    expect(missing.isError).toBe(true);
  });

  it("record_application's comment is USER; update_vacancy_status's are AGENT", async () => {
    const client = await connectedClient();
    await named('Delta Co', 'Dev');
    const recorded = await client.callTool({
      name: 'record_application',
      arguments: { company: 'Delta Co', title: 'Dev', comment: 'Applied via referral.' },
    });
    const { application } = JSON.parse(textOf(recorded));

    await client.callTool({
      name: 'update_vacancy_status',
      arguments: {
        id: application.id,
        status: 'ACTION_NEEDED',
        comment: 'Recruiter called.',
      },
    });
    await client.callTool({
      name: 'update_vacancy_status',
      arguments: { id: application.id, status: 'INTERVIEW', comment: 'Interview on 20.09.' },
    });
    const list = await client.callTool({
      name: 'list_applications',
      arguments: { company: 'Delta Co' },
    });
    expect(
      JSON.parse(textOf(list)).items[0].comments.map((c: { source: string; body: string }) => [
        c.source,
        c.body,
      ]),
    ).toEqual([
      ['USER', 'Applied via referral.'],
      ['AGENT', 'Recruiter called.'],
      ['AGENT', 'Interview on 20.09.'],
    ]);
  });

  it('update_vacancy_status matches by company + title, e.g. from a rejection email', async () => {
    const client = await connectedClient();
    await named('Epsilon Co', 'Dev');
    const recorded = await client.callTool({
      name: 'record_application',
      arguments: { company: 'Epsilon Co', title: 'Dev' },
    });
    const { application } = JSON.parse(textOf(recorded));

    const updated = await client.callTool({
      name: 'update_vacancy_status',
      arguments: {
        company: 'epsilon co',
        title: 'DEV',
        status: 'REJECTED',
        comment: 'Rejection email received.',
      },
    });
    const parsed = JSON.parse(textOf(updated));
    expect(parsed.success).toBe(true);
    expect(parsed.vacancy.id).toBe(application.id);
    expect(parsed.vacancy.company).toBe('Epsilon Co');

    const list = await client.callTool({
      name: 'list_applications',
      arguments: { company: 'Epsilon Co' },
    });
    const item = JSON.parse(textOf(list)).items[0];
    expect(item.status).toBe('REJECTED');
    expect(item.comments).toMatchObject([{ source: 'AGENT', body: 'Rejection email received.' }]);
  });

  it('update_vacancy_status isError for an unmatched company/title', async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: 'update_vacancy_status',
      arguments: { company: 'Nobody Inc', title: 'Ghost Role', status: 'REJECTED' },
    });
    expect(result.isError).toBe(true);
  });

  it('update_vacancy_status isError for a vacancy that was never applied to', async () => {
    const client = await connectedClient();
    await client.callTool({
      name: 'save_vacancy',
      arguments: { ...validArgs, company: 'Eta Co', title: 'Dev' },
    });
    const result = await client.callTool({
      name: 'update_vacancy_status',
      arguments: { company: 'Eta Co', title: 'Dev', status: 'REJECTED' },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('not found');
  });

  it('update_vacancy_status isError for two applied vacancies matching the same company/title', async () => {
    const client = await connectedClient();
    await named('Zeta Co', 'Dev');
    await client.callTool({
      name: 'record_application',
      arguments: { company: 'Zeta Co', title: 'Dev' },
    });
    const saved = await client.callTool({
      name: 'save_vacancy',
      arguments: {
        ...validArgs,
        company: 'Zeta Co',
        title: 'Dev',
        applyUrl: 'https://example.com/z2',
      },
    });
    await client.callTool({
      name: 'record_application',
      arguments: { vacancyId: JSON.parse(textOf(saved)).vacancy.id },
    });

    const result = await client.callTool({
      name: 'update_vacancy_status',
      arguments: { company: 'Zeta Co', title: 'Dev', status: 'REJECTED' },
    });
    expect(result.isError).toBe(true);
  });

  it('update_vacancy_status isError when neither id nor company+title is given', async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: 'update_vacancy_status',
      arguments: { status: 'REJECTED' },
    });
    expect(result.isError).toBe(true);
  });
  it('update_application edits salary and the CV and letter flags only; isError for an unknown id', async () => {
    const client = await connectedClient();
    await named('Eta Co', 'Dev');
    const recorded = await client.callTool({
      name: 'record_application',
      arguments: { company: 'Eta Co', title: 'Dev', salaryInApplication: '100 PLN/h' },
    });
    const { application } = JSON.parse(textOf(recorded));

    const updated = await client.callTool({
      name: 'update_application',
      arguments: { id: application.id, usedTailoredResume: true, sentCoverLetter: true },
    });
    expect(JSON.parse(textOf(updated))).toEqual({
      success: true,
      application: { id: application.id, company: 'Eta Co', title: 'Dev' },
    });
    expect(await prisma.vacancy.findUniqueOrThrow({ where: { id: application.id } })).toMatchObject(
      {
        salaryInApplication: '100 PLN/h',
        usedTailoredResume: true,
        sentCoverLetter: true,
        status: 'APPLIED',
      },
    );

    await client.callTool({
      name: 'update_application',
      arguments: { id: application.id, salaryInApplication: '' },
    });
    expect(
      (await prisma.vacancy.findUniqueOrThrow({ where: { id: application.id } }))
        .salaryInApplication,
    ).toBeNull();

    const missing = await client.callTool({
      name: 'update_application',
      arguments: { id: 999_999, usedTailoredResume: true },
    });
    expect(missing.isError).toBe(true);
  });

  it('add_comment adds an AGENT comment by default, or a USER one, without a status move', async () => {
    const client = await connectedClient();
    await named('Theta Co', 'Dev');
    const recorded = await client.callTool({
      name: 'record_application',
      arguments: { company: 'Theta Co', title: 'Dev' },
    });
    const { application } = JSON.parse(textOf(recorded));

    await client.callTool({
      name: 'add_comment',
      arguments: { id: application.id, body: 'Email from recruiter.' },
    });
    const added = await client.callTool({
      name: 'add_comment',
      arguments: { id: application.id, body: 'My own note.', source: 'USER' },
    });
    expect(JSON.parse(textOf(added)).vacancy.id).toBe(application.id);

    const list = await client.callTool({
      name: 'list_applications',
      arguments: { company: 'Theta Co' },
    });
    const [item] = JSON.parse(textOf(list)).items;
    expect(item.status).toBe('APPLIED');
    expect(item.comments.map((c: { source: string; body: string }) => [c.source, c.body])).toEqual([
      ['AGENT', 'Email from recruiter.'],
      ['USER', 'My own note.'],
    ]);

    for (const arguments_ of [
      { id: 999_999, body: 'x' },
      { id: application.id, body: '   ' },
    ]) {
      const result = await client.callTool({ name: 'add_comment', arguments: arguments_ });
      expect(result.isError).toBe(true);
    }
  });

  it('intake_vacancy answers created with the id, a duplicate by url, created for the same name', async () => {
    const client = await connectedClient();
    const url = 'https://pl.linkedin.com/jobs/view/engineer-at-acme-3900000001?trk=x';
    const first = await client.callTool({
      name: 'intake_vacancy',
      arguments: { applyUrl: url, company: 'Acme', title: 'Engineer', source: 'linkedin' },
    });
    const stored = await prisma.vacancy.findFirstOrThrow({ where: { userId } });
    expect(JSON.parse(textOf(first))).toEqual({
      applyUrl: url,
      outcome: 'created',
      id: stored.id,
      needsText: true,
    });
    expect(stored).toMatchObject({ status: 'NEW', source: 'linkedin', recommendation: null });

    const byUrl = await client.callTool({
      name: 'intake_vacancy',
      arguments: {
        applyUrl: 'https://www.linkedin.com/jobs/view/3900000001',
        company: 'X',
        title: 'Y',
      },
    });
    expect(JSON.parse(textOf(byUrl))).toEqual({
      applyUrl: 'https://www.linkedin.com/jobs/view/3900000001',
      outcome: 'duplicate',
      id: stored.id,
      needsText: true,
    });
    const sameName = await client.callTool({
      name: 'intake_vacancy',
      arguments: { applyUrl: 'https://acme.com/jobs/7', company: 'ACME', title: 'engineer' },
    });
    expect(JSON.parse(textOf(sameName))).toMatchObject({ outcome: 'created' });
    expect(JSON.parse(textOf(sameName)).id).not.toBe(stored.id);
  });

  it('intake_vacancy tags the posting it creates', async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: 'intake_vacancy',
      arguments: {
        applyUrl: 'https://acme.com/jobs/1',
        company: 'Acme',
        title: 'Dev',
        tags: ['EU'],
      },
    });
    const { id } = JSON.parse(textOf(result));
    const links = await prisma.vacancyTag.findMany({
      where: { vacancyId: id },
      select: { tag: { select: { name: true } } },
    });
    expect(links.map((link) => link.tag.name)).toEqual(['EU']);
  });

  it('intake_vacancy isError without a url, company or title, or with a non-http url', async () => {
    const client = await connectedClient();
    for (const args of [
      { company: 'Acme', title: 'Dev' },
      { applyUrl: 'https://acme.com/jobs/1' },
      { applyUrl: 'https://acme.com/jobs/1', company: ' ', title: 'Dev' },
      { applyUrl: 'javascript:alert(1)', company: 'Acme', title: 'Dev' },
    ]) {
      expect((await client.callTool({ name: 'intake_vacancy', arguments: args })).isError).toBe(
        true,
      );
    }
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
  });

  it('intake_vacancies_batch answers every entry in order, its url as sent', async () => {
    const client = await connectedClient();
    const result = await client.callTool({
      name: 'intake_vacancies_batch',
      arguments: {
        items: [
          { applyUrl: 'https://acme.com/jobs/1?utm_source=x', company: 'Acme', title: 'QA' },
          { applyUrl: 'https://acme.com/jobs/1#apply', company: 'Acme', title: 'QA' },
          { applyUrl: 'https://acme.com/jobs/9', company: 'Acme Ltd', title: 'QA' },
        ],
      },
    });
    const { items } = JSON.parse(textOf(result));
    expect(items).toEqual([
      {
        applyUrl: 'https://acme.com/jobs/1?utm_source=x',
        outcome: 'created',
        id: items[0].id,
        needsText: true,
      },
      {
        applyUrl: 'https://acme.com/jobs/1#apply',
        outcome: 'duplicate',
        id: items[0].id,
        needsText: true,
      },
      { applyUrl: 'https://acme.com/jobs/9', outcome: 'created', id: items[2].id, needsText: true },
    ]);
    expect(items[2].id).not.toBe(items[0].id);
  });

  it('intake_vacancies_batch rejects the whole call on an entry without a url, company or title', async () => {
    const client = await connectedClient();
    const ok = { applyUrl: 'https://acme.com/jobs/1', company: 'Acme', title: 'Dev' };
    for (const bad of [
      { company: 'Acme', title: 'No link' },
      { applyUrl: 'https://acme.com/jobs/3' },
      { applyUrl: 'ftp://acme.com/jobs/3', company: 'Acme', title: 'QA' },
    ]) {
      const result = await client.callTool({
        name: 'intake_vacancies_batch',
        arguments: { items: [ok, bad] },
      });
      expect(result.isError).toBe(true);
    }
    expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
  });

  it('intake_vacancies_batch rejects an empty or oversized array', async () => {
    const client = await connectedClient();
    const empty = await client.callTool({
      name: 'intake_vacancies_batch',
      arguments: { items: [] },
    });
    expect(empty.isError).toBe(true);
    const oversized = await client.callTool({
      name: 'intake_vacancies_batch',
      arguments: {
        items: Array.from({ length: 101 }, (_, i) => ({
          applyUrl: `https://a.com/${i}`,
          company: 'A',
          title: `Role ${i}`,
        })),
      },
    });
    expect(oversized.isError).toBe(true);
  });

  it("a server for another user does not see this user's vacancy", async () => {
    const id = await queued('https://acme.com/jobs/mine');
    const other = randomUUID();
    await prisma.user.create({ data: { id: other, name: 'Other', email: `${other}@example.com` } });
    try {
      const client = await connectedClient(other);
      const list = await client.callTool({ name: 'list_vacancies', arguments: {} });
      expect(JSON.parse(textOf(list)).total).toBe(0);
      const got = await client.callTool({ name: 'get_vacancy', arguments: { id } });
      expect(got.isError).toBe(true);
    } finally {
      await prisma.user.delete({ where: { id: other } });
    }
  });

  describe('tags', () => {
    const tagNames = (rows: { name: string }[]) => rows.map((row) => row.name);

    async function call(client: Client, name: string, args: Record<string, unknown>) {
      return client.callTool({ name, arguments: args });
    }

    async function saved(client: Client, url: string, tags?: unknown): Promise<number> {
      const args = { ...validArgs, applyUrl: url, ...(tags !== undefined && { tags }) };
      const result = await call(client, 'save_vacancy', args);
      return JSON.parse(textOf(result)).vacancy.id;
    }

    async function tagsOf(client: Client, id: number): Promise<string[]> {
      const got = await call(client, 'get_vacancy', { id });
      return tagNames(JSON.parse(textOf(got)).tags);
    }

    const tagCount = () => prisma.tag.count({ where: { userId } });

    it('save_vacancy writes tags, answers with its usual ref, and every read carries them', async () => {
      const client = await connectedClient();
      const result = await call(client, 'save_vacancy', {
        ...validArgs,
        tags: ['Remote', 'Poland'],
      });
      const body = JSON.parse(textOf(result));
      expect(Object.keys(body).sort()).toEqual(['success', 'vacancy']);
      expect(Object.keys(body.vacancy).sort()).toEqual(['company', 'id', 'title']);
      const { id } = body.vacancy;

      expect(await tagsOf(client, id)).toEqual(['Poland', 'Remote']);
      const batch = await call(client, 'get_vacancies_batch', { ids: [id] });
      expect(tagNames(JSON.parse(textOf(batch))[0].tags)).toEqual(['Poland', 'Remote']);
      const listed = await call(client, 'list_vacancies', {});
      expect(tagNames(JSON.parse(textOf(listed)).items[0].tags)).toEqual(['Poland', 'Remote']);

      await call(client, 'record_application', { vacancyId: id });
      const applications = await call(client, 'list_applications', {});
      expect(tagNames(JSON.parse(textOf(applications)).items[0].tags)).toEqual([
        'Poland',
        'Remote',
      ]);
    });

    it('save_vacancy on an analysed row drops the tags with the analysis', async () => {
      const client = await connectedClient();
      const id = await saved(client, 'https://example.com/t/resave', ['First']);
      const again = await call(client, 'save_vacancy', {
        ...validArgs,
        applyUrl: 'https://example.com/t/resave',
        tags: ['Second'],
      });
      expect(JSON.parse(textOf(again)).success).toBe(false);
      expect(await tagsOf(client, id)).toEqual(['First']);
      expect(await tagCount()).toBe(1);
    });

    it('save_vacancies_batch writes each item its tags; a rejected item does not stop it', async () => {
      const client = await connectedClient();
      const item = (n: number, tags: string[]) => ({
        ...validArgs,
        company: `Company ${n}`,
        title: `Title ${n}`,
        applyUrl: `https://example.com/t/batch/${n}`,
        tags,
      });
      const result = await call(client, 'save_vacancies_batch', {
        vacancies: [item(1, ['Remote']), item(2, ['Hybrid'])],
      });
      const [one, two] = JSON.parse(textOf(result));
      expect(await tagsOf(client, one.vacancy.id)).toEqual(['Remote']);
      expect(await tagsOf(client, two.vacancy.id)).toEqual(['Hybrid']);

      const bad = await call(client, 'save_vacancies_batch', {
        vacancies: [item(3, ['On-site']), item(4, ['   ']), item(5, ['Remote'])],
      });
      expect(bad.isError).toBeFalsy();
      const saved = (n: number) => ({
        success: true,
        vacancy: { id: expect.any(Number), company: `Company ${n}`, title: `Title ${n}` },
      });
      const entries = JSON.parse(textOf(bad));
      expect(entries).toStrictEqual([
        saved(3),
        {
          success: false,
          error: 'A tag name must not be blank',
          vacancy: { company: 'Company 4', title: 'Title 4' },
        },
        saved(5),
      ]);
      const rows = await prisma.vacancy.findMany({ where: { userId }, select: { applyUrl: true } });
      expect(rows.map((row) => row.applyUrl).sort()).toEqual([
        'https://example.com/t/batch/1',
        'https://example.com/t/batch/2',
        'https://example.com/t/batch/3',
        'https://example.com/t/batch/5',
      ]);

      const retried = await call(client, 'save_vacancies_batch', {
        vacancies: [item(4, ['EU'])],
      });
      const [four] = JSON.parse(textOf(retried));
      expect(four.success).toBe(true);
      expect(await tagsOf(client, four.vacancy.id)).toEqual(['EU']);
    });

    it('save_vacancies_batch answers every rejected item on its own', async () => {
      const client = await connectedClient();
      const item = (n: number, tag: string) => ({
        ...validArgs,
        company: `Company ${n}`,
        applyUrl: `https://example.com/t/rejected/${n}`,
        tags: [tag],
      });

      const result = await call(client, 'save_vacancies_batch', {
        vacancies: [item(1, '   '), item(2, 'x'.repeat(MAX_LENGTH.tag + 1))],
      });

      expect(result.isError).toBeFalsy();
      expect(JSON.parse(textOf(result))).toStrictEqual([
        {
          success: false,
          error: 'A tag name must not be blank',
          vacancy: { company: 'Company 1', title: validArgs.title },
        },
        {
          success: false,
          error: expect.stringContaining(String(MAX_LENGTH.tag)),
          vacancy: { company: 'Company 2', title: validArgs.title },
        },
      ]);
      expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
    });

    it('tag_vacancies ignores a blank name in remove, as any unknown one', async () => {
      const client = await connectedClient();
      const id = await queued('https://example.com/t/blank-remove');

      const result = await call(client, 'tag_vacancies', {
        items: [{ vacancyId: id, add: ['Remote'], remove: ['   '] }],
      });

      expect(result.isError).toBeFalsy();
      expect(await tagsOf(client, id)).toEqual(['Remote']);
    });

    it('submit_analysis writes tags; a bad name rejects the analysis too', async () => {
      const client = await connectedClient();
      const id = await queued('https://example.com/t/submit');
      const analysis = { matchScore: 70, recommendation: 'APPLY', estimationComment: 'Fine.' };

      const rejected = await call(client, 'submit_analysis', {
        id,
        ...analysis,
        tags: ['Remote', 'x'.repeat(MAX_LENGTH.tag + 1)],
      });
      expect(rejected.isError).toBe(true);
      expect(textOf(rejected)).toContain(`at most ${MAX_LENGTH.tag}`);
      const before = JSON.parse(textOf(await call(client, 'get_vacancy', { id })));
      expect(before).toMatchObject({ status: 'NEW', recommendation: null, tags: [] });
      expect(await tagCount()).toBe(0);

      const accepted = await call(client, 'submit_analysis', { id, ...analysis, tags: ['Remote'] });
      expect(Object.keys(JSON.parse(textOf(accepted))).sort()).toEqual(['success', 'vacancy']);
      expect(await tagsOf(client, id)).toEqual(['Remote']);
    });

    it('submit_analyses_batch writes tags per item; one failure leaves no tag and no link', async () => {
      const client = await connectedClient();
      const one = await queued('https://example.com/t/a');
      const two = await queued('https://example.com/t/b');
      const analysed = await saved(client, 'https://example.com/t/c');
      const analysis = { matchScore: 70, recommendation: 'APPLY', estimationComment: 'Fine.' };

      const failed = await call(client, 'submit_analyses_batch', {
        analyses: [
          { id: one, ...analysis, tags: ['Remote'] },
          { id: analysed, ...analysis, tags: ['Hybrid'] },
        ],
      });
      expect(failed.isError).toBe(true);
      expect(await tagCount()).toBe(0);
      expect(await tagsOf(client, one)).toEqual([]);

      await call(client, 'submit_analyses_batch', {
        analyses: [
          { id: one, ...analysis, tags: ['Remote'] },
          { id: two, ...analysis, tags: ['remote', 'Hybrid'] },
        ],
      });
      expect(await tagsOf(client, one)).toEqual(['Remote']);
      expect(await tagsOf(client, two)).toEqual(['Hybrid', 'Remote']);
    });

    it('tag_vacancies adds and removes by name, one tag per spelling, and moves no status', async () => {
      const client = await connectedClient();
      const id = await saved(client, 'https://example.com/t/tagged', ['Old']);
      const before = JSON.parse(textOf(await call(client, 'get_vacancy', { id })));

      const result = await call(client, 'tag_vacancies', {
        items: [{ vacancyId: id, add: [' Remote ', 'remote'], remove: ['OLD', 'Never existed'] }],
      });
      expect(JSON.parse(textOf(result))).toEqual({ success: true });

      const after = JSON.parse(textOf(await call(client, 'get_vacancy', { id })));
      expect(tagNames(after.tags)).toEqual(['Remote']);
      expect(after.status).toBe(before.status);
      expect(after.recommendation).toBe(before.recommendation);
      expect(after.timeline).toEqual(before.timeline);
    });

    it('list_tags answers each tag with its count, by name, and only this user sees them', async () => {
      const client = await connectedClient();
      await saved(client, 'https://example.com/t/list/1', ['Remote', 'Poland']);
      await saved(client, 'https://example.com/t/list/2', ['Remote']);

      const listed = JSON.parse(textOf(await call(client, 'list_tags', {})));
      expect(listed).toEqual([
        { id: expect.any(Number), name: 'Poland', tone: 'GREY', vacancyCount: 1 },
        { id: expect.any(Number), name: 'Remote', tone: 'GREY', vacancyCount: 2 },
      ]);

      const other = randomUUID();
      await prisma.user.create({
        data: { id: other, name: 'Other', email: `${other}@example.com` },
      });
      try {
        const stranger = await connectedClient(other);
        expect(JSON.parse(textOf(await call(stranger, 'list_tags', {})))).toEqual([]);
      } finally {
        await prisma.user.delete({ where: { id: other } });
      }
    });

    it('tag_vacancies: an unknown, foreign or past-Int4 id reports not found and writes nothing', async () => {
      const client = await connectedClient();
      const id = await saved(client, 'https://example.com/t/mine');
      const other = randomUUID();
      await prisma.user.create({
        data: { id: other, name: 'Other', email: `${other}@example.com` },
      });
      try {
        const stranger = await connectedClient(other);
        const foreign = await call(stranger, 'tag_vacancies', {
          items: [{ vacancyId: id, add: ['Mine now'] }],
        });
        expect(foreign.isError).toBe(true);
        expect(textOf(foreign)).toContain('not found');
        expect(await prisma.tag.count({ where: { userId: other } })).toBe(0);
      } finally {
        await prisma.user.delete({ where: { id: other } });
      }

      const huge = 99_999_999_999;
      const pastInt4 = await call(client, 'tag_vacancies', {
        items: [
          { vacancyId: id, add: ['Remote'] },
          { vacancyId: huge, add: ['Hybrid'] },
        ],
      });
      expect(pastInt4.isError).toBe(true);
      expect(textOf(pastInt4)).toContain(`Vacancy ${huge} not found`);
      expect(await tagCount()).toBe(0);

      const pastSafe = await call(client, 'tag_vacancies', {
        items: [{ vacancyId: Number.MAX_SAFE_INTEGER + 1 }],
      });
      expect(pastSafe.isError).toBe(true);
      expect(textOf(pastSafe)).not.toContain('Internal error');
    });

    it('tag_vacancies: over the limit counted with the existing tags writes nothing', async () => {
      const client = await connectedClient();
      const names = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => `Tag ${from + i}`);
      const id = await saved(client, 'https://example.com/t/limit', names(0, TAGS_PER_VACANCY_MAX));

      const over = await call(client, 'tag_vacancies', {
        items: [{ vacancyId: id, add: ['One more'] }],
      });
      expect(over.isError).toBe(true);
      expect(textOf(over)).toContain(`more than ${TAGS_PER_VACANCY_MAX}`);
      expect(await tagCount()).toBe(TAGS_PER_VACANCY_MAX);

      const swap = await call(client, 'tag_vacancies', {
        items: [{ vacancyId: id, add: ['One more'], remove: ['Tag 0'] }],
      });
      expect(swap.isError).toBeFalsy();
      expect(await tagsOf(client, id)).toContain('One more');
    });

    // `null` must not reach core, where it would be an internal error, and a list of names is
    // capped before any query.
    describe.each([
      ['null', null],
      [
        'a list past the limit',
        Array.from({ length: TAGS_PER_VACANCY_MAX + 1 }, (_, i) => `T${i}`),
      ],
      ['a name that is not a string', [1]],
    ])('%s for the names is refused, with nothing written', (_label, names) => {
      const analysis = { matchScore: 70, recommendation: 'APPLY', estimationComment: 'Fine.' };

      it('on the two save tools', async () => {
        const client = await connectedClient();
        const args = { ...validArgs, applyUrl: 'https://example.com/t/refused', tags: names };
        const one = await call(client, 'save_vacancy', args);
        const many = await call(client, 'save_vacancies_batch', { vacancies: [args] });
        expect([one.isError, many.isError]).toEqual([true, true]);
        expect(await prisma.vacancy.count({ where: { userId } })).toBe(0);
        expect(await tagCount()).toBe(0);
      });

      it('on the two submit tools', async () => {
        const client = await connectedClient();
        const id = await queued('https://example.com/t/refused');
        const args = { id, ...analysis, tags: names };
        const one = await call(client, 'submit_analysis', args);
        const many = await call(client, 'submit_analyses_batch', { analyses: [args] });
        expect([one.isError, many.isError]).toEqual([true, true]);
        const got = JSON.parse(textOf(await call(client, 'get_vacancy', { id })));
        expect(got.recommendation).toBeNull();
        expect(await tagCount()).toBe(0);
      });

      it('on tag_vacancies, in `add` and in `remove`', async () => {
        const client = await connectedClient();
        const id = await saved(client, 'https://example.com/t/refused');
        const add = await call(client, 'tag_vacancies', { items: [{ vacancyId: id, add: names }] });
        const remove = await call(client, 'tag_vacancies', {
          items: [{ vacancyId: id, remove: names }],
        });
        expect([add.isError, remove.isError]).toEqual([true, true]);
        expect(await tagCount()).toBe(0);
      });
    });

    it('tag_vacancies rejects an empty or oversized list of items', async () => {
      const client = await connectedClient();
      const empty = await call(client, 'tag_vacancies', { items: [] });
      expect(empty.isError).toBe(true);
      const items = Array.from({ length: ANALYSIS_BATCH_MAX + 1 }, (_, i) => ({
        vacancyId: i + 1,
      }));
      const oversized = await call(client, 'tag_vacancies', { items });
      expect(oversized.isError).toBe(true);
    });

    it('the descriptions tell the rule: the write tools name list_tags, the reads name tags', async () => {
      const client = await connectedClient();
      const { tools } = await client.listTools();
      const tool = (name: string) => {
        const found = tools.find((t) => t.name === name);
        if (!found) throw new Error(`no tool ${name}`);
        return found;
      };

      for (const name of [
        'save_vacancy',
        'save_vacancies_batch',
        'submit_analysis',
        'submit_analyses_batch',
        'reanalyze_vacancies',
      ]) {
        expect(JSON.stringify(tool(name).inputSchema)).toContain('list_tags');
      }
      expect(tool('tag_vacancies').description).toContain('list_tags first');
      for (const name of [
        'get_vacancy',
        'get_vacancies_batch',
        'list_vacancies',
        'list_applications',
      ]) {
        expect(tool(name).description).toContain('tags');
      }
    });
  });
});
