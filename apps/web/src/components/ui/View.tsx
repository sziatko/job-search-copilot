import type { HTMLAttributes } from 'react';

// No padding on top: the top bar's own 16 px is the gap, the same as between two cards.
const PAD = 'px-7 narrow:px-4';

/**
 * A page's body, under the topbar, and its `main` landmark: a page renders one.
 * `fill` is a list page's: a flex column that runs to the window's bottom, so
 * `ListFrame`'s card and `Table`'s box can fill it and the page itself does not
 * scroll (RootLayout's column reads `data-view` for the height).
 */
export function View({ fill, ...props }: HTMLAttributes<HTMLElement> & { fill?: boolean }) {
  return fill ? (
    <main data-view="fill" className={`${PAD} flex flex-1 flex-col pb-6 narrow:pb-4`} {...props} />
  ) : (
    <main className={`${PAD} pb-14 narrow:pb-11`} {...props} />
  );
}
