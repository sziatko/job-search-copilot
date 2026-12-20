import { Prisma, type VacancyStatus } from '@prisma/client';
import { forUser, type Unscoped } from '../db/for-user';
import { getPrisma } from '../db/prisma-client';
import {
  OPEN_PIPELINE_STATUSES,
  PIPELINE_STATUSES,
  type PipelineStatus,
  RECENT_STATUSES,
  type RecentStatus,
  timedOutWhere,
} from '../domain/status';

/** How far back `recent` reaches — the dashboard's activity feed. Hours, not calendar
 * days: the server does not know the user's time zone. */
const RECENT_HOURS = 48;
const HOUR = 3_600_000;

/** Past a reply: the company has answered. */
const RESPONDED: VacancyStatus[] = ['ACTION_NEEDED', 'INTERVIEW', 'AWAITING', 'OFFER'];
const INTERVIEWED: VacancyStatus[] = ['INTERVIEW', 'OFFER'];

/** `GET /stats` (ADR-0031). The funnel stages count the journal ("ever reached"),
 * `pipeline` the current status. */
export interface Stats {
  /** Every vacancy, analysed or not (ADR-0033). */
  logged: number;
  /** Current `status = NEW` — the analysis queue, with or without posting text. */
  awaitingAnalysis: number;
  awaitingTriage: number;
  recommended: number;
  /** The analyzer's no, each vacancy once: currently `FILTERED_OUT` (by a `SKIP` or the
   * user) **or** analysed `SKIP`, whatever its status now. */
  notRecommended: number;
  applied: number;
  /** Current `status = DECLINED` — the user said no. */
  declined: number;
  /** Current `status = UNAVAILABLE` — the posting closed before the user applied. */
  unavailable: number;
  responded: number;
  interview: number;
  /** Current `status = ACTION_NEEDED` — the user's move. */
  actionNeeded: number;
  pipeline: {
    byStatus: Record<PipelineStatus, number>;
    active: number;
    timedOut: number;
    total: number;
  };
  /** Every status change to a `RECENT_STATUSES` status in the last 48 hours, newest first. */
  recent: {
    id: number;
    vacancyId: number;
    status: RecentStatus;
    createdAt: Date;
    company: string;
    title: string;
  }[];
}

export class StatsService {
  /** @param db defaults (on construction, not import) to the lazy process-wide client —
   *   same rationale as VacancyService. Nest passes its managed client. */
  constructor(private readonly db: Unscoped = getPrisma()) {}

  /** One user's numbers (`forUser`, ADR-0038), all from one snapshot. @param now the
   * timeout clock's "today", and the end of the `recent` window; a parameter so a test
   * can pin it. */
  async get(userId: string, now = new Date()): Promise<Stats> {
    const [
      logged,
      awaitingAnalysis,
      awaitingTriage,
      recommended,
      notRecommended,
      applied,
      declined,
      unavailable,
      responded,
      interview,
      groups,
      timedOut,
      recent,
    ] = await forUser(this.db, userId).$transaction(
      async (db) => {
        const everReached = (statuses: VacancyStatus[]) =>
          db.vacancy.count({ where: { statusChanges: { some: { status: { in: statuses } } } } });

        return [
          await db.vacancy.count(),
          await db.vacancy.count({ where: { status: 'NEW' } }),
          await db.vacancy.count({ where: { status: 'NOT_REVIEWED' } }),
          await db.vacancy.count({
            where: { recommendation: { in: ['APPLY', 'APPLY_WITH_CAVEATS'] } },
          }),
          await db.vacancy.count({
            where: { OR: [{ status: 'FILTERED_OUT' }, { recommendation: 'SKIP' }] },
          }),
          await everReached(['APPLIED']),
          await db.vacancy.count({ where: { status: 'DECLINED' } }),
          await db.vacancy.count({ where: { status: 'UNAVAILABLE' } }),
          await everReached(RESPONDED),
          await everReached(INTERVIEWED),
          await db.vacancy.groupBy({
            by: ['status'],
            where: { status: { in: [...PIPELINE_STATUSES] } },
            _count: { _all: true },
          }),
          await db.vacancy.count({ where: timedOutWhere(now) }),
          await db.statusChange.findMany({
            where: {
              status: { in: [...RECENT_STATUSES] },
              createdAt: { gte: new Date(now.getTime() - RECENT_HOURS * HOUR) },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: {
              id: true,
              vacancyId: true,
              status: true,
              createdAt: true,
              vacancy: { select: { company: true, title: true } },
            },
          }),
        ] as const;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    const byStatus = Object.fromEntries(PIPELINE_STATUSES.map((s) => [s, 0])) as Record<
      PipelineStatus,
      number
    >;
    for (const group of groups) byStatus[group.status as PipelineStatus] = group._count._all;
    const open = OPEN_PIPELINE_STATUSES.reduce((sum, status) => sum + byStatus[status], 0);

    return {
      logged,
      awaitingAnalysis,
      awaitingTriage,
      recommended,
      notRecommended,
      applied,
      declined,
      unavailable,
      responded,
      interview,
      actionNeeded: byStatus.ACTION_NEEDED,
      pipeline: {
        byStatus,
        active: open - timedOut,
        timedOut,
        total: Object.values(byStatus).reduce((sum, n) => sum + n, 0),
      },
      recent: recent.map(({ vacancy, ...row }) => ({
        ...row,
        status: row.status as RecentStatus,
        ...vacancy,
      })),
    };
  }
}
