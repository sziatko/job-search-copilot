import { ANALYSIS_BATCH_MAX, MAX_LENGTH, type VacancyService } from '@job-search-copilot/core';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { BATCH_MAX, PAGING_NOTE, pagination, uniqueIdBatch, vacancyId } from '../common/schemas';
import { json, ref, toolError, withDomainErrors } from '../common/tool-result';
import {
  RecommendationEnum,
  SaveVacancyItemSchema,
  SubmitAnalysisItemSchema,
  TAGS_NOTE,
  VacancyStatusEnum,
} from './vacancies.schemas';

/** The rule the server applies when it writes a first analysis — said in the tools that
 * write one (Claude Desktop drops SERVER_INSTRUCTIONS); a batch form refers to its single. */
const ANALYSIS_RULE =
  'A first analysis moves the status itself, never the caller: from NEW, SKIP → FILTERED_OUT, ' +
  'anything else → NOT_REVIEWED (both journaled); from any other status it moves nothing.';

/** The one exception to "written once", said beside that rule (ADR-0046). */
const REANALYSIS_NOTE = 'Only reanalyze_vacancies replaces one, and only when the user asks.';

/** Registers the vacancy tools on `server`, backed by `vacancies`. A vacancy's status
 * is set through update_vacancy_status, with the application tools. */
export function registerVacancyTools(
  server: McpServer,
  vacancies: VacancyService,
  userId: string,
): void {
  server.registerTool(
    'save_vacancy',
    {
      title: 'Save analyzed vacancy',
      description:
        'Save an analyzed vacancy, keyed by applyUrl. intake_vacancy comes first, before ' +
        'the analysis: it creates a new posting as a vacancy in status NEW, with no ' +
        'analysis, and save_vacancy then attaches the analysis to it. The analysis is ' +
        'written once: an existing applyUrl without one gets this analysis (and the ' +
        'posting text, if it had none); one that has an analysis keeps it, and the ' +
        `incoming one is discarded, its tags too. ${REANALYSIS_NOTE} ${ANALYSIS_RULE} ` +
        'Returns { success, ' +
        'vacancy: { id, company, title } } — `success` is false when the analysis was dropped as a ' +
        'duplicate. Use get_vacancy(id) to read back the full stored record. Saving ' +
        'several vacancies from one analysis run? Use save_vacancies_batch instead.',
      inputSchema: SaveVacancyItemSchema.shape,
    },
    withDomainErrors(async (input) => {
      const result = await vacancies.save(userId, input);
      return json({
        success: result.created || result.attached,
        vacancy: ref(result.vacancy),
      });
    }),
  );

  server.registerTool(
    'save_vacancies_batch',
    {
      title: 'Save multiple analyzed vacancies in one call',
      description:
        'Batch form of save_vacancy — same applyUrl rule per item (an existing applyUrl ' +
        'without an analysis gets this one; one with an analysis is skipped, not ' +
        'overwritten). Returns one entry per input, same order and same shape as ' +
        'save_vacancy: { success, vacancy: { id, company, title } }. Use this instead of N ' +
        'separate save_vacancy calls when saving a batch from one analysis run. Not one ' +
        'transaction: a rejected item (a bad tag, say) is not written, its entry is ' +
        '{ success: false, error, vacancy: { company, title } }, and the others are saved. ' +
        'Fix that item and send only it again. success: false without `error` is a ' +
        'duplicate. After `Internal error`, send the whole batch again once; if it comes ' +
        `back, save the items one by one. Max ${BATCH_MAX} per call.`,
      inputSchema: { vacancies: z.array(SaveVacancyItemSchema).min(1).max(BATCH_MAX) },
    },
    withDomainErrors(async ({ vacancies: items }) => {
      const { results } = await vacancies.saveMany(userId, items);
      const compact = results.map((r, index) => {
        if ('error' in r) {
          const item = items[index];
          if (item === undefined) throw new Error(`No input for the result at index ${index}`);
          const { company, title } = item;
          return { success: false, error: r.error.message, vacancy: { company, title } };
        }
        return { success: r.created || r.attached, vacancy: ref(r.vacancy) };
      });
      return json(compact);
    }),
  );

  server.registerTool(
    'submit_analysis',
    {
      title: 'Submit the analysis of a vacancy already stored',
      description:
        'Write the analysis of a vacancy that is stored without one, by its id — one ' +
        'waiting in the analysis queue (status NEW) or an application recorded without a ' +
        'score. The analysis is written once: a vacancy that already has one is an error, ' +
        `and nothing is written. ${REANALYSIS_NOTE} ${ANALYSIS_RULE} Returns { success: ` +
        'true, vacancy: { id, company, title } }. Several? Use submit_analyses_batch.',
      inputSchema: SubmitAnalysisItemSchema.shape,
    },
    withDomainErrors(async (input) =>
      json({ success: true, vacancy: ref(await vacancies.submitAnalysis(userId, input)) }),
    ),
  );

  server.registerTool(
    'submit_analyses_batch',
    {
      title: 'Submit several analyses in one call',
      description:
        'Batch form of submit_analysis, same rule per item, in one transaction: all or ' +
        'nothing — one item that fails (already analysed, unknown id, a bad tag) writes none ' +
        'of them, their tags included; fix or drop it and send the rest again. Returns one ' +
        'entry per input, same order: ' +
        `{ success: true, vacancy: { id, company, title } }. Max ${ANALYSIS_BATCH_MAX} per ` +
        'call.',
      inputSchema: {
        analyses: z.array(SubmitAnalysisItemSchema).min(1).max(ANALYSIS_BATCH_MAX),
      },
    },
    withDomainErrors(async ({ analyses }) => {
      const rows = await vacancies.submitAnalyses(userId, analyses);
      return json(rows.map((row) => ({ success: true, vacancy: ref(row) })));
    }),
  );

  server.registerTool(
    'reanalyze_vacancies',
    {
      title: 'Replace the analysis of vacancies already analysed',
      description:
        'Only when the user asks to re-analyse (re-score) these vacancies — never in a ' +
        'queue run, on a retry, or because submit_analysis refused. Overwrites matchScore ' +
        'and recommendation, the old ones are not kept; the new estimationComment (not ' +
        'blank) is the one shown, the old stays among the comments. `tags` are added to ' +
        'those the vacancy has. The server moves the status, and only from the one the ' +
        'old recommendation gives, whoever set it: SKIP and FILTERED_OUT → NOT_REVIEWED when ' +
        'the new one is not SKIP; non-SKIP and NOT_REVIEWED → FILTERED_OUT on SKIP. Any other ' +
        'status stays (DECLINED too: update_vacancy_status, if the user wants it back). One ' +
        'transaction, all or nothing: an unknown id, a vacancy without an analysis (that ' +
        'is submit_analysis) or a bad tag writes none. Returns one entry per input, same ' +
        'order: { success: true, vacancy: { id, company, title } }. Max ' +
        `${ANALYSIS_BATCH_MAX} per call.`,
      inputSchema: { analyses: uniqueIdBatch(SubmitAnalysisItemSchema, ANALYSIS_BATCH_MAX) },
    },
    withDomainErrors(async ({ analyses }) => {
      const rows = await vacancies.reanalyze(userId, analyses);
      return json(rows.map((row) => ({ success: true, vacancy: ref(row) })));
    }),
  );

  server.registerTool(
    'get_vacancy',
    {
      title: 'Get vacancy by id',
      description:
        'Fetch one vacancy including its full text (e.g. for resume tailoring), its ' +
        `status, ${TAGS_NOTE}, every comment — [{ id, createdAt, body, source }], oldest ` +
        'first (the latest ANALYZER one, also `estimationComment`, is behind the score) — and ' +
        'its status timeline — [{ status, createdAt }], oldest first.',
      inputSchema: { id: vacancyId },
    },
    withDomainErrors(async ({ id }) => {
      const vacancy = await vacancies.getById(userId, id);
      return vacancy ? json(vacancy) : toolError(`Vacancy ${id} not found`);
    }),
  );

  server.registerTool(
    'get_vacancies_batch',
    {
      title: 'Get several vacancies by id',
      description:
        'Batch form of get_vacancy: each vacancy as get_vacancy returns it, fullText and ' +
        'tags included, in the order of `ids`. The analysis queue: list_vacancies({ status: ' +
        "['NEW'], hasText: true }) → get_vacancies_batch → score each → " +
        'submit_analyses_batch. An unknown id is an error naming it. Max ' +
        `${ANALYSIS_BATCH_MAX} per call.`,
      inputSchema: { ids: z.array(vacancyId).min(1).max(ANALYSIS_BATCH_MAX) },
    },
    withDomainErrors(async ({ ids }) => json(await vacancies.getMany(userId, ids))),
  );

  server.registerTool(
    'list_vacancies',
    {
      title: 'List / search vacancies',
      description:
        'List vacancies, newest first, with optional filters: recommendation; status, ' +
        'any of a list (NEW — waiting for an analysis; triage NOT_REVIEWED, ' +
        'SAVED_FOR_LATER, DECLINED, UNAVAILABLE, FILTERED_OUT — screened out before ' +
        'triage; then the pipeline: APPLIED … REJECTED); hasText — true: only vacancies ' +
        'with posting text, false: only those without; company, title — ILIKE %term%, ' +
        'case-insensitive; applyUrl — the vacancy with that posting link, raw is fine ' +
        `(normalized as saved). Each item carries hasAnalysis, hasText and ${TAGS_NOTE}; ` +
        'matchScore and recommendation are null until analysed; application — what ' +
        'applying wrote: salaryInApplication, usedTailoredResume, sentCoverLetter and ' +
        'timedOut — is null for a vacancy not in the pipeline. Does not include fullText ' +
        `— use get_vacancy / get_vacancies_batch for that. ${PAGING_NOTE}`,
      inputSchema: {
        recommendation: RecommendationEnum.optional(),
        status: z.array(VacancyStatusEnum).optional(),
        hasText: z.boolean().optional(),
        company: z.string().max(MAX_LENGTH.name).optional(),
        title: z.string().max(MAX_LENGTH.name).optional(),
        applyUrl: z.string().max(MAX_LENGTH.url).optional(),
        ...pagination,
      },
    },
    // One url and one recommendation here; core takes lists. `""` stays a one-item list,
    // so it finds nothing.
    withDomainErrors(async ({ applyUrl, recommendation, ...filters }) =>
      json(
        await vacancies.list(userId, {
          ...filters,
          applyUrl: applyUrl === undefined ? undefined : [applyUrl],
          recommendation: recommendation && [recommendation],
        }),
      ),
    ),
  );
}
