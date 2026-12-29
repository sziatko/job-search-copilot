import { IconBan, IconClock, IconCross, IconFilter } from '@/components/icons';
import { Tag } from '@/components/ui/Tag';
import { STATUS_TAGS } from '@/lib/vacancies/constants';
import type { VacancyStatus } from '@/lib/vacancies/types';

/** An icon for the statuses that a colour alone does not tell apart: the one on the button
 * that sets it, where there is a button. */
const ICONS: Partial<Record<VacancyStatus, typeof IconBan>> = {
  DECLINED: IconCross,
  UNAVAILABLE: IconBan,
  FILTERED_OUT: IconFilter,
  AWAITING: IconClock,
};

/** A vacancy's status as a table cell shows it. */
export function StatusTag({ status }: { status: VacancyStatus }) {
  const { text, tone } = STATUS_TAGS[status];
  const Icon = ICONS[status];
  return (
    <Tag tone={tone} className="gap-1 [&_svg]:size-3">
      {Icon && <Icon />}
      {text}
    </Tag>
  );
}
