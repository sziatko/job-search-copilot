import type { useVacancyRows } from '@/lib/vacancies/useVacancyRows';
import { AddTagModal } from './AddTagModal';
import { ApplyDialog } from './ApplyDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { SaveForLaterDialog } from './SaveForLaterDialog';

/** The dialogs behind a `VacancyTable`'s buttons: one per pending write of `useVacancyRows`.
 * Beside the table, not in a row: a virtualized row unmounts once it scrolls away. */
export function VacancyRowDialogs({ rows }: { rows: ReturnType<typeof useVacancyRows> }) {
  const { pendingDecline, pendingSave, pendingApply, pendingTag } = rows;

  return (
    <>
      {pendingDecline && (
        <ConfirmDialog
          title="Decline this vacancy?"
          description={`${pendingDecline.title} — ${pendingDecline.company}. This vacancy will disappear from the list.`}
          confirmLabel="Yes, decline"
          onCancel={rows.cancelDecline}
          onConfirm={rows.confirmDecline}
        />
      )}

      {pendingSave && (
        <SaveForLaterDialog
          company={pendingSave.company}
          title={pendingSave.title}
          onCancel={rows.cancelSave}
          onConfirm={rows.confirmSave}
        />
      )}

      {pendingApply && (
        <ApplyDialog
          company={pendingApply.company}
          title={pendingApply.title}
          onCancel={rows.cancelApply}
          // No toast here: the dialog unmounts on confirm, so a success announced from
          // this line would come before the server answered. The mutation's
          // `onSuccess` reports it.
          onConfirm={rows.confirmApply}
        />
      )}

      {pendingTag && (
        <AddTagModal
          assigned={pendingTag.tags}
          onAdd={rows.confirmAddTag}
          onClose={rows.cancelAddTag}
        />
      )}
    </>
  );
}
