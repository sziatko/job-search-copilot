import { getRouteApi } from '@tanstack/react-router';
import type { z } from 'zod';
import type { TableSort } from '@/components/ui/Table';
import { dateBounds, type FilterSet, type Filters, readFilters, writeFilters } from '@/lib/filters';
import { listVacanciesPage } from '@/lib/vacancies/api';
import {
  STATUS_CONTEXT,
  VACANCY_ACTION,
  VACANCY_SORT,
  type VacancySort,
} from '@/lib/vacancies/types';
import { useVacancyRows } from '@/lib/vacancies/useVacancyRows';

const route = getRouteApi('/_app/vacancies');

type PageStatus = z.infer<typeof STATUS_CONTEXT.vacancies>;

/** The page opens on the triage queue. */
export const VACANCY_FILTERS: FilterSet<PageStatus> = {
  status: { options: STATUS_CONTEXT.vacancies.options, initial: [VACANCY_ACTION.NOT_REVIEWED] },
  analysis: true,
};

/** /vacancies: the filters and the order, in the URL, over the shared vacancy rows. Search is
 * the search modal's, never this table's. */
export function useVacancies() {
  const search = route.useSearch();
  const navigate = route.useNavigate();

  const filters = readFilters(search, VACANCY_FILTERS);
  const setFilters = (next: Filters<PageStatus>, order?: { sort: VacancySort | undefined }) =>
    void navigate({
      search: (prev) => ({ ...prev, ...writeFilters(next, VACANCY_FILTERS), ...order }),
    });

  const initialSort = VACANCY_SORT.recommended;
  const currentSort = search.sort ?? initialSort;
  const sort: TableSort<VacancySort> = {
    current: currentSort,
    initial: initialSort,
    onChange: (next) => void navigate({ search: (prev) => ({ ...prev, sort: next }) }),
  };

  const rows = useVacancyRows([filters, currentSort], (cursor) => {
    const { from: addedFrom, to: addedTo } = dateBounds(filters);
    const { status, recommendation, tag, minScore, maxScore } = filters;
    return listVacanciesPage({
      // Every status is the page's own, never the whole table: NEW / FILTERED_OUT are
      // /inbox's, the pipeline /applications'.
      status: status.length > 0 ? status : STATUS_CONTEXT.vacancies.options,
      recommendation,
      tag,
      minScore,
      maxScore,
      addedFrom,
      addedTo,
      sort: currentSort,
      cursor,
    });
  });

  return { ...rows, filters, setFilters, sort };
}
