import { type FormEvent, type ReactNode, type RefObject, useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DialogActions, DialogHead, DialogTitle } from '@/components/ui/Dialog';
import { Input, Label, Toggle } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Skeleton } from '@/components/ui/Skeleton';
import { RoundSkeleton } from '@/components/ui/TableCells';
import type { Tone } from '@/components/ui/tone';
import {
  ADDED_PRESET_LABELS,
  type AddedPreset,
  addedPresetSchema,
  CLEARED,
  DAY_BOUNDS,
  FILTER_STATUS_LABELS,
  type FilterSet,
  type FilterStatus,
  type Filters,
  filterLabels,
  isDefault,
  isReversed,
  readFilters,
  SCORE_BOUNDS,
  sortLabels,
  TAG_FILTER_MAX,
  toggleStatuses,
} from '@/lib/filters';
import { CHIP_TONE } from '@/lib/tags/constants';
import { sortByUse } from '@/lib/tags/sortByUse';
import { type TagRef, tagKey } from '@/lib/tags/types';
import type { useTags } from '@/lib/tags/useTags';
import { RECOMMENDATION_TAGS, STATUS_TAGS } from '@/lib/vacancies/constants';
import { recommendationSchema, type VacancySort } from '@/lib/vacancies/types';

type Period = 'any' | AddedPreset | 'custom';

const PERIODS: { value: Period; label: string }[] = [
  { value: 'any', label: 'Any time' },
  ...addedPresetSchema.options.map((value) => ({ value, label: ADDED_PRESET_LABELS[value] })),
  { value: 'custom', label: 'Custom range' },
];

function periodOf({ added, from, to }: Filters): Period {
  if (added) return added;
  return from !== undefined || to !== undefined ? 'custom' : 'any';
}

/** The tone of a picked status: its tag's. A tag with no colour looks like an option not
 * picked, so it takes the strongest neutral; an application's state has no tag. */
function statusTone(status: FilterStatus): Tone {
  const tags: Partial<Record<FilterStatus, { tone: Tone }>> = STATUS_TAGS;
  const tone = tags[status]?.tone ?? 'accent';
  return tone === 'neutral' || tone === 'filtered' ? 'waiting' : tone;
}

/** A field of the form. Its legend stands on the line that parts it from the one above. */
function Group({
  legend,
  className = '',
  children,
}: {
  legend: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className={`min-w-0 border-t border-border first:border-t-0 ${className}`}>
      <legend className="mb-2 pr-2 text-small font-semibold text-ink-soft">{legend}</legend>
      {children}
    </fieldset>
  );
}

function ToggleGroup<T extends string>({
  legend,
  options,
  labelOf,
  toneOf,
  value,
  onChange,
}: {
  legend: string;
  options: readonly T[];
  labelOf: (option: T) => string;
  toneOf: (option: T) => Tone;
  value: readonly T[];
  onChange: (value: T[]) => void;
}) {
  return (
    <Group legend={legend}>
      <div className="flex flex-wrap gap-2">
        {options.map((option) => (
          <Toggle
            key={option}
            tone={toneOf(option)}
            label={labelOf(option)}
            checked={value.includes(option)}
            onChange={(e) =>
              // In the options' order, whatever the order of the clicks.
              onChange(options.filter((o) => (o === option ? e.target.checked : value.includes(o))))
            }
          />
        ))}
      </div>
    </Group>
  );
}

const SEARCH_TAGS = 'Search tags';

/** `TagsField` while the tags load: its label, a bar for the box and three tags. */
function TagsFieldSkeleton() {
  const searchId = useId();
  return (
    <>
      <span className="sr-only">Loading…</span>
      <div aria-hidden>
        <Label htmlFor={searchId}>{SEARCH_TAGS}</Label>
        <Skeleton className="h-9.5" />
        <div className="mt-2 flex flex-wrap gap-2 py-1">
          {Array.from({ length: 3 }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders, never reordered
            <div key={i} data-testid="skeleton-row">
              <RoundSkeleton className="h-7 w-20" />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/** A search box over a toggle per tag. The search only hides: a hidden pick stays. */
function TagsField({
  tags,
  value,
  onChange,
}: {
  tags: readonly TagRef[];
  value: readonly number[];
  onChange: (ids: number[]) => void;
}) {
  const searchId = useId();
  const [text, setText] = useState('');
  const matches = tags.filter(({ name }) => tagKey(name).includes(tagKey(text)));
  const full = value.length >= TAG_FILTER_MAX;
  return (
    <>
      <Label htmlFor={searchId}>{SEARCH_TAGS}</Label>
      <Input id={searchId} value={text} onChange={(e) => setText(e.target.value)} />
      {/* The padding is room for a tag's focus ring, which the scroll box would cut. */}
      <div className="-mx-1 mt-2 flex max-h-48 flex-wrap gap-2 overflow-y-auto p-1">
        {matches.map(({ id, name, tone }) => (
          <Toggle
            key={id}
            label={name}
            color={CHIP_TONE[tone]}
            checked={value.includes(id)}
            disabled={full && !value.includes(id)}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? [...value, id].sort((a, b) => a - b)
                  : value.filter((picked) => picked !== id),
              )
            }
          />
        ))}
      </div>
      {matches.length === 0 && <p className="text-small text-ink-faint">No matches</p>}
      {/* Always there, so a screen reader says the line when it appears. */}
      <p role="status" className="text-small text-ink-faint">
        {full && `Up to ${TAG_FILTER_MAX} tags`}
      </p>
    </>
  );
}

/** A From and a To, and the error of a reversed pair. */
function RangeFields({
  type,
  bounds,
  from,
  to,
  onChange,
  error,
}: {
  type: 'number' | 'date';
  bounds: { min: number | string; max: number | string };
  from: number | string | undefined;
  to: number | string | undefined;
  onChange: (end: 'from' | 'to', value: string | undefined) => void;
  error: string | undefined;
}) {
  const id = useId();
  const field = (end: 'from' | 'to', label: string, value: number | string | undefined) => (
    <div>
      <Label htmlFor={`${id}${end}`}>{label}</Label>
      <Input
        id={`${id}${end}`}
        type={type}
        {...bounds}
        value={value ?? ''}
        onChange={(e) => onChange(end, e.target.value || undefined)}
      />
    </div>
  );
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        {field('from', 'From', from)}
        {field('to', 'To', to)}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-small text-bad-ink">
          {error}
        </p>
      )}
    </>
  );
}

/** A table's filters in one form, applied together by its button. On a narrow screen also the
 * order and Reset, which a wide one has in the headers and beside the chips. */
export function FiltersModal<S extends FilterStatus, O extends VacancySort>({
  set,
  filters,
  sort,
  sorts,
  tagsQuery,
  onApply,
  onClose,
  returnFocus,
}: {
  set: FilterSet<S>;
  filters: Filters<S>;
  sort: O;
  sorts: readonly O[];
  tagsQuery: ReturnType<typeof useTags>;
  onApply: (filters: Filters<S>, sort: O) => void;
  onClose: () => void;
  /** `Modal`'s. */
  returnFocus: RefObject<HTMLElement | null>;
}) {
  const labels = filterLabels(set);
  const orders = sortLabels(set);
  const titleId = useId();
  const periodName = useId();
  const [draft, setDraft] = useState(filters);
  const [period, setPeriod] = useState(periodOf(filters));
  const [order, setOrder] = useState(sort);
  // A range is judged when it is applied: half-typed, "70 to 9" is not an error yet.
  const [submitted, setSubmitted] = useState(false);
  const change = (patch: Partial<Filters<S>>) => {
    setDraft({ ...draft, ...patch });
    setSubmitted(false);
  };

  const tags = tagsQuery.data && sortByUse(tagsQuery.data);
  // Once the tags are here, a deleted tag's id is not picked, so Apply drops it.
  const pickedTags = tags ? draft.tag.filter((id) => tags.some((tag) => tag.id === id)) : draft.tag;

  const scoreReversed = isReversed(draft.minScore, draft.maxScore);
  const daysReversed = period === 'custom' && isReversed(draft.from, draft.to);

  function dateFilter(): Partial<Filters<S>> {
    if (period === 'any') return CLEARED.added;
    if (period === 'custom') return { added: undefined };
    return { added: period, from: undefined, to: undefined };
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (scoreReversed || daysReversed) return;
    onApply({ ...draft, ...dateFilter(), tag: pickedTags }, order);
  }

  /** Back to the page's defaults, the order left alone; applied by Apply, as any other change. */
  function reset() {
    const defaults = readFilters({}, set);
    change(defaults);
    setPeriod(periodOf(defaults));
  }

  /** The Tags field, or what stands in for it while there is no list. */
  function tagsContent() {
    if (tags) {
      return <TagsField tags={tags} value={pickedTags} onChange={(tag) => change({ tag })} />;
    }
    if (tagsQuery.isError) {
      return (
        <p role="alert" className="text-small text-bad-ink">
          {tagsQuery.error.message}
        </p>
      );
    }
    return <TagsFieldSkeleton />;
  }

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      maxWidthClassName="max-w-md"
      returnFocus={returnFocus}
    >
      <form onSubmit={handleSubmit}>
        <DialogHead>
          <DialogTitle id={titleId}>Filters</DialogTitle>
        </DialogHead>

        {/* The side padding is room for a field's focus ring, which the scroll box would cut. */}
        <div className="-mx-1 mt-4 grid max-h-[60vh] gap-4 overflow-y-auto px-1 pb-1">
          {set.status && (
            <ToggleGroup
              legend={labels.status}
              toneOf={statusTone}
              options={[...(set.status.alone ?? []), ...set.status.options]}
              labelOf={(status) => FILTER_STATUS_LABELS[status]}
              value={draft.status}
              onChange={(next) =>
                change({ status: toggleStatuses(draft.status, next, set.status?.alone) })
              }
            />
          )}
          {set.analysis && (
            <>
              <ToggleGroup
                legend={labels.recommendation}
                toneOf={(recommendation) => RECOMMENDATION_TAGS[recommendation].tone}
                options={recommendationSchema.options}
                labelOf={(recommendation) => RECOMMENDATION_TAGS[recommendation].text}
                value={draft.recommendation}
                onChange={(recommendation) => change({ recommendation })}
              />
              <Group legend={labels.score}>
                <RangeFields
                  type="number"
                  bounds={SCORE_BOUNDS}
                  from={draft.minScore}
                  to={draft.maxScore}
                  onChange={(end, value) => {
                    const score = value === undefined ? undefined : Number(value);
                    change(end === 'from' ? { minScore: score } : { maxScore: score });
                  }}
                  error={
                    submitted && scoreReversed
                      ? 'The lowest score is above the highest.'
                      : undefined
                  }
                />
              </Group>
            </>
          )}
          <Group legend={labels.added}>
            <div className="flex flex-wrap gap-2">
              {PERIODS.map(({ value, label }) => (
                <Toggle
                  key={value}
                  tone="accent"
                  type="radio"
                  name={periodName}
                  label={label}
                  checked={period === value}
                  onChange={() => setPeriod(value)}
                />
              ))}
            </div>
            {period === 'custom' && (
              <div className="mt-3">
                <RangeFields
                  type="date"
                  bounds={DAY_BOUNDS}
                  from={draft.from}
                  to={draft.to}
                  onChange={(end, value) => change({ [end]: value })}
                  error={
                    submitted && daysReversed ? 'The first day is after the last one.' : undefined
                  }
                />
              </div>
            )}
          </Group>
          {/* A user with no tags has no field. */}
          {tags?.length !== 0 && <Group legend={labels.tags}>{tagsContent()}</Group>}
          <Group legend="Sort" className="hidden narrow:block">
            <Select
              label="Sort by"
              value={order}
              options={sorts.map((value) => ({ value, label: orders[value] }))}
              onChange={setOrder}
            />
          </Group>
        </div>

        <DialogActions>
          {/* By the applied filters, not the draft: it must not go from under its own click. */}
          {!isDefault(filters, set) && (
            <div className="mr-auto hidden narrow:block">
              <Button onClick={reset}>Reset</Button>
            </div>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            Apply
          </Button>
        </DialogActions>
      </form>
    </Modal>
  );
}
