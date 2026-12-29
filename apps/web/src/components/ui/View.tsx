import type { HTMLAttributes } from 'react';

// No padding on top: the top bar's own 16 px is the gap, the same as between two cards.
// On the sides every block adds its own `px-4`, and the two make the top bar's padding: text
// lines up with the page's title, while a table's lines and hover run wider.
const PAD = 'px-3 narrow:px-0';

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
