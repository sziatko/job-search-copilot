import type { CommentSource, Prisma, Recommendation, VacancyStatus } from '@prisma/client';
import type { UserTx } from '../db/for-user';
import { AnalysedNotNewError, SameStatusError } from './errors';

/** The statuses before the pipeline: the analysis queue (NEW), the user's triage, and
 * FILTERED_OUT. A repeat of one carries no event, so writeStatus refuses it (ADR-0029). */
export const TRIAGE_STATUSES = [
  'NEW',
  'NOT_REVIEWED',
  'SAVED_FOR_LATER',
  'DECLINED',
  'UNAVAILABLE',
  'FILTERED_OUT',
] as const satisfies readonly VacancyStatus[];

/** Turned down or gone. Of several matches by name, `record` passes these over, unless all
 * are set aside (ADR-0045). NEW is not one: nobody has turned it down yet. */
export const SET_ASIDE_STATUSES: readonly VacancyStatus[] = [
  'FILTERED_OUT',
  'DECLINED',
  'UNAVAILABLE',
];

/** Where a first analysis moves a vacancy out of NEW (ADR-0033), and only from NEW. */
export function statusAfterAnalysis(recommendation: Recommendation): VacancyStatus {
  return recommendation === 'SKIP' ? 'FILTERED_OUT' : 'NOT_REVIEWED';
}

/**
 * Where a re-analysis moves a vacancy (ADR-0046); null = it stays. Only between the two
 * statuses a first analysis gives, and only from the one `before` gives: a NOT_REVIEWED
 * scored SKIP was brought back by the user, a FILTERED_OUT scored anything else was put
 * there by someone despite the score.
 *
 * Limit: a user's move that ends where `before` leads looks like the analyzer's (DECLINED,
 * then back to NOT_REVIEWED). Past that: read the journal.
 */
export function statusAfterReanalysis(
  status: VacancyStatus,
  before: Recommendation,
  after: Recommendation,
): VacancyStatus | null {
  const next = statusAfterAnalysis(after);
  return status === statusAfterAnalysis(before) && status !== next ? next : null;
}

/** The statuses /applications shows: the vacancy has been applied to. Everything before
 * is triage. Each says whose move it is: APPLIED and AWAITING wait on the company,
 * ACTION_NEEDED on the user (a question, a call to book, a test task). */
export const PIPELINE_STATUSES = [
  'APPLIED',
  'ACTION_NEEDED',
  'INTERVIEW',
  'AWAITING',
  'OFFER',
  'REJECTED',
] as const satisfies readonly VacancyStatus[];

export type PipelineStatus = (typeof PIPELINE_STATUSES)[number];

/** Whether the vacancy has been applied to. */
export function isPipelineStatus(status: VacancyStatus): status is PipelineStatus {
  return (PIPELINE_STATUSES as readonly VacancyStatus[]).includes(status);
}

/** The statuses the dashboard's activity feed shows, in this order: the pipeline, then the
 * user's triage moves. NEW, NOT_REVIEWED and FILTERED_OUT stay out: intake and analysis write
 * them in large batches. */
export const RECENT_STATUSES = [
  ...PIPELINE_STATUSES,
  'SAVED_FOR_LATER',
  'DECLINED',
  'UNAVAILABLE',
] as const satisfies readonly VacancyStatus[];

export type RecentStatus = (typeof RECENT_STATUSES)[number];

/**
 * The timeout rule (ADR-0022, ADR-0031) — derived, and in this one place. REJECTED and
 * OFFER are closed; any other pipeline row whose last move is more than TIMEOUT_DAYS
 * before `now` is timed out, and the rest is active. So the pipeline partitions:
 * total = active + timedOut + REJECTED + OFFER.
 *
 * The web names the figure in its labels from its own mirror, `TIMEOUT_DAYS` in
 * `apps/web/src/lib/applications/constants.ts` — change both together.
 */
export const TIMEOUT_DAYS = 30;

/** In the pipeline and not closed — what can time out. */
export const OPEN_PIPELINE_STATUSES = PIPELINE_STATUSES.filter(
  (status) => status !== 'REJECTED' && status !== 'OFFER',
);

function timeoutCutoff(now: Date): Date {
  return new Date(now.getTime() - TIMEOUT_DAYS * 86_400_000);
}

/** The rule as a `where`: open, and not moved since `now − TIMEOUT_DAYS`. */
export function timedOutWhere(now: Date): Prisma.VacancyWhereInput {
  return { status: { in: OPEN_PIPELINE_STATUSES }, statusChangedAt: { lt: timeoutCutoff(now) } };
}

/** Its complement among the open rows: open, and moved since `now − TIMEOUT_DAYS`. */
export function activeWhere(now: Date): Prisma.VacancyWhereInput {
  return { status: { in: OPEN_PIPELINE_STATUSES }, statusChangedAt: { gte: timeoutCutoff(now) } };
}

/** The same rule for one row already read — an `/applications` item's `timedOut`. */
export function isTimedOut(status: VacancyStatus, statusChangedAt: Date, now: Date): boolean {
  return (
    (OPEN_PIPELINE_STATUSES as readonly VacancyStatus[]).includes(status) &&
    statusChangedAt < timeoutCutoff(now)
  );
}

/** A nested write that adds `body` to the vacancy as a `source` comment; nothing when
 * it is blank. Rides along with a status move, in the same transaction. */
export function commentOn(
  body: string | null | undefined,
  source: CommentSource,
): Prisma.VacancyUpdateInput {
  const note = body?.trim();
  return note ? { comments: { create: { body: note, source } } } : {};
}

/** A new vacancy's journal: NEW (the column's default), dated `at` along with
 * `statusChangedAt` — every path, so every journal starts with the date the vacancy came
 * in (ADR-0033). Explicit, not `now()`: a caller that journals more moves in the same
 * transaction dates them `at` too, and none may sort before this row. */
export function firstStatus(at: Date) {
  return {
    statusChangedAt: at,
    statusChanges: { create: { status: 'NEW', createdAt: at } },
  } as const;
}

/**
 * The only writer of `Vacancy.status`. Moves the vacancy to `status` and journals it
 * (a `StatusChange` dated `at`). A pipeline status is always an event — the one the
 * vacancy already has is journaled too and moves `statusChangedAt` (the next interview
 * round is INTERVIEW again), so a caller writes once per real event. A triage status the
 * vacancy already has carries no event: it throws SameStatusError and writes nothing.
 * NEW on an analysed vacancy throws AnalysedNotNewError — the CHECK would refuse it as
 * a 500. An unknown id — or another user's — writes nothing. With `from`, only a vacancy
 * in one of those statuses moves; any other is a miss, never an error. Returns whether
 * it moved. Two writes, so `db` must be a transaction — the caller's, which its other
 * writes share.
 */
export async function writeStatus(
  db: UserTx,
  vacancyId: number,
  status: VacancyStatus,
  at = new Date(),
  from?: readonly VacancyStatus[],
): Promise<boolean> {
  const triage = (TRIAGE_STATUSES as readonly VacancyStatus[]).includes(status);
  const { count } = await db.vacancy.updateMany({
    where: {
      id: vacancyId,
      // Prisma drops an undefined key: no `from` and no triage, no status filter.
      status: { in: from && [...from], not: triage ? status : undefined },
      ...(status === 'NEW' && { recommendation: null }),
    },
    data: { status, statusChangedAt: at },
  });
  if (count > 0) {
    await db.statusChange.create({ data: { vacancyId, status, createdAt: at } });
    return true;
  }
  if (!triage || from) return false;
  const row = await db.vacancy.findUnique({ where: { id: vacancyId }, select: { status: true } });
  if (!row) return false;
  if (row.status === status) throw new SameStatusError(`Vacancy ${vacancyId} is already ${status}`);
  // The one other triage miss: NEW on a row that has an analysis.
  throw new AnalysedNotNewError(
    `Vacancy ${vacancyId} has an analysis, so it cannot go back to NEW`,
  );
}
