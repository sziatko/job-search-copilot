// Runtime contract for /api/v1/applications. Same rules as ../vacancies/types.ts:
// zod is the single source of truth, TS types are inferred, api.ts parses every
// response through these, and @job-search-copilot/core is NOT imported (Prisma/pg
// must not enter the browser bundle — ADR-0012). Enum values are never written as
// bare literals elsewhere — map over `*.options`.
import { z } from 'zod';
import { cursorPageSchema } from '@/lib/api';
import { tagRefSchema } from '@/lib/tags/types';
import {
  STATUS_CONTEXT,
  type VacancyComment,
  type VacancyStatus,
  vacancyCommentSchema,
  vacancySortSchema,
} from '@/lib/vacancies/types';

/** The pipeline: the statuses /applications shows — its context. */
export const applicationStatusSchema = STATUS_CONTEXT.applications;
export type ApplicationStatus = z.infer<typeof applicationStatusSchema>;

export function isPipelineStatus(status: VacancyStatus): status is ApplicationStatus {
  return applicationStatusSchema.safeParse(status).success;
}

/** The Status filter's derived options, UI only and never sent as a `status`: they come from
 * dates, the server owns the rule, and api.ts sends them as `state` (ADR-0031). */
export const applicationStateSchema = z.enum(['ACTIVE', 'TIMEOUT']);
export type ApplicationState = z.infer<typeof applicationStateSchema>;
/** Named access to the values, e.g. `APPLICATION_STATE.ACTIVE`. */
export const APPLICATION_STATE = applicationStateSchema.enum;

/** A value of /applications' `?status=`. */
export const applicationStatusFilterSchema = z.enum([
  ...applicationStateSchema.options,
  ...applicationStatusSchema.options,
]);
export type ApplicationStatusFilter = z.infer<typeof applicationStatusFilterSchema>;

/** `GET /applications`' `sort`, and the page's `?sort=`: /vacancies' orders but the
 * recommendation's. `newest` and `oldest` go by the last status move here. */
export const applicationSortSchema = vacancySortSchema.exclude(['recommended', 'leastRecommended']);
export type ApplicationSort = z.infer<typeof applicationSortSchema>;
/** Named access to the values, e.g. `APPLICATION_SORT.newest`. */
export const APPLICATION_SORT = applicationSortSchema.enum;

// One comment schema for both views of a vacancy — it lives with the vacancy's (this
// file imports that one, never the reverse).
const applicationCommentSchema = vacancyCommentSchema;

export type { CommentSource } from '@/lib/vacancies/types';
export type ApplicationComment = VacancyComment;

/** A vacancy in the pipeline; `id` is the vacancy's. */
export const applicationListItemSchema = z.object({
  id: z.number(),
  status: applicationStatusSchema,
  /** The last status move — the list's order and the timeout clock. */
  statusChangedAt: z.string(),
  /** The server's timeout rule (ADR-0031) — open and not moved for 30 days. */
  timedOut: z.boolean(),
  /** The latest APPLIED move; null for a row set straight past it. */
  appliedAt: z.string().nullable(),
  /** Every comment on the vacancy, oldest first, the analyzer's included. */
  comments: z.array(applicationCommentSchema),
  salaryInApplication: z.string().nullable(),
  usedTailoredResume: z.boolean(),
  sentCoverLetter: z.boolean(),
  company: z.string(),
  title: z.string(),
  applyUrl: z.string(),
  /** Null when the vacancy has no analysis (applied to before one). */
  matchScore: z.number().nullable(),
  tags: z.array(tagRefSchema),
  /** How many vacancies (core's SAME_COMPANY_STATUSES) share this row's company —
   * derived by the list endpoint (ADR-0025), the only response this schema parses. */
  companyMatchCount: z.number(),
});
export type ApplicationListItem = z.infer<typeof applicationListItemSchema>;

export const applicationPageSchema = cursorPageSchema(applicationListItemSchema);

/** PATCH /vacancies/:id. Absent = untouched; null or blank clears. A non-blank
 * `comment` is added as a new USER comment. */
export interface UpdateApplicationInput {
  salaryInApplication?: string | null;
  usedTailoredResume?: boolean;
  sentCoverLetter?: boolean;
  comment?: string;
}

/** What the apply dialog collects, as typed: a blank field is an empty string. */
export interface ApplyDetails {
  salary: string;
  usedTailoredResume: boolean;
  sentCoverLetter: boolean;
  comment: string;
}
