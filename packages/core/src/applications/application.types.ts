import type { Recommendation, VacancyStatus } from '@prisma/client';
import type { PipelineStatus } from '../domain/status';
import type { TagRef } from '../tags/tag.types';
import type { VacancyComment, VacancySort } from '../vacancies/vacancy.types';

/**
 * WEB path: the analyzed vacancy row already exists and the caller knows its id
 * (the /vacancies page applying to a row). Link directly, no lookup.
 */
export interface RecordApplicationByIdInput {
  vacancyId: number;
  salaryInApplication?: string | null;
  usedTailoredResume?: boolean;
  sentCoverLetter?: boolean;
  /** Added as a comment in the caller's source (USER, or AGENT from an API key); a
   * blank one adds none. */
  comment?: string | null;
  /** Where the application already is. APPLIED is journaled first either way. */
  status?: PipelineStatus;
}

/**
 * MCP path: the vacancy is found by `applyUrl`, else by (company, title). The only match,
 * or the only one of several not set aside (FILTERED_OUT, DECLINED, UNAVAILABLE), links to
 * it; no match, or no single one, is an error — record never creates a vacancy (ADR-0045).
 */
export interface RecordApplicationByVacancyInput {
  company: string;
  title: string;
  /** Looked up first, normalized as saved; a miss falls through to the name. */
  applyUrl?: string | null;
  salaryInApplication?: string | null;
  usedTailoredResume?: boolean;
  sentCoverLetter?: boolean;
  /** Added as a comment in the caller's source (USER, or AGENT from an API key); a
   * blank one adds none. */
  comment?: string | null;
  status?: PipelineStatus;
}

export type RecordApplicationInput = RecordApplicationByIdInput | RecordApplicationByVacancyInput;

export function isById(input: RecordApplicationInput): input is RecordApplicationByIdInput {
  return 'vacancyId' in input && typeof input.vacancyId === 'number';
}

/** ApplicationService.update: the fields the apply modal wrote. Absent = untouched;
 * null or blank = cleared. `comment` is not a field: a non-blank one adds a comment
 * in the caller's source, a blank one adds nothing. */
export interface UpdateApplicationInput {
  salaryInApplication?: string | null;
  usedTailoredResume?: boolean;
  sentCoverLetter?: boolean;
  comment?: string | null;
}

export interface ListApplicationsFilters {
  /** Any of these (`IN`); absent or `[]` = the whole pipeline. */
  status?: PipelineStatus[];
  /** Any of these (`IN`); `[]` filters nothing. */
  recommendation?: Recommendation[];
  /** Any of these tag ids; absent or `[]` filters nothing. */
  tag?: number[];
  /** Both ends included; either one leaves out the applications without a score. */
  minScore?: number;
  maxScore?: number;
  /** `statusChangedAt` from this instant, included. */
  movedFrom?: Date;
  /** `statusChangedAt` before this instant, excluded: the start of the day after the last one. */
  movedTo?: Date;
  /** Matches Vacancy.company OR .title, ILIKE '%term%', case-insensitive, OR the id
   * when the term is `123` or `#123`. The search modal's term. */
  search?: string;
  /** Matches Vacancy.company, ILIKE '%term%', case-insensitive. Independent of
   * `search` — combined with `title` (and `search`, if also given) via AND, not OR. */
  company?: string;
  /** Matches Vacancy.title, ILIKE '%term%', case-insensitive. See `company`. */
  title?: string;
  /** Every application at this name's company, whatever its spelling (`companyGroupKey`,
   * ADR-0032). ANDs with the rest. */
  sameCompanyAs?: string;
  /** Exact, after the same normalization `save` applies — see `applyUrlKey`. */
  applyUrl?: string;
  /** The derived split (ADR-0031): `active` or `timedOut`; absent = both, and the
   * closed statuses too. ANDs with `status`. */
  state?: ApplicationState;
  /** Default 50, max 500. */
  limit?: number;
  /** The paging (ADR-0030): the `id` of the last row the caller has — the previous
   * page's `nextCursor`. */
  cursor?: number;
  /** Default `newest`. */
  sort?: ApplicationSort;
}

/** `VACANCY_SORTS`' names without the recommendation pair: /applications has no such column.
 * `newest` / `oldest` go by the last status move (`statusChangedAt`), not the applied date.
 * Rows without a score go last under either score sort. */
export const APPLICATION_SORTS = [
  'newest',
  'oldest',
  'highestScore',
  'lowestScore',
  'statusAsc',
  'statusDesc',
] as const satisfies readonly VacancySort[];
export type ApplicationSort = (typeof APPLICATION_SORTS)[number];

/** `/applications`' Active / Timeout filter — the timeout rule in `status.ts`. */
export const APPLICATION_STATES = ['active', 'timedOut'] as const;
export type ApplicationState = (typeof APPLICATION_STATES)[number];

/** A list row: the item plus the derived duplicates count — the same company by an
 * equal `companyGroupKey`, as on /vacancies (ADR-0032). Only `list` derives it; the
 * single-row reads and writes do not. */
export interface ApplicationListRow extends ApplicationListItem {
  companyMatchCount: number;
}

export interface ListApplicationsResult {
  items: ApplicationListRow[];
  /** Rows matching the filter, not the page size. */
  total: number;
  /** The last item's `id` when more rows follow, else null. */
  nextCursor: number | null;
}

/**
 * A vacancy seen from /applications: the fields that page renders. `id` is the
 * vacancy's.
 */
export interface ApplicationListItem {
  id: number;
  /** A pipeline status on every list row. A status write returns the row
   * whatever it moved to, triage included. */
  status: VacancyStatus;
  statusChangedAt: Date;
  /** The timeout rule (ADR-0031), as of the read: open and not moved for
   * TIMEOUT_DAYS. */
  timedOut: boolean;
  /** The latest APPLIED journal row's date; null when the vacancy reached the pipeline
   * without one (a status set straight past APPLIED). */
  appliedAt: Date | null;
  /** Every comment on the vacancy, oldest first, the analyzer's included. */
  comments: VacancyComment[];
  salaryInApplication: string | null;
  usedTailoredResume: boolean;
  sentCoverLetter: boolean;
  company: string;
  title: string;
  applyUrl: string;
  /** Both null when the vacancy has no analysis (applied to before one, or a placeholder
   * record_application created before ADR-0045). */
  matchScore: number | null;
  recommendation: Recommendation | null;
  /** By name. */
  tags: TagRef[];
}
