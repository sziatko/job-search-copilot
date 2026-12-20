// Runtime contract for GET /api/v1/stats — hand-written, not a `core` import
// (ADR-0012; see vacancies/types.ts). Each field is defined in ADR-0031.
import { z } from 'zod';
import { applicationStatusSchema } from '@/lib/applications/types';
import { vacancyStatusSchema } from '@/lib/vacancies/types';

/** The statuses the activity feed shows, in core's `RECENT_STATUSES` order: the pipeline,
 * then the user's triage moves. A test in `contract.e2e.spec.ts` holds the two equal. */
export const recentStatusSchema = vacancyStatusSchema.extract([
  'APPLIED',
  'ACTION_NEEDED',
  'INTERVIEW',
  'AWAITING',
  'OFFER',
  'REJECTED',
  'SAVED_FOR_LATER',
  'DECLINED',
  'UNAVAILABLE',
]);
export type RecentStatus = z.infer<typeof recentStatusSchema>;

export const statsSchema = z.object({
  logged: z.number(),
  /** Currently NEW — the analysis queue, with or without posting text. */
  awaitingAnalysis: z.number(),
  awaitingTriage: z.number(),
  recommended: z.number(),
  /** The analyzer's no, each vacancy once: currently FILTERED_OUT, or analysed SKIP. */
  notRecommended: z.number(),
  /** The funnel: vacancies that ever reached the stage (the journal). */
  applied: z.number(),
  /** Currently DECLINED — the user said no. */
  declined: z.number(),
  /** Currently UNAVAILABLE — the posting closed before the user applied. */
  unavailable: z.number(),
  responded: z.number(),
  interview: z.number(),
  /** Currently ACTION_NEEDED — the user's move. */
  actionNeeded: z.number(),
  pipeline: z.object({
    byStatus: z.record(applicationStatusSchema, z.number()),
    active: z.number(),
    timedOut: z.number(),
    total: z.number(),
  }),
  /** Every move to a feed status in the last 48 hours, newest first. */
  recent: z.array(
    z.object({
      id: z.number(),
      vacancyId: z.number(),
      status: recentStatusSchema,
      createdAt: z.string(),
      company: z.string(),
      title: z.string(),
    }),
  ),
});
export type Stats = z.infer<typeof statsSchema>;
export type RecentMove = Stats['recent'][number];
