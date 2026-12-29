import type { ReactNode } from 'react';

/** A list page's frame, with no line or fill of its own (/vacancies, /applications, /inbox): it fills the view down to the
 * window's bottom, `toolbar` on top — no head, the page's title is the shell's — and
 * `children` (the list, a virtualized `Table` taking what is left) under it. */
export function ListFrame({ toolbar, children }: { toolbar: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <div className="@container flex items-center gap-2 px-4 narrow:flex-wrap pt-3 pb-2">
        {toolbar}
      </div>
      {children}
    </div>
  );
}

/** The toolbar's count. `total` is the server's count of the matches; the loaded rows
 * catch up with it as the table scrolls. */
export function ListCount({ shown, total }: { shown: number; total: number }) {
  return (
    <span className="whitespace-nowrap text-small text-ink-muted">
      Showing {shown} of {total}
    </span>
  );
}
