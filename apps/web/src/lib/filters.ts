// The table pages' filters: their URL, their defaults, the instants the API takes and the chips'
// text. `Filters` is what a page and its modal work with; the URL is read into it and written from
// it here only.
import { z } from 'zod';
import { APPLICATION_STATE_LABELS } from './applications/constants';
import type { ApplicationState } from './applications/types';
import { date } from './dates';
import { type CountedTag, sortByUse } from './tags/sortByUse';
import { RECOMMENDATION_TAGS, STATUS_LABELS } from './vacancies/constants';
import {
  type Recommendation,
  recommendationSchema,
  STATUS_FILTER_ALL,
  type VacancySort,
  type VacancyStatus,
} from './vacancies/types';

export const addedPresetSchema = z.enum(['today', '7d', '30d']);
export type AddedPreset = z.infer<typeof addedPresetSchema>;

/** How many local days each preset covers, today included. */
const PRESET_DAYS: Record<AddedPreset, number> = { today: 1, '7d': 7, '30d': 30 };

export const ADDED_PRESET_LABELS: Record<AddedPreset, string> = {
  today: 'Today',
  '7d': '7 days',
  '30d': '30 days',
};

export const SCORE_BOUNDS = { min: 0, max: 100 };
/** A year of five digits, which a date field can hold, is no instant the API takes. */
export const DAY_BOUNDS = { min: '2000-01-01', max: '2099-12-31' };
/** The most tags the filter takes: the API refuses more ids in `?tag=`. */
export const TAG_FILTER_MAX = 20;

/** One value on its own, as old links have it, or several as an array. */
export const oneOrMore = <T extends string | number>(value: z.ZodType<T>) =>
  z.union([value, z.array(value)]);

const scoreSchema = z.number().int().min(SCORE_BOUNDS.min).max(SCORE_BOUNDS.max);
const daySchema = z.iso.date().refine((day) => day >= DAY_BOUNDS.min && day <= DAY_BOUNDS.max);

/** The filters every table page has in its URL; a page adds its own `status`. Junk reads as
 * absent: router.tsx says why. */
export const filterSearchSchema = z.object({
  recommendation: oneOrMore(recommendationSchema).optional().catch(undefined),
  minScore: scoreSchema.optional().catch(undefined),
  maxScore: scoreSchema.optional().catch(undefined),
  added: addedPresetSchema.optional().catch(undefined),
  from: daySchema.optional().catch(undefined),
  to: daySchema.optional().catch(undefined),
  // A row's id is an Int4: the API refuses a bigger one.
  tag: oneOrMore(z.int32().positive())
    .refine((tag) => [tag].flat().length <= TAG_FILTER_MAX)
    .optional()
    .catch(undefined),
});

/** What a Status filter takes: a stored status, or /applications' derived Active / Timeout. */
export type FilterStatus = VacancyStatus | ApplicationState;

export const FILTER_STATUS_LABELS: Record<FilterStatus, string> = {
  ...APPLICATION_STATE_LABELS,
  ...STATUS_LABELS,
};

type FilterSearch<S extends FilterStatus> = z.infer<typeof filterSearchSchema> & {
  status?: S | S[] | typeof STATUS_FILTER_ALL;
};

export interface Filters<S extends FilterStatus = FilterStatus> {
  /** Any of these; empty is every status of the page. */
  status: readonly S[];
  /** Any of these; empty is no filter. */
  recommendation: readonly Recommendation[];
  minScore?: number;
  maxScore?: number;
  added?: AddedPreset;
  /** Local days, `YYYY-MM-DD`, both included; never beside `added`. */
  from?: string;
  to?: string;
  /** Any of these tag ids, ascending, each once; empty is no filter. */
  tag: readonly number[];
}

/** What a page, or an inbox tab, filters by. All of them have the date. */
export interface FilterSet<S extends FilterStatus = FilterStatus> {
  /** The Status field: its options, the ones that go alone, never beside another, and the ones
   * the page opens with. */
  status?: { options: readonly S[]; alone?: readonly S[]; initial: readonly S[] };
  /** Recommendation and Score, where the rows have an analysis. */
  analysis: boolean;
  /** What the date filter is called, where it is not the day the vacancy was added. */
  dateLabel?: string;
}

export type FilterField = 'status' | 'recommendation' | 'score' | 'added' | 'tags';

/** The fields' names on a page, in the chips' order. */
export const filterLabels = ({ dateLabel = 'Added' }: FilterSet): Record<FilterField, string> => ({
  status: 'Status',
  recommendation: 'Recommendation',
  score: 'Score',
  added: dateLabel,
  tags: 'Tags',
});

/** The orders in words, where there is no column header to show them. */
export function sortLabels(set: FilterSet): Record<VacancySort, string> {
  const { status, recommendation, score, added } = filterLabels(set);
  return {
    newest: `${added}, newest first`,
    oldest: `${added}, oldest first`,
    recommended: `${recommendation}, ${RECOMMENDATION_TAGS.APPLY.text} first`,
    leastRecommended: `${recommendation}, ${RECOMMENDATION_TAGS.SKIP.text} first`,
    highestScore: `${score}, highest first`,
    lowestScore: `${score}, lowest first`,
    statusAsc: `${status}, earliest first`,
    statusDesc: `${status}, latest first`,
  };
}

export function isReversed<T extends string | number>(from: T | undefined, to: T | undefined) {
  return from !== undefined && to !== undefined && from > to;
}

/** The chosen ones in the options' order. */
function pick<T extends string | number>(
  options: readonly T[],
  chosen: T | readonly T[] = [],
): T[] {
  const list = [chosen].flat();
  return options.filter((option) => list.includes(option));
}

/** One that goes alone leaves the others out; every other status of the page is the same as
 * none. */
function pickStatuses<S extends FilterStatus>(
  { options, alone = [] }: NonNullable<FilterSet<S>['status']>,
  chosen: S | readonly S[],
): S[] {
  const [single] = pick(alone, chosen);
  if (single) return [single];
  const picked = pick(options, chosen);
  return picked.length === options.length ? [] : picked;
}

/** The checked statuses after a click: one that goes alone takes the place of the others, and
 * the reverse. `next` is the checked ones as the click left them. */
export function toggleStatuses<S extends FilterStatus>(
  current: readonly S[],
  next: readonly S[],
  alone: readonly S[] = [],
): S[] {
  const added = next.find((status) => !current.includes(status));
  if (added && alone.includes(added)) return [added];
  return next.filter((status) => !alone.includes(status));
}

/** The URL's filters, without what the page does not offer and without a reversed range. */
export function readFilters<S extends FilterStatus>(
  search: FilterSearch<S>,
  { status, analysis }: FilterSet<S>,
): Filters<S> {
  const { minScore, maxScore, added, from, to } = search;
  const statuses = () => {
    if (!status || search.status === STATUS_FILTER_ALL) return [];
    return search.status === undefined ? status.initial : pickStatuses(status, search.status);
  };
  return {
    status: statuses(),
    recommendation: analysis ? pick(recommendationSchema.options, search.recommendation) : [],
    ...(analysis && !isReversed(minScore, maxScore) && { minScore, maxScore }),
    ...(added ? { added } : !isReversed(from, to) && { from, to }),
    tag: [...new Set([search.tag ?? []].flat())].sort((a, b) => a - b),
  };
}

const writeList = <T extends string | number>(list: readonly T[]): T | T[] | undefined =>
  list.length > 1 ? [...list] : list[0];

/** The filters as the URL has them. Every key is there, `undefined` for one that is off or at the
 * page's default, so spreading this over a search clears it. */
export function writeFilters<S extends FilterStatus>(
  filters: Filters<S>,
  { status, analysis }: FilterSet<S>,
) {
  const statuses = () => {
    if (!status) return undefined;
    const picked = pickStatuses(status, filters.status);
    if (String(picked) === String(status.initial)) return undefined;
    return writeList(picked) ?? STATUS_FILTER_ALL;
  };
  return {
    status: statuses(),
    recommendation: analysis ? writeList(filters.recommendation) : undefined,
    minScore: analysis ? filters.minScore : undefined,
    maxScore: analysis ? filters.maxScore : undefined,
    added: filters.added,
    from: filters.from,
    to: filters.to,
    tag: writeList(filters.tag),
  } satisfies FilterSearch<S>;
}

/** Whether the page shows what it opens with. */
export function isDefault<S extends FilterStatus>(filters: Filters<S>, set: FilterSet<S>) {
  return Object.values(writeFilters(filters, set)).every((value) => value === undefined);
}

/** What turns each field off. */
export const CLEARED = {
  status: { status: [] },
  recommendation: { recommendation: [] },
  score: { minScore: undefined, maxScore: undefined },
  added: { added: undefined, from: undefined, to: undefined },
  tags: { tag: [] },
} satisfies Record<FilterField, Partial<Filters<never>>>;

/** A day's local midnight. Without the time, `new Date` would read it as UTC. */
const localDay = (day: string) => new Date(`${day}T00:00`);

/** Midnight some days later. By the calendar, not by 24 hours: a clock change makes a day of 23
 * or 25. */
const addDays = (day: Date, days: number) =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate() + days);

/** The date filter as instants: `from` included, `to` excluded. Worked out per request, so
 * "Today" in a tab left open overnight is the new day. */
export function dateBounds({ added, from, to }: Filters): { from?: Date; to?: Date } {
  if (added) return { from: addDays(new Date(), 1 - PRESET_DAYS[added]) };
  return {
    from: from === undefined ? undefined : localDay(from),
    to: to === undefined ? undefined : addDays(localDay(to), 1),
  };
}

/** A range in words, either end open; empty without both. */
function rangeText(from: string | undefined, to: string | undefined): string {
  if (from !== undefined && to !== undefined) return `${from} – ${to}`;
  if (from !== undefined) return `from ${from}`;
  return to === undefined ? '' : `up to ${to}`;
}

/** The known tags' names by use, then how many ids have no name: a deleted tag, or every id
 * while there is no list of tags (loading or failed). */
function tagsText(ids: readonly number[], tags: readonly CountedTag[] = []): string {
  const names = sortByUse(tags.filter(({ id }) => ids.includes(id))).map(({ name }) => name);
  const unknown = ids.length - names.length;
  return [...names, ...(unknown > 0 ? [`+${unknown}`] : [])].join(', ');
}

/** One chip for each field in use. */
export function filterChips(
  filters: Filters,
  set: FilterSet,
  tags: readonly CountedTag[] | undefined,
): { field: FilterField; text: string }[] {
  const labels = filterLabels(set);
  const dayText = (day: string | undefined) => day && date(localDay(day));
  const values: Record<FilterField, string> = {
    status: filters.status.map((status) => FILTER_STATUS_LABELS[status]).join(', '),
    recommendation: filters.recommendation.map((rec) => RECOMMENDATION_TAGS[rec].text).join(', '),
    score: rangeText(filters.minScore?.toString(), filters.maxScore?.toString()),
    added: filters.added
      ? ADDED_PRESET_LABELS[filters.added]
      : rangeText(dayText(filters.from), dayText(filters.to)),
    tags: tagsText(filters.tag, tags),
  };
  return (Object.keys(labels) as FilterField[])
    .filter((field) => values[field] !== '')
    .map((field) => ({ field, text: `${labels[field]}: ${values[field]}` }));
}
