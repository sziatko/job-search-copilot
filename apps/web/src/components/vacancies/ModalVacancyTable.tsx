import { DetailsLink } from '@/components/ui/DetailsLink';
import { ScorePill } from '@/components/ui/ScorePill';
import { type Column, Table } from '@/components/ui/Table';
import {
  ApplyFlagsCell,
  DateCell,
  IconsSkeleton,
  LineSkeleton,
  PillSkeleton,
  RoleMeta,
  RoleTitle,
  TagSkeleton,
} from '@/components/ui/TableCells';
import { Tag } from '@/components/ui/Tag';
import { daysSinceLastMove } from '@/lib/applications/constants';
import { shortDate } from '@/lib/dates';
import { vacancyWord } from '@/lib/vacancies/constants';
import type { VacancyListItem } from '@/lib/vacancies/types';
import { CopyVacancyButton } from './CopyVacancyButton';
import { StatusTag } from './StatusTag';
import { VacancyTags } from './VacancyTags';

/** A modal's subtitle over one capped page: `total` is the server's count of the
 * matches, not the size of the page it sent. */
export function countLine(shown: number, total: number) {
  return shown < total
    ? `Showing ${shown} of ${total} vacancies, newest first`
    : `${total} ${vacancyWord(total)}, newest first`;
}

/** The width of a modal that holds this table — wide enough for its seven columns. */
export const MODAL_TABLE_WIDTH = 'max-w-6xl';

/**
 * The vacancy rows of a modal — the company modal's and the search modal's: date (with
 * /applications' ⏳), vacancy, score, status, salary, CV / CL, Copy / Details (in a new
 * tab: a modal's context would be lost to an in-place navigation).
 */
export function ModalVacancyTable({
  items,
  loading,
  currentId,
}: {
  items: readonly VacancyListItem[];
  loading: boolean;
  /** The row to mark Current and scroll to — the one whose button opened the modal. */
  currentId?: number;
}) {
  // The table sizes its columns by their content, so the bars' widths are fixed ones.
  const columns: Column<VacancyListItem>[] = [
    {
      header: 'Date',
      skeleton: <LineSkeleton width="w-20" />,
      cell: (item) => (
        <DateCell
          date={shortDate(item.createdAt)}
          quietDays={item.application?.timedOut ? daysSinceLastMove(item) : undefined}
        />
      ),
    },
    {
      header: 'Vacancy',
      skeleton: (
        <>
          <LineSkeleton width="w-50" height="h-5" />
          <LineSkeleton width="w-32" />
        </>
      ),
      cell: (item) => (
        <>
          <RoleTitle title={item.title} href={item.applyUrl} />
          {/* Which of these rows is the one you clicked — a sibling can carry another
              spelling of the company. */}
          {item.id === currentId && (
            <Tag tone="accent" dense className="ml-2 align-middle">
              Current
            </Tag>
          )}
          <RoleMeta company={item.company} id={item.id} />
          <VacancyTags tags={item.tags} dense />
        </>
      ),
    },
    // No analysis, no score — as on /vacancies.
    {
      header: 'Score',
      cell: (item) => <ScorePill score={item.hasAnalysis ? item.matchScore : null} />,
      skeleton: <PillSkeleton />,
    },
    {
      header: 'Status',
      cell: (item) => <StatusTag status={item.status} />,
      skeleton: <TagSkeleton />,
    },
    // /applications' Salary column; a row not in the pipeline has none.
    {
      header: 'Salary',
      skeleton: <LineSkeleton width="w-16" />,
      cell: (item) => (
        <div className="font-mono text-small tabular-nums">
          {item.application?.salaryInApplication ?? '—'}
        </div>
      ),
    },
    // /applications' CV / CL column; a row not in the pipeline has neither.
    {
      header: 'CV / CL',
      skeleton: <LineSkeleton width="w-10" />,
      cell: (item) => (
        <ApplyFlagsCell
          resume={item.application?.usedTailoredResume}
          letter={item.application?.sentCoverLetter}
        />
      ),
    },
    {
      header: 'Actions',
      skeleton: <IconsSkeleton count={2} />,
      cell: (item) => (
        <div className="flex gap-2">
          <CopyVacancyButton
            id={item.id}
            company={item.company}
            title={item.title}
            applyUrl={item.applyUrl}
          />
          <DetailsLink id={item.id} newTab />
        </div>
      ),
    },
  ];

  return (
    // A long list is longer than the viewport, and `body` is `overflow: hidden` behind
    // the dialog, so the table's box has to scroll. 60vh leaves the title and the Close
    // button on screen; no minimum width, which would burst the dialog's own.
    <Table
      columns={columns}
      items={items}
      loading={loading}
      minWidth={0}
      currentId={currentId}
      className="max-h-[60vh]"
    />
  );
}
