import { useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { FilterChip } from '@/components/ui/FilterChip';
import {
  CLEARED,
  type FilterField,
  type FilterSet,
  type FilterStatus,
  type Filters,
  filterChips,
  filterLabels,
  isDefault,
  readFilters,
} from '@/lib/filters';
import { FiltersModal } from './FiltersModal';

/** A toolbar's filters, its last items: the button that opens them all, and under the toolbar's
 * line a chip for each one in use, with Reset once they are not the page's defaults. */
export function FilterBar<S extends FilterStatus>({
  set,
  filters,
  onChange,
}: {
  set: FilterSet<S>;
  filters: Filters<S>;
  onChange: (filters: Filters<S>) => void;
}) {
  const filtersButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // What opened the modal, a chip or the button; null while it is closed.
  const [opener, setOpener] = useState<FilterField | 'button' | null>(null);
  const returnFocus = useRef<HTMLElement>(null);

  const chips = filterChips(filters, set);
  const labels = filterLabels(set);
  const changed = !isDefault(filters, set);

  /** Where focus goes from a chip that `next` drops: the same button, text or ×, of the next chip
   * that stays, else Filters. */
  function afterChip(field: FilterField, next: Filters<S>, button: 'text' | 'remove') {
    const staying = filterChips(next, set).map((chip) => chip.field);
    const index = chips.findIndex((chip) => chip.field === field);
    const target = chips.findIndex((chip, i) => i > index && staying.includes(chip.field));
    const buttons = list.current?.children[target]?.querySelectorAll('button');
    return buttons?.[button === 'text' ? 0 : 1] ?? filtersButton.current;
  }

  function open(from: FilterField | 'button') {
    returnFocus.current = null;
    setOpener(from);
  }

  function apply(next: Filters<S>) {
    const stays = filterChips(next, set).some((chip) => chip.field === opener);
    if (opener && opener !== 'button' && !stays) {
      returnFocus.current = afterChip(opener, next, 'text');
    }
    setOpener(null);
    onChange(next);
  }

  function remove(field: FilterField) {
    const next = { ...filters, ...CLEARED[field] };
    afterChip(field, next, 'remove')?.focus();
    onChange(next);
  }

  function reset() {
    filtersButton.current?.focus();
    onChange(readFilters({}, set));
  }

  return (
    <>
      <Button ref={filtersButton} onClick={() => open('button')}>
        Filters
      </Button>
      {(chips.length > 0 || changed) && (
        <div className="flex basis-full flex-wrap items-center gap-2">
          {chips.length > 0 && (
            <ul ref={list} aria-label="Filters in use" className="flex flex-wrap gap-2">
              {chips.map(({ field, text }) => (
                <li key={field} className="max-w-full">
                  <FilterChip
                    onOpen={() => open(field)}
                    onRemove={() => remove(field)}
                    removeLabel={`Remove filter ${labels[field]}`}
                  >
                    {text}
                  </FilterChip>
                </li>
              ))}
            </ul>
          )}
          {changed && (
            <Button variant="ghost" onClick={reset}>
              Reset
            </Button>
          )}
        </div>
      )}
      {opener && (
        <FiltersModal
          set={set}
          filters={filters}
          onApply={apply}
          onClose={() => setOpener(null)}
          returnFocus={returnFocus}
        />
      )}
    </>
  );
}
