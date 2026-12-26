import type { ReactNode } from 'react';
import { Card, CardHead, CardTitle } from './Card';
import { Skeleton } from './Skeleton';

/** A bar standing in a line of text, in place of a word or a number: the line keeps its
 * own height. `className` is the bar's width in the line, `bar` its height. */
export function InlineSkeleton({ className, bar }: { className: string; bar: string }) {
  return (
    <span className={`inline-block align-middle ${className}`}>
      <Skeleton className={bar} />
    </span>
  );
}

/** A card whose content is still loading: its real title, `sub` beside it, and the
 * placeholder of its body. Decoration only — the page around it carries `aria-busy` and
 * the `sr-only` text a screen reader hears. */
export function SkeletonCard({
  title,
  sub,
  className,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card aria-hidden className={className}>
      <CardHead>
        <CardTitle>{title}</CardTitle>
        {sub}
      </CardHead>
      {children}
    </Card>
  );
}

/** A card's list while it loads: `rows` rows, each a line of text and `actions` buttons,
 * and the "Loading…" a screen reader hears. */
export function SkeletonList({ rows, actions }: { rows: number; actions: number }) {
  return (
    <>
      <span className="sr-only">Loading…</span>
      <ul aria-hidden className="flex flex-col gap-2">
        {Array.from({ length: rows }, (_, row) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders, never reordered
            key={row}
            className="flex items-center justify-between gap-3"
            data-testid="skeleton-row"
          >
            <Skeleton className="h-3 w-2/5" />
            <span className="flex flex-none gap-2">
              {Array.from({ length: actions }, (_, action) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders, never reordered
                <Skeleton key={action} className="h-9.5 w-18" />
              ))}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
