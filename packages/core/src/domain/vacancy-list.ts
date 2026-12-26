/** What `GET /vacancies` and `GET /applications` share: both are lists of vacancies. */

import type { Prisma, Recommendation } from '@prisma/client';
import type { UserDb } from '../db/for-user';
import { textFilters } from '../db/like';
import { cursorArgs, keepCursorRow, toCursorPage } from '../db/paging';
import { SAME_COMPANY_STATUSES, sameCompanyNames } from './company';

/** The page size of both lists: without a `limit`, and the most the transports take. */
export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 100;

/** The filters both lists take; each list's own type extends it. */
export interface SharedListFilters {
  /** Any of these (`IN`); `[]` filters nothing, as in `status`. */
  recommendation?: Recommendation[];
  /** Any of these tag ids; absent or `[]` filters nothing. */
  tag?: number[];
  /** Both ends included; either one leaves out the rows without a score. */
  minScore?: number;
  maxScore?: number;
  /** Matches company OR title, ILIKE '%term%', case-insensitive, OR the id when the
   * term is `123` or `#123`. The search modal's term. Independent of `company`/`title`
   * — combined with them via AND, not OR. */
  search?: string;
  /** ILIKE '%term%', case-insensitive. */
  company?: string;
  /** ILIKE '%term%', case-insensitive — mirrors `company`; both have a trigram GIN index. */
  title?: string;
  /** Every row of this name's company, whatever its spelling (`companyGroupKey`,
   * ADR-0032), without the FILTERED_OUT ones — the company modal and the vacancy page's
   * other vacancies. ANDs with the rest. */
  sameCompanyAs?: string;
  /** `LIST_LIMIT_DEFAULT` when absent; the transports refuse more than `LIST_LIMIT_MAX`. */
  limit?: number;
  /** The paging (ADR-0030): the `id` of the last row the caller has — the previous
   * page's `nextCursor`. */
  cursor?: number;
}

/** One clause per filter that is given, to AND with the list's own. */
export async function sharedClauses(
  db: UserDb,
  filters: SharedListFilters,
): Promise<Prisma.VacancyWhereInput[]> {
  const clauses = textFilters(filters);
  if (filters.recommendation?.length) {
    clauses.push({ recommendation: { in: filters.recommendation } });
  }
  if (filters.tag?.length) {
    clauses.push({ tags: { some: { tagId: { in: filters.tag } } } });
  }
  if (filters.minScore !== undefined || filters.maxScore !== undefined) {
    clauses.push({ matchScore: { gte: filters.minScore, lte: filters.maxScore } });
  }
  if (filters.sameCompanyAs) {
    clauses.push(
      { company: { in: await sameCompanyNames(db, filters.sameCompanyAs) } },
      SAME_COMPANY_STATUSES,
    );
  }
  return clauses;
}

/** One page of the rows matching every clause. `read` is the list's own findMany: its
 * order and select. */
export async function readPage<Row extends { id: number }>(
  db: UserDb,
  clauses: Prisma.VacancyWhereInput[],
  { cursor, limit = LIST_LIMIT_DEFAULT }: Pick<SharedListFilters, 'cursor' | 'limit'>,
  read: (page: {
    where: Prisma.VacancyWhereInput;
    take: number;
    cursor?: { id: number };
  }) => Promise<Row[]>,
): Promise<{ items: Row[]; total: number; nextCursor: number | null }> {
  // Never `{ AND: [] }`: keepCursorRow treats an empty `where` as its own case.
  const where: Prisma.VacancyWhereInput = clauses.length > 0 ? { AND: clauses } : {};
  const [rows, total] = await Promise.all([
    read({ ...cursorArgs(cursor, limit), where: keepCursorRow(where, cursor) }),
    db.vacancy.count({ where }),
  ]);
  return { ...toCursorPage(rows, cursor, limit), total };
}
