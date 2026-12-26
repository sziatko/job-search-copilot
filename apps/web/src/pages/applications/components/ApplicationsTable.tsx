import { ApplicationStatusSelect } from '@/components/applications/ApplicationStatusSelect';
import { IconEdit } from '@/components/icons';
import { Button } from '@/components/ui/Button';
import { DetailsLink } from '@/components/ui/DetailsLink';
import { ScorePill } from '@/components/ui/ScorePill';
import { type Column, Table, type TableSort } from '@/components/ui/Table';
import {
  AddTagButton,
  ApplyFlagsCell,
  CommentSkeleton,
  CompanyHistoryButton,
  DateCell,
  IconsSkeleton,
  LineSkeleton,
  PillSkeleton,
  RoleMeta,
  RoleTitle,
  RowError,
  TagSkeleton,
} from '@/components/ui/TableCells';
import { Tip } from '@/components/ui/Tip';
import { CopyVacancyButton } from '@/components/vacancies/CopyVacancyButton';
import { VacancyTags } from '@/components/vacancies/VacancyTags';
import { daysSinceLastMove } from '@/lib/applications/constants';
import {
  APPLICATION_SORT,
  type ApplicationListItem,
  type ApplicationSort,
  type ApplicationStatus,
} from '@/lib/applications/types';
import { date } from '@/lib/dates';
import type { TagRef } from '@/lib/tags/types';
import { MergedComment } from './MergedComment';

/** The rows of /applications. Role and Comment have no width: the two split what the
 * others leave. */
export function ApplicationsTable({
  loading,
  items,
  savingIds,
  rowErrors,
  onStatusChange,
  onEdit,
  onShowCompanyHistory,
  onAddTag,
  onRemoveTag,
  onEndReached,
  filterKey,
  sort,
}: {
  loading: boolean;
  items: ApplicationListItem[];
  savingIds: Set<number>;
  rowErrors: Map<number, string>;
  onStatusChange: (item: ApplicationListItem, status: ApplicationStatus) => void;
  onEdit: (item: ApplicationListItem) => void;
  onShowCompanyHistory: (company: string, vacancyId: number) => void;
  onAddTag: (item: ApplicationListItem) => void;
  onRemoveTag: (id: number, tag: TagRef) => void;
  onEndReached?: () => void;
  /** The page's filters and order: a change scrolls the box back to the top. */
  filterKey: string;
  sort: TableSort<ApplicationSort>;
}) {
  const columns: Column<ApplicationListItem, ApplicationSort>[] = [
    {
      header: 'Date',
      // By the last move — the `upd:` line, not the applied date above it.
      sort: { desc: APPLICATION_SORT.newest, asc: APPLICATION_SORT.oldest },
      width: 140, // "upd: 01 Dec 2026" on one line (the cell does not wrap)
      skeleton: (
        <>
          <LineSkeleton width="w-20" />
          <div className="mt-px">
            <LineSkeleton width="w-24" height="h-4" />
          </div>
        </>
      ),
      cell: (item) => (
        <DateCell
          date={item.appliedAt ? date(item.appliedAt) : '—'}
          quietDays={item.timedOut ? daysSinceLastMove(item) : undefined}
          // Same stamp the hourglass reads; shown only once the row has actually
          // moved, or it would just repeat the date above.
          updated={item.statusChangedAt !== item.appliedAt ? date(item.statusChangedAt) : undefined}
        />
      ),
    },
    {
      header: 'Role',
      skeleton: (
        <>
          <LineSkeleton width="w-3/5" height="h-5" />
          <LineSkeleton width="w-2/5" height="h-5" />
        </>
      ),
      cell: (item) => (
        <>
          <RoleTitle title={item.title} href={item.applyUrl} />
          <RoleMeta company={item.company} id={item.id}>
            <CompanyHistoryButton
              company={item.company}
              matchCount={item.companyMatchCount}
              onClick={() => onShowCompanyHistory(item.company, item.id)}
            />
            <AddTagButton saving={savingIds.has(item.id)} onClick={() => onAddTag(item)} />
          </RoleMeta>
          <VacancyTags
            tags={item.tags}
            dense
            edit={{
              saving: savingIds.has(item.id),
              onRemove: (tag) => onRemoveTag(item.id, tag),
            }}
          />
        </>
      ),
    },
    {
      header: 'Score',
      sort: { desc: APPLICATION_SORT.highestScore, asc: APPLICATION_SORT.lowestScore },
      width: 90,
      cell: (item) => <ScorePill score={item.matchScore} />,
      skeleton: <PillSkeleton />,
    },
    {
      header: 'Salary',
      width: 120,
      skeleton: <LineSkeleton width="w-16" />,
      cell: (item) => (
        <div className="font-mono text-small tabular-nums">{item.salaryInApplication ?? '—'}</div>
      ),
    },
    {
      header: 'CV / CL',
      width: 96, // room for the header on one line, whatever the font renders it at
      cell: (item) => (
        <ApplyFlagsCell resume={item.usedTailoredResume} letter={item.sentCoverLetter} />
      ),
      skeleton: <LineSkeleton width="w-10" />,
    },
    {
      header: 'Comment',
      cell: (item) => <MergedComment comments={item.comments} />,
      skeleton: <CommentSkeleton />,
    },
    {
      header: 'Action',
      width: 136,
      skeleton: <IconsSkeleton count={3} />,
      // Icons, labelled by their `Tip`s — the /vacancies Action column's
      // pattern. Edit waits while the row saves.
      cell: (item) => (
        <div className="flex items-center gap-2">
          <CopyVacancyButton
            id={item.id}
            company={item.company}
            title={item.title}
            applyUrl={item.applyUrl}
          />
          <Button
            variant="icon"
            aria-label={`Edit ${item.title} at ${item.company}`}
            disabled={savingIds.has(item.id)}
            onClick={() => onEdit(item)}
          >
            <IconEdit />
            <Tip>Edit</Tip>
          </Button>
          <DetailsLink id={item.id} />
        </div>
      ),
    },
    {
      header: 'Status',
      // The lifecycle from its start.
      sort: { desc: APPLICATION_SORT.statusDesc, asc: APPLICATION_SORT.statusAsc, first: 'asc' },
      width: 190,
      skeleton: <TagSkeleton />,
      cell: (item) => (
        <>
          <ApplicationStatusSelect
            label={`Status of ${item.title} at ${item.company}`}
            value={item.status}
            disabled={savingIds.has(item.id)}
            onChange={(status) => onStatusChange(item, status)}
          />
          <RowError>{rowErrors.get(item.id)}</RowError>
        </>
      ),
    },
  ];

  return (
    <Table
      label="Applications"
      columns={columns}
      sort={sort}
      items={items}
      loading={loading}
      minWidth={1210}
      virtual={{ onEndReached, resetKey: filterKey }}
    />
  );
}
