import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { VACANCY_ACTION } from '@/lib/vacancies/types';
import type { useVacancyRows } from '@/lib/vacancies/useVacancyRows';
import { AddTagModal } from './AddTagModal';
import { ApplyDialog } from './ApplyDialog';
import { SaveForLaterDialog } from './SaveForLaterDialog';

/** The dialog behind a `VacancyTable`'s buttons, if `useVacancyRows` has one open.
 * Beside the table, not in a row: a virtualized row unmounts once it scrolls away. */
export function VacancyRowDialogs({ rows }: { rows: ReturnType<typeof useVacancyRows> }) {
  const { dialog, cancelDialog } = rows;

  return (
    <>
      {dialog?.kind === VACANCY_ACTION.DECLINED && (
        <ConfirmDialog
          title="Decline this vacancy?"
          description={`${dialog.row.title} — ${dialog.row.company}. This vacancy will disappear from the list.`}
          confirmLabel="Yes, decline"
          onCancel={cancelDialog}
          onConfirm={rows.confirmDecline}
        />
      )}

      {dialog?.kind === VACANCY_ACTION.SAVED_FOR_LATER && (
        <SaveForLaterDialog
          company={dialog.row.company}
          title={dialog.row.title}
          onCancel={cancelDialog}
          onConfirm={rows.confirmSave}
        />
      )}

      {dialog?.kind === VACANCY_ACTION.APPLIED && (
        <ApplyDialog
          company={dialog.row.company}
          title={dialog.row.title}
          onCancel={cancelDialog}
          // No toast here: the dialog unmounts on confirm, so a success announced from
          // this line would come before the server answered. The mutation's
          // `onSuccess` reports it.
          onConfirm={rows.confirmApply}
        />
      )}

      {dialog?.kind === 'tag' && (
        <AddTagModal assigned={dialog.row.tags} onAdd={rows.confirmAddTag} onClose={cancelDialog} />
      )}
    </>
  );
}
