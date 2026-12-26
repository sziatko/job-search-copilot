import type { CommentSource, Prisma, Recommendation, Vacancy, VacancyStatus } from '@prisma/client';
import {
  forUser,
  isPrismaError,
  orNotFound,
  type Unscoped,
  type UserDb,
  type UserTx,
} from '../db/for-user';
import { getPrisma } from '../db/prisma-client';
import { ALL_COMMENTS } from '../domain/comments';
import { companyMatchCounts } from '../domain/company';
import {
  AlreadyAnalysedError,
  DomainError,
  InvalidApplicationInputError,
  NotAnalysedError,
  VacancyNotFoundError,
} from '../domain/errors';
import { matchKeys } from '../domain/identity';
import { usablePostingText } from '../domain/posting-text';
import { parseRecommendation } from '../domain/recommendation';
import {
  commentOn,
  firstStatus,
  isPipelineStatus,
  isTimedOut,
  statusAfterAnalysis,
  statusAfterReanalysis,
  writeStatus,
} from '../domain/status';
import { attachTags, createTags, lockVacancies, VACANCY_TAGS, withTags } from '../domain/tags';
import { applyUrlKey, buildSyntheticApplyUrl, normalizeApplyUrl } from '../domain/url';
import { readPage, sharedClauses } from '../domain/vacancy-list';
import type {
  ListVacanciesFilters,
  ListVacanciesResult,
  SaveManyVacanciesResult,
  SaveVacancyInput,
  SaveVacancyResult,
  SubmitAnalysisInput,
  VacancyDetail,
  VacancyListItem,
  VacancySort,
} from './vacancy.types';

/** The analyzer's comment: the latest `ANALYZER` row, the one written with the stored
 * score (a re-analysis adds its own, ADR-0046). A list row selects it through here
 * and flattens it with `withEstimation`; the detail reads every comment and finds the
 * same row among them (`toDetail`). */
const ANALYZER_COMMENT = {
  where: { source: 'ANALYZER' },
  orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  take: 1,
  select: { body: true },
} satisfies Prisma.Vacancy$commentsArgs;

function withEstimation<T extends { comments: { body: string }[] }>(
  row: T,
): Omit<T, 'comments'> & { estimationComment: string | null } {
  const { comments, ...rest } = row;
  return { ...rest, estimationComment: comments[0]?.body ?? null };
}

const DETAIL_INCLUDE = {
  comments: ALL_COMMENTS,
  statusChanges: {
    select: { status: true, createdAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
  tags: VACANCY_TAGS,
} satisfies Prisma.VacancyInclude;

/** The row with all its comments, plus the analyzer's (the latest `ANALYZER` one)
 * flattened out as `estimationComment`, and the status journal as `timeline`. */
function toDetail({
  statusChanges,
  ...row
}: Prisma.VacancyGetPayload<{ include: typeof DETAIL_INCLUDE }>): VacancyDetail {
  return {
    ...withTags(row),
    estimationComment: row.comments.findLast((c) => c.source === 'ANALYZER')?.body ?? null,
    timeline: statusChanges,
  };
}

/** Each sort ends on `id`, so the order is total — Prisma's cursor needs that (ADR-0030).
 * An unanalysed row (both fields null) sorts after every analysed one: Postgres puts
 * NULL last on `asc` but first on `desc`, and `matchScore` is only null where
 * `recommendation` is. */
const ORDER_BY = {
  newest: [{ createdAt: 'desc' }, { id: 'desc' }],
  oldest: [{ createdAt: 'asc' }, { id: 'asc' }],
  recommended: [{ recommendation: 'asc' }, { matchScore: 'desc' }, { id: 'desc' }],
  leastRecommended: [
    { recommendation: { sort: 'desc', nulls: 'last' } },
    { matchScore: 'desc' },
    { id: 'desc' },
  ],
  highestScore: [{ matchScore: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
  lowestScore: [{ matchScore: 'asc' }, { id: 'desc' }],
  statusAsc: [{ status: 'asc' }, { id: 'desc' }],
  statusDesc: [{ status: 'desc' }, { id: 'desc' }],
} satisfies Record<VacancySort, Prisma.VacancyOrderByWithRelationInput[]>;

/** The vacancies nobody has acted on yet — the only ones markUnavailable moves. */
const OPEN_QUEUE: readonly VacancyStatus[] = ['NEW', 'NOT_REVIEWED', 'SAVED_FOR_LATER'];

const LIST_SELECT = {
  id: true,
  createdAt: true,
  updatedAt: true,
  company: true,
  title: true,
  applyUrl: true,
  matchScore: true,
  recommendation: true,
  comments: ANALYZER_COMMENT,
  status: true,
  statusChangedAt: true,
  salaryInApplication: true,
  usedTailoredResume: true,
  sentCoverLetter: true,
  tags: VACANCY_TAGS,
} satisfies Prisma.VacancySelect;

type ApplicationColumns = Pick<
  Vacancy,
  'salaryInApplication' | 'usedTailoredResume' | 'sentCoverLetter'
>;

/** Moves what applying wrote into `application`, null outside the pipeline. */
function withApplication<
  T extends ApplicationColumns & { status: VacancyStatus; statusChangedAt: Date },
>(
  row: T,
  now: Date,
): Omit<T, keyof ApplicationColumns> & { application: VacancyListItem['application'] } {
  const { salaryInApplication, usedTailoredResume, sentCoverLetter, ...rest } = row;
  return {
    ...rest,
    application: isPipelineStatus(row.status)
      ? {
          salaryInApplication,
          usedTailoredResume,
          sentCoverLetter,
          timedOut: isTimedOut(row.status, row.statusChangedAt, now),
        }
      : null,
  };
}

interface Analysis {
  matchScore: number;
  recommendation: Recommendation;
  estimationComment: string;
  /** Filled in when the row has no text yet; never replaces one. Already through
   * `usablePostingText`. */
  fullText: string | null;
  tags: string[];
}

function toAnalysis(input: Omit<SubmitAnalysisInput, 'id'>): Analysis {
  return {
    matchScore: input.matchScore,
    recommendation: parseRecommendation(input.recommendation),
    estimationComment: input.estimationComment.trim(),
    fullText: usablePostingText(input.fullText),
    tags: input.tags ?? [],
  };
}

/**
 * The end both writers of an analysis share, after the status move: the score, the
 * recommendation, the text when the row has none, the `ANALYZER` comment, the tags. The
 * caller's transaction holds the row lock, and `hasText` was read under it.
 */
async function storeAnalysis(
  db: UserTx,
  userId: string,
  id: number,
  analysis: Analysis,
  hasText: boolean,
): Promise<Vacancy> {
  const vacancy = await db.vacancy.update({
    where: { id },
    data: {
      matchScore: analysis.matchScore,
      recommendation: analysis.recommendation,
      ...(!hasText && analysis.fullText && { fullText: analysis.fullText }),
      ...commentOn(analysis.estimationComment, 'ANALYZER'),
    },
  });
  await attachTags(db, userId, id, analysis.tags);
  return vacancy;
}

/**
 * Writes a first analysis onto an unanalysed row, in the caller's transaction — how
 * save()'s created and attached rows and submitAnalysis write one. Never over another:
 * that is `reanalyze`'s (ADR-0046).
 *
 * The conditional write comes first (`recommendation IS NULL`, a no-op `updatedAt`): it
 * takes the row lock, so a concurrent analysis of the same row waits for this one and
 * then finds it analysed. From NEW the rule's status follows, before the analysis — the
 * DB refuses an analysis on a NEW row and neither CHECK is deferrable. Any other status
 * (a vacancy applied to before its analysis) is left as it is. The tags go last: a rejected analysis never
 * reaches them, and a rejected tag rolls the analysis back.
 */
async function writeAnalysis(
  db: UserTx,
  userId: string,
  id: number,
  analysis: Analysis,
  at: Date,
): Promise<Vacancy> {
  const [row] = await db.vacancy.updateManyAndReturn({
    where: { id, recommendation: null },
    data: { updatedAt: at },
    select: { status: true, fullText: true },
  });
  if (!row) {
    // Scoped, so another user's id is not found — never "already analysed".
    throw (await db.vacancy.count({ where: { id } })) > 0
      ? new AlreadyAnalysedError(`Vacancy ${id} is already analysed`)
      : new VacancyNotFoundError(`Vacancy ${id} not found`);
  }
  if (row.status === 'NEW') {
    await writeStatus(db, id, statusAfterAnalysis(analysis.recommendation), at);
  }
  return storeAnalysis(db, userId, id, analysis, row.fullText !== null);
}

/**
 * Adds the three derived fields a list item carries — none is a column, and
 * all are computed on every list call because they are read from the page that
 * came back rather than from the database:
 *
 * - `companyMatchCount`: see `companyMatchCounts`.
 * - `hasAnalysis`: whether the vacancy has an analysis — `recommendation` is set
 *   (ADR-0033; the CHECK keeps `matchScore` in step). This is the one place that
 *   decides it, so the tables, the modals and the page cannot disagree.
 * - `hasText`: `fullText IS NOT NULL`, asked of the page's ids — the list never
 *   selects the text itself, which can be large (TOAST).
 */
async function withDerivedFields(
  db: UserDb,
  items: Omit<VacancyListItem, 'companyMatchCount' | 'hasAnalysis' | 'hasText'>[],
): Promise<VacancyListItem[]> {
  const [counts, withText] = await Promise.all([
    companyMatchCounts(
      db,
      items.map((item) => item.company),
    ),
    db.vacancy.findMany({
      where: { id: { in: items.map((item) => item.id) }, fullText: { not: null } },
      select: { id: true },
    }),
  ]);
  const textIds = new Set(withText.map((row) => row.id));
  return items.map((item) => ({
    ...item,
    // A FILTERED_OUT row is not among the counted rows, but the count includes the
    // row itself (`others = count − 1`), so it adds itself back.
    companyMatchCount: (counts.get(item.company) ?? 0) + (item.status === 'FILTERED_OUT' ? 1 : 0),
    hasAnalysis: item.recommendation !== null,
    hasText: textIds.has(item.id),
  }));
}

/**
 * Every public method takes the acting user's id first and sees only that user's
 * vacancies (`forUser`, ADR-0038): another user's id reads as an unknown one.
 */
export class VacancyService {
  /**
   * @param db the client to run against, reachable only through `forUser` (`Unscoped`).
   *   Defaults (evaluated on construction, not import) to the lazy process-wide client so
   *   DI-less entrypoints (the MCP server) can `new` this directly; Nest passes its
   *   lifecycle-managed PrismaService client.
   */
  constructor(private readonly db: Unscoped = getPrisma()) {}

  /**
   * Persist a freshly analyzed vacancy, keyed by applyUrl. A stored analysis is
   * never replaced here (ADR-0033, ADR-0046):
   * - no row with this applyUrl → created (`created: true`);
   * - a row without an analysis (taken in by intake) → the analysis is attached to it,
   *   and the posting text when the row has none (`attached: true`);
   * - a row with one → returned untouched, the incoming analysis discarded (both false).
   * The unique constraint on (userId, applyUrl) is the real guard; the pre-check just avoids a
   * guaranteed-failing insert on the common path.
   *
   * Either way the analysis goes through writeAnalysis: a new row's journal is NEW, then
   * the rule's status (`statusAfterAnalysis`), in one transaction and both dated now.
   */
  async save(userId: string, input: SaveVacancyInput): Promise<SaveVacancyResult> {
    const db = forUser(this.db, userId);
    // Neutralized *before* the dedup lookup, not at the insert: applyUrl is the key,
    // so a sanitized insert against an unsanitized lookup would miss its own row and
    // trip the unique constraint. A bad scheme costs the link, never the analysis —
    // postings are scraped from the open web and are untrusted input.
    const applyUrl =
      normalizeApplyUrl(input.applyUrl) ??
      buildSyntheticApplyUrl(input.company, input.title, new Date());

    const where = { userId_applyUrl: { userId, applyUrl } };
    const existing = await db.vacancy.findUnique({ where });
    if (existing && existing.recommendation !== null) {
      return { created: false, attached: false, vacancy: existing };
    }

    const analysis = toAnalysis(input);
    const at = new Date();
    if (existing) {
      const vacancy = await db.$transaction((db) =>
        writeAnalysis(db, userId, existing.id, analysis, at),
      );
      return { created: false, attached: true, vacancy };
    }
    try {
      const vacancy = await db.$transaction(async (db) => {
        const { id } = await db.vacancy.create({
          data: {
            userId,
            company: input.company,
            title: input.title,
            applyUrl,
            ...matchKeys(input.company, input.title),
            fullText: analysis.fullText,
            ...firstStatus(at),
          },
          select: { id: true },
        });
        return writeAnalysis(db, userId, id, analysis, at);
      });
      return { created: true, attached: false, vacancy };
    } catch (err) {
      // Lost a race with a concurrent save of the same applyUrl — the other write won.
      if (isPrismaError(err, 'P2002')) {
        const raced = await db.vacancy.findUnique({ where });
        if (raced) {
          return { created: false, attached: false, vacancy: raced };
        }
      }
      throw err;
    }
  }

  /**
   * Writes the analysis of a vacancy that exists and has none (ADR-0033) — the queue's
   * way back in. From NEW it moves the vacancy by the rule (`SKIP` → FILTERED_OUT, else
   * NOT_REVIEWED, both journaled); any other status is untouched. Throws
   * AlreadyAnalysedError when it has one (nothing written), VacancyNotFoundError for an
   * unknown id.
   */
  submitAnalysis(userId: string, { id, ...input }: SubmitAnalysisInput): Promise<Vacancy> {
    return forUser(this.db, userId).$transaction((db) =>
      writeAnalysis(db, userId, id, toAnalysis(input), new Date()),
    );
  }

  /** submitAnalysis for several, in order and in one transaction: one failure (already
   * analysed, unknown id, a bad recommendation) writes none of them. The transports cap
   * a batch at ANALYSIS_BATCH_MAX. */
  submitAnalyses(userId: string, inputs: SubmitAnalysisInput[]): Promise<Vacancy[]> {
    return forUser(this.db, userId).$transaction(async (db) => {
      const at = new Date();
      await lockVacancies(
        db,
        userId,
        inputs.map((input) => input.id),
      );
      await createTags(
        db,
        userId,
        inputs.flatMap((input) => input.tags ?? []),
      );
      const rows: Vacancy[] = [];
      for (const { id, ...input } of inputs) {
        rows.push(await writeAnalysis(db, userId, id, toAnalysis(input), at));
      }
      return rows;
    });
  }

  /**
   * Replaces the analysis of vacancies that have one (ADR-0046) — the only path that does,
   * and a deliberate one: the score and the recommendation are overwritten, the new
   * comment becomes `estimationComment` and the old one stays among the comments. The
   * status moves by `statusAfterReanalysis`, journaled. Tags are added, a text only fills
   * an empty one. In order, all or nothing: an unknown id (VacancyNotFoundError), a
   * vacancy without an analysis (NotAnalysedError) or a blank comment
   * (InvalidApplicationInputError) writes none.
   */
  async reanalyze(userId: string, inputs: SubmitAnalysisInput[]): Promise<Vacancy[]> {
    const items = inputs.map(({ id, ...input }) => ({ id, analysis: toAnalysis(input) }));
    const blank = items.find((item) => !item.analysis.estimationComment);
    if (blank) {
      throw new InvalidApplicationInputError(
        `The re-analysis of vacancy ${blank.id} needs an estimationComment`,
      );
    }
    return forUser(this.db, userId).$transaction(async (db) => {
      const known = await lockVacancies(
        db,
        userId,
        items.map((item) => item.id),
      );
      await createTags(
        db,
        userId,
        items.flatMap((item) => item.analysis.tags),
      );
      // Dated after the lock, so a move it waited for sorts first in the journal.
      const at = new Date();
      const rows: Vacancy[] = [];
      for (const { id, analysis } of items) {
        // Read under the lock: a status the user has just set is the one the rule sees. Only
        // an id it found: one past Int4 makes the query throw.
        const row = known.has(id)
          ? await db.vacancy.findUnique({
              where: { id },
              select: { status: true, recommendation: true, fullText: true },
            })
          : null;
        if (!row) throw new VacancyNotFoundError(`Vacancy ${id} not found`);
        if (row.recommendation === null) {
          throw new NotAnalysedError(`Vacancy ${id} has no analysis to replace`);
        }
        const next = statusAfterReanalysis(row.status, row.recommendation, analysis.recommendation);
        if (next) await writeStatus(db, id, next, at);
        rows.push(await storeAnalysis(db, userId, id, analysis, row.fullText !== null));
      }
      return rows;
    });
  }

  /**
   * Save a batch, one applyUrl-dedup save() per item. Not wrapped in a transaction,
   * unlike ApplicationService.recordMany: each save() is already self-contained (its
   * own P2002 race handling), and partial progress across a batch is what we want —
   * one bad item shouldn't roll back the good ones. An item that throws a DomainError
   * becomes its entry in `results` and the batch goes on; any other error stops it and
   * is thrown.
   */
  async saveMany(userId: string, inputs: SaveVacancyInput[]): Promise<SaveManyVacanciesResult> {
    const results: SaveManyVacanciesResult['results'] = [];
    for (const input of inputs) {
      try {
        results.push(await this.save(userId, input));
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        results.push({ error });
      }
    }
    return { results };
  }

  async getById(userId: string, id: number): Promise<VacancyDetail | null> {
    const row = await forUser(this.db, userId).vacancy.findUnique({
      where: { id },
      include: DETAIL_INCLUDE,
    });
    return row ? toDetail(row) : null;
  }

  /** Several as getById returns each, in `ids` order — the analysis queue's read. Throws
   * VacancyNotFoundError naming every id not found (unknown or another user's). */
  async getMany(userId: string, ids: number[]): Promise<VacancyDetail[]> {
    const rows = await forUser(this.db, userId).vacancy.findMany({
      where: { id: { in: ids } },
      include: DETAIL_INCLUDE,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new VacancyNotFoundError(`Vacancy ${missing.join(', ')} not found`);
    }
    return ids.map((id) => toDetail(byId.get(id) as (typeof rows)[number]));
  }

  /** List/search — omits fullText to keep results compact. Use getById for the full record. */
  async list(userId: string, filters: ListVacanciesFilters = {}): Promise<ListVacanciesResult> {
    const db = forUser(this.db, userId);
    const clauses = await sharedClauses(db, filters);
    if (filters.status?.length) clauses.push({ status: { in: filters.status } });
    if (filters.addedFrom || filters.addedTo) {
      clauses.push({ createdAt: { gte: filters.addedFrom, lt: filters.addedTo } });
    }
    if (filters.applyUrl !== undefined) {
      clauses.push({ applyUrl: { in: filters.applyUrl.map(applyUrlKey) } });
    }
    if (filters.hasText !== undefined) {
      clauses.push({ fullText: filters.hasText ? { not: null } : null });
    }

    const { items, total, nextCursor } = await readPage(db, clauses, filters, (page) =>
      db.vacancy.findMany({
        ...page,
        orderBy: ORDER_BY[filters.sort ?? 'newest'],
        select: LIST_SELECT,
      }),
    );
    // One clock for the page's `timedOut` flags.
    const now = new Date();
    return {
      items: await withDerivedFields(
        db,
        items.map((row) => withApplication(withTags(withEstimation(row)), now)),
      ),
      total,
      nextCursor,
    };
  }

  /** Moves the vacancy to `status` through writeStatus — a repeated pipeline status is
   * an event, a repeated triage one throws SameStatusError. `comment`, when not blank,
   * becomes a `source` comment in the same transaction (Save for later's note) — USER
   * from the web, AGENT from an API key. Throws VacancyNotFoundError when no vacancy has
   * this id. */
  updateStatus(
    userId: string,
    id: number,
    status: VacancyStatus,
    comment?: string,
    source: CommentSource = 'USER',
  ): Promise<VacancyDetail> {
    return forUser(this.db, userId).$transaction(async (db) => {
      await writeStatus(db, id, status);
      const data = commentOn(comment, source);
      return toDetail(
        await orNotFound(db.vacancy.update({ where: { id }, data, include: DETAIL_INCLUDE }), id),
      );
    });
  }

  /** Postings that no longer take applications (ADR-0040), in one transaction: a vacancy
   * still in the queue (OPEN_QUEUE) moves to UNAVAILABLE, its `reason` a `source`
   * comment. Any other — moved by the user since the caller read the list, unknown,
   * another user's — is skipped and left untouched. */
  markUnavailable(
    userId: string,
    items: { id: number; reason: string }[],
    source: CommentSource = 'AGENT',
  ): Promise<{ moved: number[]; skipped: number[] }> {
    return forUser(this.db, userId).$transaction(
      async (db) => {
        // In id order, as every write of tags takes them, or a batch in another order deadlocks.
        await lockVacancies(
          db,
          userId,
          items.map((item) => item.id),
        );
        const moved: number[] = [];
        const skipped: number[] = [];
        for (const { id, reason } of items) {
          if (await writeStatus(db, id, 'UNAVAILABLE', undefined, OPEN_QUEUE)) {
            await db.vacancy.update({ where: { id }, data: commentOn(reason, source) });
            moved.push(id);
          } else {
            skipped.push(id);
          }
        }
        return { moved, skipped };
      },
      // The intake batch's ceiling: 100 items over a remote DB.
      { timeout: 60_000 },
    );
  }
}
