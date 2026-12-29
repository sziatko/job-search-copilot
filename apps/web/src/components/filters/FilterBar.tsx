import { useRef, useState } from 'react';
import { IconFilterLines } from '@/components/icons';
import { Button } from '@/components/ui/Button';
import { FilterChip } from '@/components/ui/FilterChip';
import type { TableSort } from '@/components/ui/Table';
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
import { useTags } from '@/lib/tags/useTags';
import type { VacancySort } from '@/lib/vacancies/types';
import { FiltersModal } from './FiltersModal';

/** Where the chips give way to their number on the button: a narrow screen, and a toolbar too
 * narrow for them beside an open sidebar. */
const NO_ROOM = {
  hide: 'narrow:hidden @max-4xl:hidden',
  show: 'hidden narrow:inline @max-4xl:inline',
};

/** A toolbar's filters, its last items, on the toolbar's one row: a chip for each one in use,
 * Reset once they are not the page's defaults, and the button that opens them all. When the chips
 * do not fit, the longest are cut first (the grid's columns share the width evenly, and a short
 * chip takes only what it needs). On a narrow screen the modal has Reset and the order. */
export function FilterBar<S extends FilterStatus, O extends VacancySort>({
  set,
  filters,
  sort,
  sorts,
  onChange,
}: {
  set: FilterSet<S>;
  filters: Filters<S>;
  sort: Pick<TableSort<O>, 'current' | 'initial'>;
  /** The orders the page offers. */
  sorts: readonly O[];
  /** `order` comes from the modal's Apply, in one change with the filters: one step of Back.
   * Its `undefined` is the page's default. */
  onChange: (filters: Filters<S>, order?: { sort: O | undefined }) => void;
}) {
  const filtersButton = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  // What opened the modal, a chip or the button; null while it is closed.
  const [opener, setOpener] = useState<FilterField | 'button' | null>(null);
  const returnFocus = useRef<HTMLElement>(null);

  const tagsQuery = useTags();
  const chipsOf = (of: Filters<S>) => filterChips(of, set, tagsQuery.data);
  const chips = chipsOf(filters);
  const labels = filterLabels(set);
  const changed = !isDefault(filters, set);

  /** Where focus goes from a chip that `next` drops: the same button, text or ×, of the next chip
   * that stays, else Filters. */
  function afterChip(field: FilterField, next: Filters<S>, button: 'text' | 'remove') {
    const staying = chipsOf(next).map((chip) => chip.field);
    const index = chips.findIndex((chip) => chip.field === field);
    const target = chips.findIndex((chip, i) => i > index && staying.includes(chip.field));
    const buttons = list.current?.children[target]?.querySelectorAll('button');
    return buttons?.[button === 'text' ? 0 : 1] ?? filtersButton.current;
  }

  /** Forgets the last close's target: in dev, StrictMode runs the modal's cleanup on open too. */
  function open(from: FilterField | 'button') {
    returnFocus.current = null;
    setOpener(from);
  }

  /** Closes the modal. Focus goes to `to`, else back to the opener; to Filters when the window got
   * too narrow for the chips meanwhile, as a hidden button cannot take it. */
  function close(to: HTMLElement | null = null) {
    const hidden = list.current && getComputedStyle(list.current).display === 'none';
    returnFocus.current = hidden ? filtersButton.current : to;
    setOpener(null);
  }

  function apply(next: Filters<S>, order: O) {
    const stays = chipsOf(next).some((chip) => chip.field === opener);
    const leaves = opener && opener !== 'button' && !stays;
    close(leaves ? afterChip(opener, next, 'text') : null);
    onChange(next, { sort: order === sort.initial ? undefined : order });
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
      {chips.length > 0 && (
        <ul
          ref={list}
          aria-label="Filters in use"
          className={`grid min-w-0 grid-flow-col auto-cols-[minmax(0,max-content)] gap-2 ${NO_ROOM.hide}`}
        >
          {chips.map(({ field, text }) => (
            <li key={field} className="flex min-w-0">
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
        <div className="flex-none narrow:hidden">
          <Button variant="ghost" onClick={reset}>
            Reset
          </Button>
        </div>
      )}
      {/* The margin is the button's padding: its word ends at the page's edge, under Sign out's. */}
      <div className="-mr-2 flex-none">
        <Button ref={filtersButton} variant="quiet" onClick={() => open('button')}>
          <IconFilterLines />
          <span>
            Filters {chips.length > 0 && <span className={NO_ROOM.show}>({chips.length})</span>}
          </span>
        </Button>
      </div>
      {opener && (
        <FiltersModal
          set={set}
          filters={filters}
          sort={sort.current}
          sorts={sorts}
          tagsQuery={tagsQuery}
          onApply={apply}
          onClose={() => close()}
          returnFocus={returnFocus}
        />
      )}
    </>
  );
}
