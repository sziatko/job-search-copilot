import {
  INT4_MAX,
  MAX_LENGTH,
  MIN_TEXT_LENGTH,
  POSTING_TEXTS_MAX,
  type VacancyIntakeService,
} from '@job-search-copilot/core';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { BATCH_MAX, uniqueIdBatch, vacancyId } from '../common/schemas';
import { json, withDomainErrors } from '../common/tool-result';
import { TagNamesSchema } from '../vacancies/vacancies.schemas';

// All three required and checked here, so a bad entry is refused naming its field. The url
// goes on raw — core normalizes it.
const IntakeEntrySchema = z.object({
  applyUrl: z.httpUrl().max(MAX_LENGTH.url),
  company: z.string().trim().min(1).max(MAX_LENGTH.name),
  title: z.string().trim().min(1).max(MAX_LENGTH.name),
  source: z
    .string()
    .max(MAX_LENGTH.name)
    .optional()
    .describe('Where the posting was found: linkedin, justjoin, indeed, email, …'),
});

const PostingTextSchema = z.object({
  id: vacancyId.describe("The vacancy's id, from intake or list_vacancies."),
  fullText: z.string().max(MAX_LENGTH.fullText).describe('The whole posting text, not shortened.'),
});

const intakeTags = TagNamesSchema.describe(
  'Tags by name, put only on a posting this call creates — a duplicate keeps its own. ' +
    'list_tags first, reuse an existing name; a new name creates a tag. A blank name or ' +
    `one over ${MAX_LENGTH.tag} characters rejects the whole call, duplicates or not.`,
);

const OUTCOME =
  '`outcome: "created"` — never seen before, now a vacancy in status NEW, not analysed, ' +
  'no text; or `outcome: "duplicate"` — a vacancy has this url already, left untouched. ' +
  'Both carry the vacancy `id` and `needsText` (it has no posting text). Analyse only a ' +
  '`created` one: a duplicate is analysed already or waits in the queue. ' +
  'The user asks to evaluate an analysed one anyway: reanalyze_vacancies.';

/** Registers the intake tools on `server`, backed by `intake`. */
export function registerIntakeTools(
  server: McpServer,
  intake: VacancyIntakeService,
  userId: string,
): void {
  server.registerTool(
    'intake_vacancy',
    {
      title: 'Take in one posting before analysing it',
      description:
        'Call before analysing a posting. `applyUrl`, `company` and `title` are all ' +
        'required — a link alone: find it with list_vacancies({ applyUrl }) first, and ' +
        'fetch the page for its company and title only when nothing is found. The url raw ' +
        'is fine (tracking params and LinkedIn host/slug variants are normalized). Returns ' +
        `{ applyUrl, outcome, id, needsText }: ${OUTCOME} save_vacancy then attaches the ` +
        'analysis and the text. Take a posting in once: a second call finds the first. ' +
        'Several postings? Use intake_vacancies_batch.',
      inputSchema: { ...IntakeEntrySchema.shape, tags: intakeTags },
    },
    withDomainErrors(async ({ tags, ...entry }) =>
      json({ applyUrl: entry.applyUrl, ...(await intake.intake(userId, entry, tags)) }),
    ),
  );

  server.registerTool(
    'intake_vacancies_batch',
    {
      title: 'Take in several postings',
      description:
        'Batch form of intake_vacancy, same rule per entry, in order — a posting twice in ' +
        'one call is a duplicate of the first the second time. Every entry needs an ' +
        'http(s) applyUrl, a company and a title; one without them fails the whole call. ' +
        'Returns { items: [{ applyUrl, outcome, id, needsText }] }, one per ' +
        `entry in order, applyUrl exactly as you sent it: ${OUTCOME} Max ${BATCH_MAX} per ` +
        'call.',
      inputSchema: {
        tags: intakeTags,
        items: z.array(IntakeEntrySchema).min(1).max(BATCH_MAX),
      },
    },
    withDomainErrors(async ({ tags, items }) => json(await intake.intakeMany(userId, items, tags))),
  );

  server.registerTool(
    'save_vacancy_texts',
    {
      title: 'Store posting texts of vacancies that have none',
      description:
        'Add the posting text to vacancies stored without one (`needsText` from intake, ' +
        '`hasText: false` in list_vacancies), analysed or not. Writes the text only: no ' +
        'analysis, no status move. With a first analysis, pass `fullText` to the tool that ' +
        'writes it instead. Never replaces a text: a vacancy that has one, an unknown id or a ' +
        `text under ${MIN_TEXT_LENGTH} characters (a login wall, not a posting) is skipped, ` +
        `not an error. An id past ${INT4_MAX} refuses the whole call. Returns ` +
        '{ saved: [id], skipped: [id] }. Max ' +
        `${POSTING_TEXTS_MAX} per call.`,
      inputSchema: { items: uniqueIdBatch(PostingTextSchema, POSTING_TEXTS_MAX) },
    },
    withDomainErrors(async ({ items }) => json(await intake.saveTexts(userId, items))),
  );
}
