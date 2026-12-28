import { Link } from '@tanstack/react-router';
import { EmptyState } from '@/components/ui/EmptyState';
import { LinkRow, rowLinkClass } from '@/components/ui/LinkRow';
import { TONE } from '@/components/ui/tone';
import type { VacancyListItem } from '@/lib/vacancies/types';

/** The top of the triage queue, each row a way to its vacancy page. */
export function ReviewQueue({ items }: { items: VacancyListItem[] }) {
  if (items.length === 0) {
    return <EmptyState>Everything is triaged. Nice.</EmptyState>;
  }

  return (
    <ul className="flex flex-col" aria-label="Needs your review">
      {items.map((item) => (
        <LinkRow key={item.id}>
          <div
            className={`min-w-10 flex-none rounded-md border px-2 py-1 text-center tabular-nums text-small font-semibold ${TONE.good}`}
          >
            {item.matchScore === null ? '—' : `${item.matchScore}%`}
          </div>
          <div className="min-w-0 flex-1">
            <Link to="/vacancies/$id" params={{ id: String(item.id) }} className={rowLinkClass}>
              {item.title}
            </Link>
            <div className="mt-px truncate text-caption text-ink-muted">
              {item.company} <span className="text-ink-faint">#{item.id}</span>
            </div>
          </div>
        </LinkRow>
      ))}
    </ul>
  );
}
