// Presentation metadata keyed by the enum types from ./types. `satisfies Record<…>`
// makes a missing/typo'd key a compile error, so adding a Recommendation / status
// value forces every map here to be updated too.
import { toast } from 'sonner';
import type { Tone } from '@/components/ui/tone';
import { APPLICATION_STATUS_LABELS } from '@/lib/applications/constants';
import type { Recommendation, VacancyStatus } from './types';

export const STATUS_LABELS = {
  NEW: 'New',
  NOT_REVIEWED: 'Not reviewed',
  SAVED_FOR_LATER: 'Saved for later',
  DECLINED: 'Declined',
  UNAVAILABLE: 'Unavailable',
  FILTERED_OUT: 'Filtered out',
  ...APPLICATION_STATUS_LABELS,
} satisfies Record<VacancyStatus, string>;

/** The noun after a count of vacancies. */
export const vacancyWord = (count: number) => (count === 1 ? 'vacancy' : 'vacancies');

/** The toast after a row write, naming the row — a write answers 204, so the title and
 * company come from the caller. Called from a mutation's success, never next to
 * `mutate()`: that would announce success before the server answered. */
export function toastDone(message: string, { title, company }: { title: string; company: string }) {
  toast.success(message, { description: `${title} — ${company}` });
}

/** The toast after a status move — one wording for /vacancies, /applications and the
 * vacancy page. */
export function toastMoved(status: VacancyStatus, row: { title: string; company: string }) {
  toastDone(`Moved to ${STATUS_LABELS[status]}`, row);
}

/** The Status column's tags — a pipeline row shows its real stage. `tone` is `Tag`'s;
 * `text` reuses the labels so a tag can never disagree with the filter entry that
 * selects the same state. */
export const STATUS_TAGS = {
  NEW: { text: STATUS_LABELS.NEW, tone: 'fresh' },
  NOT_REVIEWED: { text: STATUS_LABELS.NOT_REVIEWED, tone: 'waiting' },
  SAVED_FOR_LATER: { text: STATUS_LABELS.SAVED_FOR_LATER, tone: 'saved' },
  DECLINED: { text: STATUS_LABELS.DECLINED, tone: 'declined' },
  UNAVAILABLE: { text: STATUS_LABELS.UNAVAILABLE, tone: 'neutral' },
  FILTERED_OUT: { text: STATUS_LABELS.FILTERED_OUT, tone: 'filtered' },
  APPLIED: { text: STATUS_LABELS.APPLIED, tone: 'good' },
  ACTION_NEEDED: { text: STATUS_LABELS.ACTION_NEEDED, tone: 'warn' },
  INTERVIEW: { text: STATUS_LABELS.INTERVIEW, tone: 'interview' },
  AWAITING: { text: STATUS_LABELS.AWAITING, tone: 'awaiting' },
  OFFER: { text: STATUS_LABELS.OFFER, tone: 'offer' },
  REJECTED: { text: STATUS_LABELS.REJECTED, tone: 'bad' },
} satisfies Record<VacancyStatus, { text: string; tone: Tone }>;

/** Analyser verdict, as the short tags the table's "Rec." column shows. */
export const RECOMMENDATION_TAGS = {
  APPLY: { text: 'Apply', tone: 'good' },
  APPLY_WITH_CAVEATS: { text: 'Consider', tone: 'warn' },
  SKIP: { text: 'Pass', tone: 'bad' },
} satisfies Record<Recommendation, { text: string; tone: Tone }>;
