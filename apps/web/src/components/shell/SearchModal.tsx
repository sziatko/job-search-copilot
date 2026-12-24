import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { DialogActions, DialogSub, DialogTitle } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Checkbox } from '@/components/ui/Field';
import { Modal } from '@/components/ui/Modal';
import { SearchInput } from '@/components/ui/SearchInput';
import {
  countLine,
  MODAL_TABLE_WIDTH,
  ModalVacancyTable,
} from '@/components/vacancies/ModalVacancyTable';
import { listApplicationsPage } from '@/lib/applications/api';
import { type ApplicationListItem, isPipelineStatus } from '@/lib/applications/types';
import { queryKeys } from '@/lib/queryKeys';
import { listVacanciesPage } from '@/lib/vacancies/api';
import {
  type VacancyListItem,
  type VacancyStatus,
  vacancyStatusSchema,
} from '@/lib/vacancies/types';

/** With the context box off and Hide Filtered out on: the whole table but what was screened out. */
const ALL_BUT_FILTERED_OUT = vacancyStatusSchema.exclude(['FILTERED_OUT']).options;

/** What a search asks the server for: the page's statuses when the box is on, else all. */
function searchStatuses(
  inContext: boolean,
  context: readonly VacancyStatus[] | null,
  hideFilteredOut: boolean,
): readonly VacancyStatus[] {
  if (inContext && context) return context;
  if (hideFilteredOut) return ALL_BUT_FILTERED_OUT;
  return vacancyStatusSchema.options;
}

/** The line under the title: loading, the count, or what the box matches. */
function subLine(term: string, isPending: boolean, shown: number, total: number): string {
  if (term !== '' && isPending) return 'Loading…';
  if (term !== '' && shown > 0) return countLine(shown, total);
  return 'Matches company, role or #id.';
}

/** The table's place: a prompt, the error, the table (while it loads too), or no match. */
function Results({
  term,
  error,
  isPending,
  items,
  applications,
}: {
  term: string;
  error: Error | null;
  isPending: boolean;
  items: readonly VacancyListItem[];
  applications: readonly ApplicationListItem[] | undefined;
}) {
  if (term === '') return <EmptyState>Type a company, role or #id.</EmptyState>;
  if (error) return <EmptyState>Failed to search: {error.message}</EmptyState>;
  if (isPending || items.length > 0) {
    return <ModalVacancyTable items={items} applications={applications} loading={isPending} />;
  }
  return <EmptyState>No vacancies match.</EmptyState>;
}

/**
 * A quick look over company and role — "have I seen Acme before?" — with its results
 * here, not in the page's table. By default it searches the whole table; the **Search in
 * context** box (only on a page with a context) limits it to every status of that page
 * (`STATUS_CONTEXT`), whatever its status filter shows.
 * Fetched like the company modal: on open, up to 100 rows, `staleTime: 0`.
 */
export function SearchModal({
  context,
  onClose,
}: {
  /** The page's statuses — its `STATUS_CONTEXT`; null where the page has none. */
  context: readonly VacancyStatus[] | null;
  onClose: () => void;
}) {
  const titleId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  // The box's raw text (SearchInput debounces it); `term` is what the server is asked.
  const [text, setText] = useState('');
  const term = text.trim();
  const [inContext, setInContext] = useState(false);
  const [hideFilteredOut, setHideFilteredOut] = useState(true);

  const statuses = searchStatuses(inContext, context, hideFilteredOut);

  const { data, isPending, error } = useQuery({
    queryKey: queryKeys.vacancySearch(term, statuses),
    queryFn: () => listVacanciesPage({ search: term, status: statuses, limit: 100 }),
    // An empty box shows nothing, not the whole table.
    enabled: term !== '',
    staleTime: 0,
    // The last results stay while the next term loads, as on the page tables.
    placeholderData: keepPreviousData,
  });

  // The ⏳ mark, the Salary and the CV / CL columns: both endpoints' `search` matches the
  // same way, so the pipeline rows among the results are these applications. Only asked
  // when a pipeline row can be among them.
  // One page of 500: a term matching more applications loses the oldest marks and salaries.
  const applications = useQuery({
    queryKey: queryKeys.applicationSearch(term),
    queryFn: () => listApplicationsPage({ search: term, limit: 500 }),
    enabled: term !== '' && statuses.some(isPipelineStatus),
    staleTime: 0,
  });

  const items = data?.items ?? [];

  return (
    <Modal
      onClose={onClose}
      labelledBy={titleId}
      maxWidthClassName={MODAL_TABLE_WIDTH}
      initialFocus={searchRef}
    >
      <DialogTitle id={titleId}>Search vacancies</DialogTitle>

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
        <SearchInput value={text} onChange={setText} inputRef={searchRef} />
        {context && (
          <Checkbox
            label="Search in context"
            checked={inContext}
            onChange={(e) => setInContext(e.target.checked)}
          />
        )}
        {/* In context the page decides: /inbox's holds FILTERED_OUT, the others' never do. */}
        <Checkbox
          label="Hide Filtered out"
          checked={hideFilteredOut}
          disabled={inContext}
          onChange={(e) => setHideFilteredOut(e.target.checked)}
        />
      </div>

      <DialogSub>{subLine(term, isPending, items.length, data?.total ?? 0)}</DialogSub>

      {/* The table's place always holds something — an empty state until there are
          rows, then the table, which grows with them up to its 60vh scroll box — so
          the dialog does not jump from a bare form to a full table. */}
      <Results
        term={term}
        error={error}
        isPending={isPending}
        items={items}
        applications={applications.data?.items}
      />

      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Modal>
  );
}
