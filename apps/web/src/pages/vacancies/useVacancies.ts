import { getRouteApi } from '@tanstack/react-router';
import type { TableSort } from '@/components/ui/Table';
import { listVacanciesPage } from '@/lib/vacancies/api';
import {
  STATUS_CONTEXT,
  STATUS_FILTER_ALL,
  type StatusFilterValue,
  VACANCY_ACTION,
  VACANCY_SORT,
  type VacancySort,
  type VacancyStatus,
} from '@/lib/vacancies/types';
import { useVacancyRows } from '@/lib/vacancies/useVacancyRows';

const route = getRouteApi('/_app/vacancies');

/** The filter as the API's `status` — All is the page's own statuses, never the whole
 * table: NEW / FILTERED_OUT are /inbox's, the pipeline /applications'. */
function statusesFor(filter: StatusFilterValue): readonly VacancyStatus[] {
  return filter === STATUS_FILTER_ALL ? STATUS_CONTEXT.vacancies.options : [filter];
}

/** /vacancies: the status filter and the order, in the URL, over the shared vacancy rows. Search is
 * the search modal's, never this table's. */
export function useVacancies() {
  const search = route.useSearch();
  const navigate = route.useNavigate();

  // NOT_REVIEWED (the triage queue) is the absent value.
  const statusFilter = search.status ?? VACANCY_ACTION.NOT_REVIEWED;
  const setStatusFilter = (value: StatusFilterValue) => {
    void navigate({
      search: (prev) => ({
        ...prev,
        status: value === VACANCY_ACTION.NOT_REVIEWED ? undefined : value,
      }),
    });
  };

  const initialSort = VACANCY_SORT.recommended;
  const currentSort = search.sort ?? initialSort;
  const sort: TableSort<VacancySort> = {
    current: currentSort,
    initial: initialSort,
    onChange: (next) => void navigate({ search: (prev) => ({ ...prev, sort: next }) }),
  };

  const rows = useVacancyRows([statusFilter, currentSort], (cursor) =>
    listVacanciesPage({ status: statusesFor(statusFilter), sort: currentSort, cursor }),
  );

  return { ...rows, statusFilter, setStatusFilter, sort };
}
