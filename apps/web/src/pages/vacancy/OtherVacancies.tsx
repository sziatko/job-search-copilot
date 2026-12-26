import { DetailsLink } from '@/components/ui/DetailsLink';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScorePill } from '@/components/ui/ScorePill';
import { type Column, Table } from '@/components/ui/Table';
import {
  DateCell,
  IconsSkeleton,
  LineSkeleton,
  PillSkeleton,
  RoleMeta,
  RoleTitle,
  TagSkeleton,
} from '@/components/ui/TableCells';
import { StatusTag } from '@/components/vacancies/StatusTag';
import { date } from '@/lib/dates';
import type { VacancyListItem } from '@/lib/vacancies/types';

const COLUMNS: Column<VacancyListItem>[] = [
  {
    header: 'Added',
    width: 120,
    cell: (item) => <DateCell date={date(item.createdAt)} />,
    skeleton: <LineSkeleton width="w-20" />,
  },
  {
    header: 'Vacancy',
    cell: (item) => (
      <>
        <div className="flex items-center gap-2">
          <RoleTitle title={item.title} href={item.applyUrl} />
          <DetailsLink id={item.id} />
        </div>
        <RoleMeta company={item.company} id={item.id} />
      </>
    ),
    skeleton: (
      <>
        <div className="flex items-center gap-2">
          <LineSkeleton width="w-50" height="h-7.5" />
          <IconsSkeleton count={1} />
        </div>
        <LineSkeleton width="w-32" />
      </>
    ),
  },
  {
    header: 'Score',
    width: 90,
    cell: (item) => <ScorePill score={item.hasAnalysis ? item.matchScore : null} />,
    skeleton: <PillSkeleton />,
  },
  {
    header: 'Status',
    width: 150,
    cell: (item) => <StatusTag status={item.status} />,
    skeleton: <TagSkeleton />,
  },
];

/** The company's other vacancies (as core's SAME_COMPANY_STATUSES counts them). */
export function OtherVacancies({ items, pending }: { items: VacancyListItem[]; pending: boolean }) {
  if (!pending && items.length === 0) {
    return <EmptyState>No other vacancies</EmptyState>;
  }
  return <Table columns={COLUMNS} items={items} loading={pending} />;
}
