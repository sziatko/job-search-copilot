import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { recordApplication } from '@/lib/applications/api';
import { type ApplyDetails, isPipelineStatus } from '@/lib/applications/types';
import { queryKeys, staleAfter } from '@/lib/queryKeys';
import { writeVacancyTags } from '@/lib/tags/api';
import { type TagRef, withTagWrite } from '@/lib/tags/types';
import { useInfiniteList } from '@/lib/useInfiniteList';
import { useRowMutation } from '@/lib/useRowMutation';
import { updateVacancyStatus, type VacancyPage } from './api';
import { toastMoved } from './constants';
import { type RowAction, VACANCY_ACTION, type VacancyListItem } from './types';

interface PendingVacancy {
  id: number;
  company: string;
  title: string;
}

/** The row's title and company ride along for the toast: the write answers 204. */
interface ActionChange extends PendingVacancy {
  status: RowAction;
  comment?: string;
}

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

  const [pendingDecline, setPendingDecline] = useState<PendingVacancy | null>(null);
  const [pendingSave, setPendingSave] = useState<PendingVacancy | null>(null);
  const [pendingApply, setPendingApply] = useState<PendingVacancy | null>(null);
  const [pendingTag, setPendingTag] = useState<VacancyListItem | null>(null);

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
    if (status === VACANCY_ACTION.DECLINED) {
      setPendingDecline({ id, company: item.company, title: item.title });
      return;
    }
    if (status === VACANCY_ACTION.SAVED_FOR_LATER) {
      setPendingSave({ id, company: item.company, title: item.title });
      return;
    }
    if (status === VACANCY_ACTION.APPLIED) {
      setPendingApply({ id, company: item.company, title: item.title });
      return;
    }
    actionMutation.mutate({ id, company: item.company, title: item.title, status });
  }

  function confirmDecline() {
    if (!pendingDecline) return;
    actionMutation.mutate({ ...pendingDecline, status: VACANCY_ACTION.DECLINED });
    setPendingDecline(null);
  }

  function confirmSave(comment: string | undefined) {
    if (!pendingSave) return;
    actionMutation.mutate({ ...pendingSave, status: VACANCY_ACTION.SAVED_FOR_LATER, comment });
    setPendingSave(null);
  }

  // Applying records the application (the dialog's salary / tailored-resume / cover-letter /
  // comment) and moves the vacancy to APPLIED in the same transaction — so this path
  // does not call updateVacancyStatus.
  const applyMutation = useMutation({
    ...rowMutation({
      mutationFn: ({ id, details }: { id: number; details: ApplyDetails }) =>
        recordApplication({
          vacancyId: id,
          salaryInApplication: details.salary || undefined,
          usedTailoredResume: details.usedTailoredResume,
          sentCoverLetter: details.sentCoverLetter,
          comment: details.comment || undefined,
        }),
      patch: (item) => ({ ...item, status: VACANCY_ACTION.APPLIED }),
      invalidates: staleAfter.statusWrite,
    }),
    // Here, not at the call site: the dialog unmounts the moment it is confirmed, so a
    // `toast.success` next to `mutate()` would announce success before the server
    // answered — even when the answer is a 422.
    onSuccess: () => toast.success('Application submitted!'),
  });

  function confirmApply(details: ApplyDetails) {
    if (!pendingApply) return;
    applyMutation.mutate({ id: pendingApply.id, details });
    setPendingApply(null);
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
    if (!pendingTag) return;
    tagMutation.mutate({ id: pendingTag.id, add: tag });
    setPendingTag(null);
  }

  return {
    loading,
    loadError,
    total,
    items,
    loadMore,
    savingIds,
    rowErrors,
    pendingDecline,
    pendingSave,
    pendingApply,
    pendingTag,
    requestActionChange,
    requestAddTag: setPendingTag,
    removeTag: (id: number, tag: TagRef) => tagMutation.mutate({ id, remove: tag }),
    confirmAddTag,
    confirmDecline,
    confirmSave,
    confirmApply,
    cancelDecline: () => setPendingDecline(null),
    cancelSave: () => setPendingSave(null),
    cancelApply: () => setPendingApply(null),
    cancelAddTag: () => setPendingTag(null),
  };
}
