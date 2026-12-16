import { type FormEvent, type ReactNode, type RefObject, useId, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DialogActions, DialogTitle } from '@/components/ui/Dialog';
import { Checkbox, Input, Label } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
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
  toggleStatuses,
} from '@/lib/filters';
import { RECOMMENDATION_TAGS } from '@/lib/vacancies/constants';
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

function Group({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset>
      <legend className="mb-2 text-small font-bold text-ink-soft">{legend}</legend>
      {children}
    </fieldset>
  );
}

function CheckboxGroup<T extends string>({
  legend,
  options,
  labelOf,
  value,
  onChange,
}: {
  legend: string;
  options: readonly T[];
  labelOf: (option: T) => string;
  value: readonly T[];
  onChange: (value: T[]) => void;
}) {
  return (
    <Group legend={legend}>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {options.map((option) => (
          <Checkbox
            key={option}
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
  onApply,
  onClose,
  returnFocus,
}: {
  set: FilterSet<S>;
  filters: Filters<S>;
  sort: O;
  sorts: readonly O[];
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
    if (!scoreReversed && !daysReversed) onApply({ ...draft, ...dateFilter() }, order);
  }

  /** Back to the page's defaults, the order left alone; applied by Apply, as any other change. */
  function reset() {
    const defaults = readFilters({}, set);
    change(defaults);
    setPeriod(periodOf(defaults));
  }

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      maxWidthClassName="max-w-md"
      returnFocus={returnFocus}
    >
      <form onSubmit={handleSubmit}>
        <DialogTitle id={titleId}>Filters</DialogTitle>

        {/* The side padding is room for a field's focus ring, which the scroll box would cut. */}
        <div className="-mx-1 mt-4 grid max-h-[60vh] gap-5 overflow-y-auto px-1 pb-1">
          {set.status && (
            <CheckboxGroup
              legend={labels.status}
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
              <CheckboxGroup
                legend={labels.recommendation}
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
            <div className="mb-3 flex flex-wrap gap-x-4 gap-y-2">
              {PERIODS.map(({ value, label }) => (
                <Checkbox
                  key={value}
                  type="radio"
                  name={periodName}
                  label={label}
                  checked={period === value}
                  onChange={() => setPeriod(value)}
                />
              ))}
            </div>
            {period === 'custom' && (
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
            )}
          </Group>
          {/* Not first in the form: hidden, it would be where `Modal`'s focus trap turns back. */}
          <div className="hidden narrow:block">
            <Group legend="Sort">
              <Select
                label="Sort by"
                value={order}
                options={sorts.map((value) => ({ value, label: orders[value] }))}
                onChange={setOrder}
              />
            </Group>
          </div>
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
