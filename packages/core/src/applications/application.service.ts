import type { CommentSource, Prisma, VacancyStatus } from '@prisma/client';
import { forUser, orNotFound, type Unscoped, type UserDb, type UserTx } from '../db/for-user';
import { textFilters } from '../db/like';
import { cursorArgs, keepCursorRow, toCursorPage } from '../db/paging';
import { getPrisma } from '../db/prisma-client';
import { ALL_COMMENTS } from '../domain/comments';
import { companyMatchCounts, sameCompanyNames } from '../domain/company';
import {
  AlreadyAppliedError,
  AmbiguousVacancyMatchError,
  InvalidApplicationInputError,
  VacancyNotFoundError,
} from '../domain/errors';
import { matchKeys } from '../domain/identity';
import {
  activeWhere,
  commentOn,
  isTimedOut,
  PIPELINE_STATUSES,
  SET_ASIDE_STATUSES,
  TRIAGE_STATUSES,
  timedOutWhere,
  writeStatus,
} from '../domain/status';
import { VACANCY_TAGS, withTags } from '../domain/tags';
import { applyUrlKey, normalizeApplyUrl } from '../domain/url';
import type {
  ApplicationListItem,
  ApplicationSort,
  ListApplicationsFilters,
  ListApplicationsResult,
  RecordApplicationInput,
  UpdateApplicationInput,
} from './application.types';
import { isById } from './application.types';

/** The Vacancy fields the /applications page reads. */
const APPLICATION_SELECT = {
  id: true,
  status: true,
  statusChangedAt: true,
  salaryInApplication: true,
  usedTailoredResume: true,
  sentCoverLetter: true,
  company: true,
  title: true,
  applyUrl: true,
  matchScore: true,
  recommendation: true,
  comments: ALL_COMMENTS,
  tags: VACANCY_TAGS,
  // appliedAt: the latest APPLIED row — a vacancy can be applied to, set back, and
  // applied to again.
  statusChanges: {
    where: { status: 'APPLIED' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
    select: { createdAt: true },
  },
} satisfies Prisma.VacancySelect;

type ApplicationRow = Prisma.VacancyGetPayload<{ select: typeof APPLICATION_SELECT }>;

/** A scoped client or its interactive transaction. */
type Db = UserDb | UserTx;

const PIPELINE: VacancyStatus[] = [...PIPELINE_STATUSES];

/** Each sort ends on `id`, so the order is total — Prisma's cursor needs that (ADR-0030):
 * rows can share one `statusChangedAt`. */
const ORDER_BY = {
  // The last move first — a fresh application tops the list; a comment or an edit does
  // not reorder.
  newest: [{ statusChangedAt: 'desc' }, { id: 'desc' }],
  oldest: [{ statusChangedAt: 'asc' }, { id: 'asc' }],
  // Postgres puts NULL first on `desc`, last on `asc`.
  highestScore: [{ matchScore: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
  lowestScore: [{ matchScore: 'asc' }, { id: 'desc' }],
  statusAsc: [{ status: 'asc' }, { id: 'desc' }],
  statusDesc: [{ status: 'desc' }, { id: 'desc' }],
} satisfies Record<ApplicationSort, Prisma.VacancyOrderByWithRelationInput[]>;

/** `now` is the timeout clock's; a list passes the one its `where` used. */
function flatten({ statusChanges, ...row }: ApplicationRow, now = new Date()): ApplicationListItem {
  return {
    ...withTags(row),
    timedOut: isTimedOut(row.status, row.statusChangedAt, now),
    appliedAt: statusChanges[0]?.createdAt ?? null,
  };
}

/** One update, returned flattened; VacancyNotFoundError when no vacancy of this user has
 * this id (`orNotFound`). */
async function updateRow(
  db: Db,
  id: number,
  data: Prisma.VacancyUpdateInput,
): Promise<ApplicationListItem> {
  return flatten(
    await orNotFound(db.vacancy.update({ where: { id }, data, select: APPLICATION_SELECT }), id),
  );
}

/**
 * /applications' view of the vacancies: those with a pipeline status. Not a second
 * status zone — applying moves the vacancy's own `status`, and `id` is the vacancy's.
 */
export class ApplicationService {
  /** @param db only ever used through `forUser` (every public method takes the user's id
   *   first, ADR-0038). Defaults (on construction, not import) to the lazy process-wide client —
   *   same rationale as VacancyService. Nest passes its managed client. */
  constructor(private readonly db: Unscoped = getPrisma()) {}

  /**
   * Record that the user applied to a role. In one transaction: find the vacancy (by
   * id, else by url, else by (company,title): the only match, or the only one not set aside
   * — never created, ADR-0045), move it to APPLIED (then to
   * `status`, if given), and set salary / CV / comment — a `source` comment: USER (the
   * user's note, from the web or MCP), AGENT from a REST API key. Throws a DomainError on
   * blank input, a vacancy not found, an ambiguous (company,title) match, or a vacancy
   * already in the pipeline.
   */
  record(
    userId: string,
    input: RecordApplicationInput,
    source: CommentSource = 'USER',
  ): Promise<ApplicationListItem> {
    return forUser(this.db, userId).$transaction((db) => recordWithin(db, userId, input, source));
  }

  /**
   * Record a whole batch atomically — one transaction, all rows or none. A thrown
   * row rolls everything back, so a failed batch leaves nothing and is safe to retry.
   * Limit: takes its vacancies in request order, not by id as a write of tags does, because a
   * row found by its url has no id yet. Past that: a deadlock with an overlapping batch of tags
   * rolls one of them back, and a retry succeeds.
   */
  recordMany(userId: string, inputs: RecordApplicationInput[]): Promise<ApplicationListItem[]> {
    return forUser(this.db, userId).$transaction(async (db) => {
      const results: ApplicationListItem[] = [];
      for (const input of inputs) {
        results.push(await recordWithin(db, userId, input, 'USER'));
      }
      return results;
    });
  }

  async list(
    userId: string,
    filters: ListApplicationsFilters = {},
  ): Promise<ListApplicationsResult> {
    const db = forUser(this.db, userId);
    // Every clause narrows: AND-ed together, so giving more than one is well-defined.
    const vacancyFilters = textFilters(filters);
    if (filters.sameCompanyAs) {
      vacancyFilters.push({
        company: { in: await sameCompanyNames(db, filters.sameCompanyAs) },
      });
    }
    // One clock for the filter and each item's flag, so a row cannot match
    // `timedOut` and come back `timedOut: false`.
    const now = new Date();
    if (filters.state) {
      vacancyFilters.push(filters.state === 'active' ? activeWhere(now) : timedOutWhere(now));
    }

    const where: Prisma.VacancyWhereInput = {
      status: { in: filters.status?.length ? filters.status : PIPELINE },
      ...(filters.recommendation?.length && { recommendation: { in: filters.recommendation } }),
      ...(filters.tag?.length && { tags: { some: { tagId: { in: filters.tag } } } }),
      ...((filters.minScore !== undefined || filters.maxScore !== undefined) && {
        matchScore: { gte: filters.minScore, lte: filters.maxScore },
      }),
      ...((filters.movedFrom || filters.movedTo) && {
        statusChangedAt: { gte: filters.movedFrom, lt: filters.movedTo },
      }),
      ...(filters.applyUrl !== undefined && { applyUrl: applyUrlKey(filters.applyUrl) }),
      ...(vacancyFilters.length > 0 && { AND: vacancyFilters }),
    };

    const limit = filters.limit ?? 50;
    const { cursor } = filters;

    const [rows, total] = await Promise.all([
      db.vacancy.findMany({
        where: keepCursorRow(where, cursor),
        orderBy: ORDER_BY[filters.sort ?? 'newest'],
        ...cursorArgs(cursor, limit),
        select: APPLICATION_SELECT,
      }),
      db.vacancy.count({ where }),
    ]);

    const { items, nextCursor } = toCursorPage(rows, cursor, limit);
    const counts = await companyMatchCounts(
      db,
      items.map((row) => row.company),
    );
    return {
      items: items.map((row) => ({
        ...flatten(row, now),
        companyMatchCount: counts.get(row.company) ?? 0,
      })),
      total,
      nextCursor,
    };
  }

  /**
   * Moves the vacancy to `status` through writeStatus — any status, triage included; a
   * repeated pipeline status is an event, a repeated triage one throws SameStatusError.
   * `note`, when not blank, becomes a new `source`
   * comment in the same transaction. `source` is the
   * caller's: AGENT over MCP or a REST API key, USER from the web. Throws VacancyNotFoundError for an unknown id.
   */
  updateStatus(
    userId: string,
    id: number,
    status: VacancyStatus,
    note: string | undefined,
    source: CommentSource,
  ): Promise<ApplicationListItem> {
    return forUser(this.db, userId).$transaction(async (db) => {
      await writeStatus(db, id, status);
      return updateRow(db, id, commentOn(note, source));
    });
  }

  /**
   * Edit what was entered when applying — the apply modal re-opened. A field left
   * out is untouched; a blank string clears it. A non-blank `comment` adds a `source`
   * comment (USER from the web, AGENT from an API key) — it edits none. Throws
   * VacancyNotFoundError for an unknown id.
   */
  update(
    userId: string,
    id: number,
    input: UpdateApplicationInput,
    source: CommentSource = 'USER',
  ): Promise<ApplicationListItem> {
    const text = (value: string | null | undefined) =>
      value === undefined ? undefined : value?.trim() || null;
    return updateRow(forUser(this.db, userId), id, {
      salaryInApplication: text(input.salaryInApplication),
      usedTailoredResume: input.usedTailoredResume,
      sentCoverLetter: input.sentCoverLetter,
      ...commentOn(input.comment, source),
    });
  }

  /**
   * A new dated `source` comment on any vacancy, no status move. Earlier comments are
   * never changed. Throws InvalidApplicationInputError for a blank body,
   * VacancyNotFoundError for an unknown id.
   */
  async addComment(
    userId: string,
    id: number,
    body: string,
    source: CommentSource,
  ): Promise<ApplicationListItem> {
    if (!body.trim()) {
      throw new InvalidApplicationInputError('`body` must not be blank.');
    }
    return updateRow(forUser(this.db, userId), id, commentOn(body, source));
  }

  /**
   * Same as updateStatus, but for a caller that only knows (company, title) — the
   * natural shape for an agent reading e.g. a rejection/offer email, which has no
   * id. A unique (company, title) match by name (`findVacancyMatches`) among the
   * vacancies already applied to (PIPELINE_STATUSES) — an email about a vacancy never applied to is not
   * a status move, so it is not found and the agent routes the email to need-attention.
   * Throws VacancyNotFoundError when nothing matches — it never creates anything — and
   * AmbiguousVacancyMatchError for 2+ matches.
   */
  async updateStatusByVacancy(
    userId: string,
    company: string,
    title: string,
    status: VacancyStatus,
    note: string | undefined,
    source: CommentSource,
  ): Promise<ApplicationListItem> {
    const trimmedCompany = company.trim();
    const trimmedTitle = title.trim();
    if (!trimmedCompany || !trimmedTitle) {
      throw new InvalidApplicationInputError('company and title are required');
    }

    const matches = (
      await findVacancyMatches(forUser(this.db, userId), trimmedCompany, trimmedTitle)
    ).filter((m) => PIPELINE.includes(m.status));
    if (matches.length > 1) {
      throw new AmbiguousVacancyMatchError(
        `"${trimmedCompany}" / "${trimmedTitle}" matches ${matches.length} applied vacancies ` +
          `(ids: ${matches.map((m) => m.id).join(', ')}). Pass id to disambiguate.`,
      );
    }
    if (matches.length === 0) {
      throw new VacancyNotFoundError(`"${trimmedCompany}" / "${trimmedTitle}" not found`);
    }

    return this.updateStatus(userId, matches[0].id, status, note, source);
  }
}

/** The same posting by name — equal (companyKey, titleKey) (`identity.ts`): case,
 * punctuation and legal forms aside. A name that normalizes to
 * nothing matches nothing. Shared by record and updateStatusByVacancy. */
async function findVacancyMatches(
  db: Db,
  company: string,
  title: string,
): Promise<{ id: number; status: VacancyStatus }[]> {
  const { companyKey, titleKey } = matchKeys(company, title);
  if (!companyKey || !titleKey) {
    return [];
  }
  return db.vacancy.findMany({
    where: { companyKey, titleKey },
    select: { id: true, status: true },
  });
}

/** The id of the vacancy an application is recorded on: the one given (not checked here,
 * the write finds out), else by url, else by name — the only match, or the only one not set
 * aside (SET_ASIDE_STATUSES). Never creates one: a miss is VacancyNotFoundError
 * (ADR-0045). */
async function resolveVacancy(
  db: UserTx,
  userId: string,
  input: RecordApplicationInput,
): Promise<number> {
  if (isById(input)) {
    return input.vacancyId;
  }

  const company = input.company.trim();
  const title = input.title.trim();
  if (!company || !title) {
    throw new InvalidApplicationInputError('company and title are required');
  }

  // The url first, as intake matches: a known link is the vacancy whatever its name's
  // spelling. A miss (the email's link is the company's ATS, the vacancy's is LinkedIn)
  // falls through to the name.
  const url = normalizeApplyUrl(input.applyUrl);
  const byUrl =
    url &&
    (await db.vacancy.findUnique({
      where: { userId_applyUrl: { userId, applyUrl: url } },
      select: { id: true },
    }));
  if (byUrl) {
    return byUrl.id;
  }

  const matches = await findVacancyMatches(db, company, title);
  if (matches.length === 0) {
    throw new VacancyNotFoundError(`"${company}" / "${title}" not found`);
  }
  if (matches.length === 1) {
    return matches[0].id;
  }

  const inPlay = matches.filter((m) => !SET_ASIDE_STATUSES.includes(m.status));
  if (inPlay.length === 1) {
    return inPlay[0].id;
  }
  const candidates = inPlay.length > 0 ? inPlay : matches;
  throw new AmbiguousVacancyMatchError(
    `"${company}" / "${title}" matches ${candidates.length} existing vacancies ` +
      `(ids: ${candidates.map((m) => m.id).join(', ')}). Pass vacancyId to disambiguate.`,
  );
}

async function recordWithin(
  db: UserTx,
  userId: string,
  input: RecordApplicationInput,
  source: CommentSource,
): Promise<ApplicationListItem> {
  const at = new Date();
  const id = await resolveVacancy(db, userId, input);

  // APPLIED first, so an application recorded further along still has its applied date. The
  // write itself checks the status: of two records at once, a check before it passes both.
  if (!(await writeStatus(db, id, 'APPLIED', at, TRIAGE_STATUSES))) {
    const vacancy = await db.vacancy.findUnique({ where: { id }, select: { status: true } });
    if (!vacancy) {
      throw new VacancyNotFoundError(`Vacancy ${id} not found`);
    }
    throw new AlreadyAppliedError(`Vacancy ${id} is already ${vacancy.status}`);
  }
  if (input.status && input.status !== 'APPLIED') {
    await writeStatus(db, id, input.status, at);
  }

  const row = await db.vacancy.update({
    where: { id },
    data: {
      salaryInApplication: input.salaryInApplication?.trim() || null,
      usedTailoredResume: input.usedTailoredResume ?? false,
      sentCoverLetter: input.sentCoverLetter ?? false,
      ...commentOn(input.comment, source),
    },
    select: APPLICATION_SELECT,
  });
  return flatten(row);
}
