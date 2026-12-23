import type { ReactNode } from 'react';

/** The class of a `LinkRow`'s title link: the link is stretched over the whole row, and the
 * row draws the focus ring. */
export const rowLinkClass =
  'block truncate text-body font-bold text-ink no-underline after:absolute after:inset-0 focus-visible:outline-none';

/** A list row that opens a page: the whole row is the one link (give it `rowLinkClass`),
 * with a hover background, a focus ring inside the row and a `›` at the end. */
export function LinkRow({ children }: { children: ReactNode }) {
  return (
    <li className="relative flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0 hover:bg-surface-alt has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-accent-soft-border">
      {children}
      <span aria-hidden="true" className="flex-none text-ink-faint">
        ›
      </span>
    </li>
  );
}
