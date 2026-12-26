import { Link } from '@tanstack/react-router';
import { EmptyState } from '@/components/ui/EmptyState';
import { LinkRow, rowLinkClass } from '@/components/ui/LinkRow';
import { Meta } from '@/components/ui/Meta';
import { StatusTag } from '@/components/vacancies/StatusTag';
import { timeAgo } from '@/lib/dates';
import type { RecentMove } from '@/lib/stats/types';

/** The feed's height: 10 rows of 62 px (py-3 24 + body 20 + mt-px 1 + caption 16 +
 * border 1). A stacked screen sizes it to its rows. */
export const LIST_HEIGHT = 'h-155 stacked:h-auto';

/** The status changes of the last 48 hours, newest first. */
export function RecentActivity({ items }: { items: RecentMove[] }) {
  if (items.length === 0) {
    return (
      <div className={LIST_HEIGHT}>
        <EmptyState>No status changes in the last 48 hours.</EmptyState>
      </div>
    );
  }

  return (
    <ul
      className={`flex flex-col ${LIST_HEIGHT} stacked:max-h-155 overflow-y-auto rounded-b-xl`}
      aria-label="Recent activity"
    >
      {items.map((item) => (
        <LinkRow key={item.id}>
          <div className="min-w-0 flex-1">
            <Link
              to="/vacancies/$id"
              params={{ id: String(item.vacancyId) }}
              className={rowLinkClass}
            >
              {item.title}
            </Link>
            {/* On a phone the time shows only here: a long company is cut, never the time. */}
            <div className="mt-px flex text-caption text-ink-muted">
              <span className="min-w-0 truncate">
                {item.company} <span className="text-ink-faint">#{item.vacancyId}</span>
              </span>
              <span className="hidden flex-none whitespace-pre narrow:inline">{` · ${timeAgo(item.createdAt)}`}</span>
            </div>
          </div>
          <div className="w-28 flex-none">
            <StatusTag status={item.status} />
          </div>
          <Meta as="div" className="w-24 flex-none text-right narrow:hidden">
            {timeAgo(item.createdAt)}
          </Meta>
        </LinkRow>
      ))}
    </ul>
  );
}
