import { useMutation, useQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { useMemo } from 'react';
import type { TableSort } from '@/components/ui/Table';
import { listApplicationsPage } from '@/lib/applications/api';
import {
  APPLICATION_SORT,
  type ApplicationListItem,
  type ApplicationSort,
  type ApplicationStatus,
  type ApplicationStatusFilter,
  applicationStateSchema,
  applicationStatusSchema,
  type UpdateApplicationInput,
} from '@/lib/applications/types';
import { dateBounds, type FilterSet, type Filters, readFilters, writeFilters } from '@/lib/filters';
import { queryKeys, staleAfter } from '@/lib/queryKeys';
import { fetchStats } from '@/lib/stats/api';
import { writeVacancyTags } from '@/lib/tags/api';
import { withTagWrite } from '@/lib/tags/types';
import { useInfiniteList } from '@/lib/useInfiniteList';
import { useRowMutation } from '@/lib/useRowMutation';
import { updateApplication, updateVacancyStatus } from '@/lib/vacancies/api';
import { toastDone, toastMoved } from '@/lib/vacancies/constants';
import { type RowRef, VACANCY_ACTION } from '@/lib/vacancies/types';

const route = getRouteApi('/_app/applications');

/** Every filter, and none to open with. The date is the last move's, as the Date column's order. */
export const APPLICATION_FILTERS: FilterSet<ApplicationStatusFilter> = {
  status: {
    options: applicationStatusSchema.options,
    alone: applicationStateSchema.options,
    initial: [],
  },
  analysis: true,
  dateLabel: 'Last change',
};

interface StatusChange extends RowRef {
  status: ApplicationStatus;
}

interface Edit extends RowRef {
  input: UpdateApplicationInput;
}

export function useApplications() {
  const search = route.useSearch();
  const navigate = route.useNavigate();

  const filters = readFilters(search, APPLICATION_FILTERS);
  const setFilters = (
    next: Filters<ApplicationStatusFilter>,
    order?: { sort: ApplicationSort | undefined },
  ) =>
    void navigate({
      search: (prev) => ({ ...prev, ...writeFilters(next, APPLICATION_FILTERS), ...order }),
    });

  const initialSort = APPLICATION_SORT.newest;
  const currentSort = search.sort ?? initialSort;
  const sort: TableSort<ApplicationSort> = {
    current: currentSort,
    initial: initialSort,
    onChange: (next) => void navigate({ search: (prev) => ({ ...prev, sort: next }) }),
  };

  // The server filters, sorts, counts and pages (ADR-0030); a new filter or order is a
  // new key, so a new list from its first page. Writes below go through the prefix. Search is the
  // search modal's, never this table's.
  const { query, loading, items, total, loadMore } = useInfiniteList(
    queryKeys.applications(filters, currentSort),
    (cursor) => {
      const { from: movedFrom, to: movedTo } = dateBounds(filters);
      const { status, recommendation, tag, minScore, maxScore } = filters;
      return listApplicationsPage({
        status,
        recommendation,
        tag,
        minScore,
        maxScore,
        movedFrom,
        movedTo,
        sort: currentSort,
        cursor,
      });
    },
  );
  const loadError = query.error ? query.error.message : null;

  // The strip counts the whole pipeline on the server (ADR-0031), not the loaded rows —
  // the dashboard's `GET /stats`, under its key.
  const statsQuery = useQuery({ queryKey: queryKeys.stats(), queryFn: fetchStats });

  const { savingIds, rowErrors, rowMutation } = useRowMutation<ApplicationListItem>(
    queryKeys.applications(),
  );

  // Under `newest`, the server's order — the last move first, `id` breaking a tie — kept
  // here so an optimistic move jumps to the top before the refetch lands. Under any other
  // order the row waits in its place for the refetch, and so do the old rows while a new
  // list loads.
  const sortHere = currentSort === APPLICATION_SORT.newest && !query.isPlaceholderData;
  const visibleItems = useMemo(
    () =>
      sortHere
        ? [...items].sort(
            (a, b) =>
              new Date(b.statusChangedAt).getTime() - new Date(a.statusChangedAt).getTime() ||
              b.id - a.id,
          )
        : items,
    [items, sortHere],
  );

  const statusMutation = useMutation({
    ...rowMutation({
      mutationFn: ({ id, status }: StatusChange) => updateVacancyStatus(id, status),
      // Mirror writeStatus() server-side, or the row keeps its old last-move stamp
      // (and its place) until the refetch lands.
      // A new APPLIED journal row is the new applied date too, and a move restarts
      // the timeout clock.
      patch: (item, { status }) => {
        const now = new Date().toISOString();
        return {
          ...item,
          status,
          statusChangedAt: now,
          timedOut: false,
          appliedAt: status === VACANCY_ACTION.APPLIED ? now : item.appliedAt,
        };
      },
      invalidates: staleAfter.statusWrite,
    }),
    onSuccess: (_, change) => toastMoved(change.status, change),
  });

  const editMutation = useMutation({
    ...rowMutation({
      mutationFn: ({ id, input }: Edit) => updateApplication(id, input),
      // As on the server: absent is untouched, blank clears, and a non-blank comment
      // is appended.
      patch: (item, { input }) => {
        const text = (value: string | null | undefined, current: string | null) =>
          value === undefined ? current : value?.trim() || null;
        const comment = input.comment?.trim();
        return {
          ...item,
          salaryInApplication: text(input.salaryInApplication, item.salaryInApplication),
          usedTailoredResume: input.usedTailoredResume ?? item.usedTailoredResume,
          sentCoverLetter: input.sentCoverLetter ?? item.sentCoverLetter,
          comments: comment
            ? [
                ...item.comments,
                // A stand-in until the refetch brings the real row; the negative id
                // cannot collide with a stored one.
                {
                  id: -Date.now(),
                  createdAt: new Date().toISOString(),
                  body: comment,
                  source: 'USER',
                },
              ]
            : item.comments,
        };
      },
      invalidates: staleAfter.edit,
    }),
    onSuccess: (_, edit) => toastDone('Application updated', edit),
  });

  // A row write too, so it disables the row's controls: two optimistic writes to one row
  // could undo each other on a rollback.
  const tagMutation = useMutation(
    rowMutation({
      mutationFn: writeVacancyTags,
      patch: withTagWrite,
      invalidates: staleAfter.tagWrite,
    }),
  );

  return {
    loading,
    loadError,
    total,
    loadMore,
    visibleItems,
    stats: statsQuery.data?.pipeline,
    statsLoading: statsQuery.isPending,
    savingIds,
    rowErrors,
    filters,
    setFilters,
    sort,
    writeTags: tagMutation.mutate,
    changeStatus: ({ id, title, company }: RowRef, status: ApplicationStatus) =>
      statusMutation.mutate({ id, title, company, status }),
    editApplication: ({ id, title, company }: RowRef, input: UpdateApplicationInput) =>
      editMutation.mutate({ id, title, company, input }),
  };
}
