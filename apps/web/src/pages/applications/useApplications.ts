import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useMemo } from 'react';
import { listApplicationsPage } from '@/lib/applications/api';
import {
  type ApplicationListItem,
  type ApplicationStatus,
  type ApplicationStatusFilter,
  STATUS_FILTER_ALL,
  type UpdateApplicationInput,
} from '@/lib/applications/types';
import { queryKeys, staleAfter } from '@/lib/queryKeys';
import { fetchStats } from '@/lib/stats/api';
import { writeVacancyTags } from '@/lib/tags/api';
import { withTagWrite } from '@/lib/tags/types';
import { useInfiniteList } from '@/lib/useInfiniteList';
import { useRowMutation } from '@/lib/useRowMutation';
import { updateApplication, updateVacancyStatus } from '@/lib/vacancies/api';
import { toastDone, toastMoved } from '@/lib/vacancies/constants';

/** The row's title and company ride along for the toast: the write answers 204. */
interface StatusChange {
  id: number;
  title: string;
  company: string;
  status: ApplicationStatus;
}

interface Edit {
  id: number;
  title: string;
  company: string;
  input: UpdateApplicationInput;
}

export function useApplications() {
  const search = useSearch({ from: '/_app/applications' });
  const navigate = useNavigate({ from: '/applications' });

  const statusFilter: ApplicationStatusFilter = search.status ?? STATUS_FILTER_ALL;

  const setStatusFilter = (value: ApplicationStatusFilter) => {
    void navigate({
      search: (prev) => ({ ...prev, status: value === STATUS_FILTER_ALL ? undefined : value }),
    });
  };

  // The server filters, counts and pages (ADR-0030); a new filter is a new key, so a
  // new list from its first page. Writes below go through the prefix. Search is the
  // search modal's, never this table's.
  const { query, items, total, loadMore } = useInfiniteList(
    queryKeys.applications(statusFilter),
    (cursor) => listApplicationsPage({ filter: statusFilter, cursor }),
  );
  const loading = query.isPending;
  const loadError = query.error ? query.error.message : null;

  // The strip counts the whole pipeline on the server (ADR-0031), not the loaded rows —
  // the dashboard's `GET /stats`, under its key.
  const stats = useQuery({ queryKey: queryKeys.stats(), queryFn: fetchStats }).data?.pipeline;

  const { savingIds, rowErrors, rowMutation } = useRowMutation<ApplicationListItem>(
    queryKeys.applications(),
  );

  // The server's order — the last move first, `id` breaking a tie — kept here so an
  // optimistic move jumps to the top before the refetch lands.
  const visibleItems = useMemo(
    () =>
      [...items].sort(
        (a, b) =>
          new Date(b.statusChangedAt).getTime() - new Date(a.statusChangedAt).getTime() ||
          b.id - a.id,
      ),
    [items],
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
          appliedAt: status === 'APPLIED' ? now : item.appliedAt,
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
    stats,
    savingIds,
    rowErrors,
    statusFilter,
    setStatusFilter,
    writeTags: tagMutation.mutate,
    changeStatus: (id: number, status: ApplicationStatus) => {
      // The table draws its controls from these rows, so the row is here.
      const item = items.find((i) => i.id === id);
      if (item) statusMutation.mutate({ id, title: item.title, company: item.company, status });
    },
    editApplication: (id: number, input: UpdateApplicationInput) => {
      const item = items.find((i) => i.id === id);
      if (item) editMutation.mutate({ id, title: item.title, company: item.company, input });
    },
  };
}
