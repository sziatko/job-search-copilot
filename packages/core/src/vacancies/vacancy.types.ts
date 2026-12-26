import type { CommentSource, Recommendation, Vacancy, VacancyStatus } from '@prisma/client';
import type { TagRef } from '../tags/tag.types';

export interface VacancyComment {
  id: number;
  createdAt: Date;
  body: string;
  source: CommentSource;
}

export interface SaveVacancyResult {
  /** true when this call created the row. */
  created: boolean;
  /** true when the row existed unanalysed (taken in by intake) and this call's analysis
   * was attached to it. Both false = the row already had an analysis and was returned
   * untouched, this one dropped. */
  attached: boolean;
  vacancy: Vacancy;
}

/** An analysis for a vacancy that exists: its first (ADR-0033), or the one a re-analysis
 * replaces it with (ADR-0046). */
export interface SubmitAnalysisInput {
  id: number;
  matchScore: number;
  /** `APPLY` | `APPLY_WITH_CAVEATS` | `SKIP`, exact — checked by `parseRecommendation`. */
  recommendation: string;
  /** Written as the vacancy's `ANALYZER` comment; a blank one writes none, and a
   * re-analysis refuses it. */
  estimationComment: string;
  /** Stored when the vacancy has no text yet; never replaces one, and one under
   * MIN_TEXT_LENGTH is ignored (`usablePostingText`). */
  fullText?: string;
  /** Names to put on the vacancy, in the analysis's transaction: a bad one rejects the
   * analysis too (`attachTags`). */
  tags?: string[];
}

/** Max analyses per submitAnalyses / get_vacancies_batch call: each posting is read and
 * scored by an agent, and ten keeps one step's context small. Enforced by the
 * transports. */
export const ANALYSIS_BATCH_MAX = 10;

/** Upper bounds on the free strings a caller sends, enforced by the transports (zod on
 * MCP, class-validator on REST): far above any real value, low enough that no input
 * bloats a row or feeds a regex something huge. */
export const MAX_LENGTH = {
  /** company, title, salary, a search or filter term, a source */
  name: 300,
  /** a posting link */
  url: 2048,
  /** a comment, a reason, an estimation */
  note: 20_000,
  /** a posting's whole text */
  fullText: 200_000,
  /** a tag's name: a short label in a table row. Enforced by core too (`parseTagName`). */
  tag: 50,
} as const;

/** getById / updateStatus: the whole row and every comment, oldest first, plus the
 * analyzer's (the latest `ANALYZER` one), or null when there is none; `timeline` is
 * every `StatusChange`, oldest first; `tags` by name. */
export type VacancyDetail = Vacancy & {
  comments: VacancyComment[];
  estimationComment: string | null;
  timeline: { status: VacancyStatus; createdAt: Date }[];
  tags: TagRef[];
};

export interface SaveManyVacanciesResult {
  results: SaveVacancyResult[];
}

export interface SaveVacancyInput {
  company: string;
  title: string;
  applyUrl: string;
  fullText: string;
  matchScore: number;
  /** `APPLY` | `APPLY_WITH_CAVEATS` | `SKIP`, exact — checked by `parseRecommendation`. */
  recommendation: string;
  /** Written as the vacancy's `ANALYZER` comment; a blank one writes none. */
  estimationComment: string;
  /** See `SubmitAnalysisInput.tags`. Dropped with the analysis when the row has one. */
  tags?: string[];
}

export interface ListVacanciesFilters {
  /** Any of these (`IN`); `[]` filters nothing, as in `status`. */
  recommendation?: Recommendation[];
  /** Any of these (`IN`). */
  status?: VacancyStatus[];
  /** Any of these tag ids; absent or `[]` filters nothing. */
  tag?: number[];
  /** Both ends included; either one leaves out the vacancies without a score. */
  minScore?: number;
  maxScore?: number;
  /** `createdAt` from this instant, included. */
  addedFrom?: Date;
  /** `createdAt` before this instant, excluded: the start of the day after the last one. */
  addedTo?: Date;
  /** Matches company OR title, ILIKE '%term%', case-insensitive, OR the id when the
   * term is `123` or `#123`. The search modal's term. Independent of `company`/`title`
   * — combined with them via AND, not OR. */
  search?: string;
  /** ILIKE '%term%', case-insensitive. */
  company?: string;
  /** Every vacancy of this name's company, whatever its spelling (`companyGroupKey`,
   * ADR-0032) — the company modal and the vacancy page's other vacancies. */
  sameCompanyAs?: string;
  /** Any of these, each exact after the same normalization `save` applies — see
   * `applyUrlKey`. Unlike `status`, `[]` matches nothing, not everything. */
  applyUrl?: string[];
  /** ILIKE '%term%', case-insensitive — mirrors `company`; both have a trigram GIN index. */
  title?: string;
  /** true: only rows with posting text; false: only rows without. */
  hasText?: boolean;
  limit?: number;
  /** The paging (ADR-0030): the `id` of the last row the caller has — the previous
   * page's `nextCursor`. */
  cursor?: number;
  /** Default `newest`. */
  sort?: VacancySort;
}

/** `newest` is `createdAt`, newest first — what `list_vacancies` promises.
 * `recommended`: APPLY, APPLY_WITH_CAVEATS, SKIP (the enum's declaration order), the highest
 * score first within each — the web's triage order; `leastRecommended` reverses the
 * recommendation only. The unanalysed go last in both, and under either score sort.
 * `statusAsc` is the lifecycle: `VacancyStatus` in its declaration order. */
export const VACANCY_SORTS = [
  'newest',
  'oldest',
  'recommended',
  'leastRecommended',
  'highestScore',
  'lowestScore',
  'statusAsc',
  'statusDesc',
] as const;
export type VacancySort = (typeof VACANCY_SORTS)[number];

export interface ListVacanciesResult {
  items: VacancyListItem[];
  /** Rows matching the filter, not the page size. */
  total: number;
  /** The last item's `id` when more rows follow, else null. */
  nextCursor: number | null;
}

/** Lightweight shape for list/search results — omits fullText to keep responses small. */
export type VacancyListItem = {
  id: number;
  createdAt: Date;
  updatedAt: Date;
  company: string;
  title: string;
  applyUrl: string;
  /** Both null when the vacancy has no analysis yet. */
  matchScore: number | null;
  recommendation: Recommendation | null;
  /** The latest `ANALYZER` comment's body; null when there is none. */
  estimationComment: string | null;
  status: VacancyStatus;
  statusChangedAt: Date;
  /** By name. */
  tags: TagRef[];
  /**
   * How many vacancies are this row's company (an equal `companyGroupKey`, ADR-0032),
   * counting this row itself — the rows `sameCompanyAs` lists. Derived on every list
   * call, not a column, so it is absent from the single-record endpoints (`getById`,
   * PATCH) — see ADR-0025.
   */
  companyMatchCount: number;
  /**
   * Whether the vacancy has an analysis: `recommendation !== null` (ADR-0033). Derived
   * the same way, and absent from the single-record endpoints for the same reason.
   */
  hasAnalysis: boolean;
  /** Whether the vacancy has posting text (`fullText !== null`) — derived the same way;
   * the single-record endpoints carry `fullText` itself. */
  hasText: boolean;
};
