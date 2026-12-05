import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { type ApplyDetails, isPipelineStatus } from '@/lib/applications/types';
import { queryKeys, staleAfter } from '@/lib/queryKeys';
import { writeVacancyTags } from '@/lib/tags/api';
import { type TagRef, withTagWrite } from '@/lib/tags/types';
import { useInfiniteList } from '@/lib/useInfiniteList';
import { useRowMutation } from '@/lib/useRowMutation';
import { recordApplication, updateVacancyStatus, type VacancyPage } from './api';
import { toastDone, toastMoved } from './constants';
import {
  type DialogAction,
  isDialogAction,
  type RowAction,
  type RowRef,
  VACANCY_ACTION,
  type VacancyListItem,
} from './types';

interface ActionChange extends RowRef {
  status: RowAction;
  comment?: string;
}

/** The one dialog open over the table, if any: a move that asks first, or Add tag. */
type OpenDialog = { kind: DialogAction; row: RowRef } | { kind: 'tag'; row: VacancyListItem };

/**
 * A table of vacancy rows — /vacancies' and /inbox's: the server's list, paged, and the
 * row writes (a status move, optimistic and toasted; Decline, Save for later and Apply
 * behind their dialogs). `filters` are the page's own, keyed under `queryKeys.vacancies`.
 */
export function useVacancyRows(
  filters: readonly unknown[],
  fetchPage: (cursor: number | undefined) => Promise<VacancyPage>,
) {
  // The filters are part of the key, so a different filter is a different list. The
  // writes go through the prefix (see `useRowMutation`), which reaches /vacancies' and
  // /inbox's entries alike.
  //
  // Not visible while a new filter's page loads: `keepPreviousData` shows the old result
  // frozen, so a write lands in the cache, not on screen, until the new page arrives.
  const { savingIds, rowErrors, rowMutation } = useRowMutation<VacancyListItem>(
    queryKeys.vacancies(),
  );

  // The server filters and sorts; `useInfiniteList` keeps the previous rows on screen
  // while a new key loads, so the table does not blank on a filter change.
  const { query, items, total, loadMore } = useInfiniteList(
    queryKeys.vacancies(...filters),
    fetchPage,
  );
  const loading = query.isPending;
  const loadError = query.error ? query.error.message : null;

  const [dialog, setDialog] = useState<OpenDialog | null>(null);

  const actionMutation = useMutation({
    ...rowMutation({
      mutationFn: ({ id, status, comment }: ActionChange) =>
        updateVacancyStatus(id, status, comment),
      patch: (item, { status }) => ({ ...item, status }),
      invalidates: staleAfter.statusWrite,
    }),
    onSuccess: (_, change) => toastMoved(change.status, change),
  });

  function requestActionChange(id: number, status: RowAction) {
    const item = items.find((i) => i.id === id);
    // Every status write is an event on the server, so picking the status a row
    // already has must not send one. An applied row's status moves on /applications
    // only (the table disables its controls too).
    if (!item || item.status === status || isPipelineStatus(item.status)) return;
    // Declining/applying are a bit more consequential, so confirm first instead of
    // saving straight away like the other actions; saving for later asks why.
    if (isDialogAction(status)) {
      setDialog({ kind: status, row: { id, company: item.company, title: item.title } });
      return;
    }
    actionMutation.mutate({ id, company: item.company, title: item.title, status });
  }

  function confirmDecline() {
    if (dialog?.kind !== VACANCY_ACTION.DECLINED) return;
    actionMutation.mutate({ ...dialog.row, status: dialog.kind });
    setDialog(null);
  }

  function confirmSave(comment: string | undefined) {
    if (dialog?.kind !== VACANCY_ACTION.SAVED_FOR_LATER) return;
    actionMutation.mutate({ ...dialog.row, status: dialog.kind, comment });
    setDialog(null);
  }

  // Applying records the application (the dialog's salary / tailored-resume / cover-letter /
  // comment) and moves the vacancy to APPLIED in the same transaction — so this path
  // does not call updateVacancyStatus.
  const applyMutation = useMutation({
    ...rowMutation({
      mutationFn: ({ id, details }: RowRef & { details: ApplyDetails }) =>
        recordApplication(id, details),
      patch: (item) => ({ ...item, status: VACANCY_ACTION.APPLIED }),
      invalidates: staleAfter.statusWrite,
    }),
    // Here, not at the call site: the dialog unmounts the moment it is confirmed, so a
    // `toast.success` next to `mutate()` would announce success before the server
    // answered — even when the answer is a 422.
    onSuccess: (_, applied) => toastDone('Application submitted!', applied),
  });

  function confirmApply(details: ApplyDetails) {
    if (dialog?.kind !== VACANCY_ACTION.APPLIED) return;
    applyMutation.mutate({ ...dialog.row, details });
    setDialog(null);
  }

  // A row write too, so it disables the row's status controls: two optimistic writes to one
  // row could undo each other on a rollback.
  const tagMutation = useMutation(
    rowMutation({
      mutationFn: writeVacancyTags,
      patch: withTagWrite,
      invalidates: staleAfter.tagWrite,
    }),
  );

  function confirmAddTag(tag: TagRef) {
    if (dialog?.kind !== 'tag') return;
    tagMutation.mutate({ id: dialog.row.id, add: tag });
    setDialog(null);
  }

  return {
    loading,
    loadError,
    total,
    items,
    loadMore,
    savingIds,
    rowErrors,
    dialog,
    requestActionChange,
    requestAddTag: (row: VacancyListItem) => setDialog({ kind: 'tag', row }),
    removeTag: (id: number, tag: TagRef) => tagMutation.mutate({ id, remove: tag }),
    confirmAddTag,
    confirmDecline,
    confirmSave,
    confirmApply,
    cancelDialog: () => setDialog(null),
  };
}
