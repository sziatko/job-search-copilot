import { getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { z } from 'zod';
import { FilterBar } from '@/components/filters/FilterBar';
import { Button } from '@/components/ui/Button';
import { ListCount, ListFrame } from '@/components/ui/ListFrame';
import type { TableSort } from '@/components/ui/Table';
import { TableOrState } from '@/components/ui/TableOrState';
import { Tabs } from '@/components/ui/Tabs';
import { View } from '@/components/ui/View';
import { CompanyHistoryModal } from '@/components/vacancies/CompanyHistoryModal';
import { SearchModal } from '@/components/vacancies/SearchModal';
import { VacancyRowDialogs } from '@/components/vacancies/VacancyRowDialogs';
import { VacancyTable } from '@/components/vacancies/VacancyTable';
import {
  dateBounds,
  type FilterSet,
  type Filters,
  filterChips,
  readFilters,
  writeFilters,
} from '@/lib/filters';
import { listVacanciesPage } from '@/lib/vacancies/api';
import {
  STATUS_CONTEXT,
  VACANCY_SORT,
  type VacancySort,
  vacancySortSchema,
} from '@/lib/vacancies/types';
import { useVacancyRows } from '@/lib/vacancies/useVacancyRows';

const route = getRouteApi('/_app/inbox');

/** The inbox's tabs, in the URL as `?tab=` — Queue being the absent value. */
export const inboxTabSchema = z.enum(['queue', 'no-text', 'filtered-out']);
type InboxTab = z.infer<typeof inboxTabSchema>;
const INBOX_TAB = inboxTabSchema.enum;

/** The inbox's context: the tabs split it, so there is no status filter and no `ALL`. */
type InboxStatus = z.infer<typeof STATUS_CONTEXT.inbox>;
const STATUS = STATUS_CONTEXT.inbox.enum;

const DATE_SORTS = vacancySortSchema.extract(['newest', 'oldest']).options;

/** What each tab asks the server for (ADR-0033), and the orders and filters it offers. The analysis
 * queue is NEW with posting text; NEW without it waits for `saveTexts` or an analysis to
 * bring it; Filtered out is both the analyzer's SKIP and the user's, the one tab whose
 * rows have scores. */
const TABS: Record<
  InboxTab,
  {
    label: string;
    status: InboxStatus;
    hasText?: boolean;
    sorts: readonly VacancySort[];
    filterSet: FilterSet<never>;
    empty: string;
  }
> = {
  queue: {
    label: 'Queue',
    status: STATUS.NEW,
    hasText: true,
    sorts: DATE_SORTS,
    filterSet: { analysis: false },
    empty: 'Nothing is waiting for an analysis.',
  },
  'no-text': {
    label: 'No text',
    status: STATUS.NEW,
    hasText: false,
    sorts: DATE_SORTS,
    filterSet: { analysis: false },
    empty: 'Every vacancy in the queue has its posting text.',
  },
  'filtered-out': {
    label: 'Filtered out',
    status: STATUS.FILTERED_OUT,
    sorts: vacancySortSchema.exclude(['statusAsc', 'statusDesc']).options,
    filterSet: { analysis: true },
    empty: 'Nothing has been filtered out.',
  },
};

const TAB_OPTIONS = inboxTabSchema.options.map((value) => ({ value, label: TABS[value].label }));

/** The `?sort=` a tab takes: none when it does not offer that order. */
const sortFor = (tab: InboxTab, sort: VacancySort | undefined) =>
  sort && TABS[tab].sorts.includes(sort) ? sort : undefined;

/** `/inbox` — the vacancies before triage: the analysis queue, the ones still without
 * text, and the ones screened out. Newest first until a header says
 * otherwise, paged by the server (ADR-0030). */
export function InboxPage() {
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const tab = search.tab ?? INBOX_TAB.queue;
  const { status, hasText, sorts, filterSet, empty } = TABS[tab];

  const filters = readFilters(search, filterSet);
  const setFilters = (next: Filters<never>, order?: { sort: VacancySort | undefined }) =>
    void navigate({
      search: (prev) => ({ ...prev, ...writeFilters(next, filterSet), ...order }),
    });

  const urlSort = sortFor(tab, search.sort);
  const initialSort = VACANCY_SORT.newest;
  const currentSort = urlSort ?? initialSort;
  const sort: TableSort<VacancySort> = {
    current: currentSort,
    initial: initialSort,
    onChange: (next) => void navigate({ search: (prev) => ({ ...prev, sort: next }) }),
  };

  const rows = useVacancyRows(['inbox', tab, filters, currentSort], (cursor) => {
    const { from: addedFrom, to: addedTo } = dateBounds(filters);
    const { recommendation, minScore, maxScore } = filters;
    return listVacanciesPage({
      status: [status],
      hasText,
      recommendation,
      minScore,
      maxScore,
      addedFrom,
      addedTo,
      sort: currentSort,
      cursor,
    });
  });
  const { loading, loadError, total, items } = rows;

  const emptyLine =
    filterChips(filters, filterSet).length > 0 ? 'No vacancies match this filter.' : empty;

  // Page state, not row state — see VacanciesPage.
  const [companyHistory, setCompanyHistory] = useState<{
    company: string;
    vacancyId: number;
  } | null>(null);
  const [searching, setSearching] = useState(false);

  return (
    <View fill>
      <ListFrame
        toolbar={
          <>
            <div className="flex narrow:basis-full">
              <Tabs
                legend="Inbox tab"
                options={TAB_OPTIONS}
                value={tab}
                onChange={(value) =>
                  void navigate({
                    search: {
                      tab: value === INBOX_TAB.queue ? undefined : value,
                      sort: sortFor(value, urlSort),
                      ...writeFilters(filters, TABS[value].filterSet),
                    },
                  })
                }
              />
            </div>
            <div className="ml-auto flex items-center gap-2 narrow:flex-1">
              {!loadError && !loading && <ListCount shown={items.length} total={total} />}
              <Button className="narrow:ml-auto" onClick={() => setSearching(true)}>
                Search
              </Button>
            </div>
            <FilterBar
              set={filterSet}
              filters={filters}
              sort={sort}
              sorts={sorts}
              onChange={setFilters}
            />
          </>
        }
      >
        <TableOrState
          error={loadError && `Failed to load the inbox: ${loadError}`}
          empty={!loading && items.length === 0 ? emptyLine : null}
        >
          <VacancyTable
            loading={loading}
            items={items}
            onEndReached={rows.loadMore}
            filterKey={JSON.stringify([tab, filters, currentSort])}
            sort={sort}
            sorts={sorts}
            savingIds={rows.savingIds}
            rowErrors={rows.rowErrors}
            onActionChange={rows.requestActionChange}
            onShowCompanyHistory={(company, vacancyId) => setCompanyHistory({ company, vacancyId })}
            onAddTag={rows.requestAddTag}
            onRemoveTag={rows.removeTag}
          />
        </TableOrState>
      </ListFrame>

      {companyHistory && (
        <CompanyHistoryModal
          company={companyHistory.company}
          currentId={companyHistory.vacancyId}
          onClose={() => setCompanyHistory(null)}
        />
      )}

      <VacancyRowDialogs rows={rows} />

      {searching && (
        <SearchModal context={STATUS_CONTEXT.inbox.options} onClose={() => setSearching(false)} />
      )}
    </View>
  );
}
