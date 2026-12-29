import { useState } from 'react';
import { ApplicationStatusSelect } from '@/components/applications/ApplicationStatusSelect';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Select, type SelectOption } from '@/components/ui/Select';
import { ApplyDialog } from '@/components/vacancies/ApplyDialog';
import { SaveForLaterDialog } from '@/components/vacancies/SaveForLaterDialog';
import { actionsFor } from '@/components/vacancies/VacancyTable';
import { isPipelineStatus } from '@/lib/applications/types';
import { STATUS_LABELS, STATUS_TAGS } from '@/lib/vacancies/constants';
import {
  type DialogAction,
  isDialogAction,
  ROW_ACTION,
  type RowAction,
  VACANCY_ACTION,
  type VacancyDetail,
} from '@/lib/vacancies/types';
import type { useVacancyPage } from './useVacancyPage';

const TRIAGE_OPTIONS = Object.values(VACANCY_ACTION).map((value) => ({
  value,
  label: STATUS_LABELS[value],
}));

/**
 * Before APPLIED, the /vacancies actions — Applied records the application through its
 * dialog, Declined confirms first, Saved for later asks for an optional comment; from
 * APPLIED on, the /applications pipeline select. NEW and FILTERED_OUT come before
 * triage: their select offers what the row buttons do (`actionsFor`), under the status
 * itself — and FILTERED_OUT's every /vacancies action, where an /inbox row has only the
 * ones that overrule the analyzer's SKIP.
 */
export function StatusControl({
  vacancy,
  page,
}: {
  vacancy: VacancyDetail;
  page: ReturnType<typeof useVacancyPage>;
}) {
  const [pending, setPending] = useState<DialogAction | null>(null);
  const { status } = vacancy;

  if (isPipelineStatus(status)) {
    return (
      <ApplicationStatusSelect
        value={status}
        disabled={page.statusSaving}
        onChange={page.movePipeline}
      />
    );
  }

  function change(next: RowAction) {
    if (isDialogAction(next)) setPending(next);
    else page.moveTriage(next);
  }

  // A /vacancies action is in TRIAGE_OPTIONS already: each is listed once.
  const rowOptions = [status, ...actionsFor(vacancy)]
    .filter((value) => !(value in VACANCY_ACTION))
    .map((value) => ({ value, label: STATUS_LABELS[value] }));
  const options: readonly SelectOption<RowAction>[] =
    status === ROW_ACTION.NEW ? rowOptions : [...rowOptions, ...TRIAGE_OPTIONS];

  return (
    <>
      <Select
        label="Status"
        value={status}
        options={options}
        tone={STATUS_TAGS[status].tone}
        disabled={page.statusSaving}
        onChange={change}
      />
      {pending === VACANCY_ACTION.APPLIED && (
        <ApplyDialog
          company={vacancy.company}
          title={vacancy.title}
          onCancel={() => setPending(null)}
          onConfirm={(details) => {
            page.apply(details);
            setPending(null);
          }}
        />
      )}
      {pending === VACANCY_ACTION.DECLINED && (
        <ConfirmDialog
          title="Decline this vacancy?"
          description={`${vacancy.title} — ${vacancy.company}`}
          confirmLabel="Decline"
          onCancel={() => setPending(null)}
          onConfirm={() => {
            page.moveTriage(VACANCY_ACTION.DECLINED);
            setPending(null);
          }}
        />
      )}
      {pending === VACANCY_ACTION.SAVED_FOR_LATER && (
        <SaveForLaterDialog
          company={vacancy.company}
          title={vacancy.title}
          onCancel={() => setPending(null)}
          onConfirm={(comment) => {
            page.moveTriage(VACANCY_ACTION.SAVED_FOR_LATER, comment);
            setPending(null);
          }}
        />
      )}
    </>
  );
}
