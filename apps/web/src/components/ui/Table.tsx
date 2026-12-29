import { type ReactNode, useRef } from 'react';
import { BEHIND_GLOW, Glow } from '../Glow';
import { IconSort } from '../icons';
import { useVirtualRows } from '../useVirtualRows';

/** The two orders a column's header switches between. `desc` is the side with the most
 * first (the newest, the highest score, APPLY), whatever the database calls it. */
export interface ColumnSort<S extends string> {
  desc: S;
  asc: S;
  /** The first click's side, when it is not `desc`. */
  first?: 'asc';
}

/** The order a table is in. */
export interface TableSort<S extends string> {
  current: S;
  /** The page's default, where a column's third click returns. */
  initial: S;
  /** `undefined` is the default: it stays out of the page's URL. */
  onChange: (next: S | undefined) => void;
}

/** One column: its header, its width, and what its cell shows for a row. `S` is the
 * table's sort values, for a table that sorts. */
export interface Column<T, S extends string = never> {
  header: string;
  /** Makes the header a button; the table then takes a `sort`. */
  sort?: ColumnSort<S>;
  /** In px, the cell's 32px of padding included. Authoritative in a virtualized table
   * (fixed layout: content wraps rather than widening it), a hint otherwise. The
   * columns without one split what the others leave. */
  width?: number;
  cell: (item: T) => ReactNode;
  /** What stands in the cell while the first page loads: bars in the shape of `cell`'s
   * content and no higher, so a placeholder row is as high as a loaded one. */
  skeleton: ReactNode;
}

/** The rows a table shows while its first page loads. */
const SKELETON_ROWS = 3;

/** A click on a column: its first side, its other side, then the page's default. */
function nextSort<S extends string>(
  { desc, asc, first }: ColumnSort<S>,
  { current, initial }: TableSort<S>,
): S | undefined {
  const [once, twice] = first === 'asc' ? [asc, desc] : [desc, asc];
  if (current === twice) return undefined;
  const next = current === once ? twice : once;
  return next === initial ? undefined : next;
}

const CELL = 'border-b border-border px-4 py-3 align-top text-body';
// The rows scroll under the header, so it paints what is behind it: the page with its glow, or a
// dialog.
const HEAD = `${BEHIND_GLOW} z-10`;
// `shadow-header`, not a bottom border: index.css says why. A header stays on one line:
// it is the column's minimum width, and in a fixed layout `width` must leave it room.
const HEADER = 'px-4 py-2 text-left text-overline text-ink-faint shadow-header whitespace-nowrap';
// A list page's box: it runs to the window's bottom (its frame fills the view — see
// `View`'s `fill`), 320px at the least. `contain-size` keeps the rows out of its intrinsic
// height, so the frame sizes to that floor rather than to every loaded row. The stable
// gutter keeps the columns from widening by a scrollbar when a filter leaves too few
// rows to scroll.
// overscroll-contain: a list scrolled to its end does not hand the swipe on to the
// window (the phone's bounce, pull-to-refresh).
const FILL = 'min-h-80 flex-1 contain-size overscroll-contain scrollbar-gutter-stable';

// `-my-2 py-2`: the button fills the header's height, a bigger target for a finger.
const SORT_BUTTON = 'group -my-2 flex cursor-pointer items-center gap-1 py-2 hover:text-ink-soft';
// Where nothing hovers, the icon is the only sign that a column sorts.
const SORT_HINT =
  'opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 pointer-coarse:opacity-100';

/** A column's header: its name, a button when the column sorts. */
function HeaderCell<T, S extends string>({
  column,
  sort,
  children,
}: {
  column: Column<T, S>;
  sort: TableSort<S> | undefined;
  children?: ReactNode;
}) {
  const { header, width, sort: sides } = column;
  if (!sides || !sort) {
    return (
      <th className={HEADER} style={{ width }}>
        {children}
        {header}
      </th>
    );
  }
  let direction: 'ascending' | 'descending' | undefined;
  if (sort.current === sides.desc) direction = 'descending';
  if (sort.current === sides.asc) direction = 'ascending';
  return (
    <th className={HEADER} style={{ width }} aria-sort={direction}>
      {children}
      <button
        type="button"
        onClick={() => sort.onChange(nextSort(sides, sort))}
        className={SORT_BUTTON}
      >
        {header}
        <IconSort
          direction={direction}
          className={`size-3 flex-none ${direction ? 'text-ink' : SORT_HINT}`}
        />
      </button>
    </th>
  );
}

/**
 * A list of rows under a sticky header: skeleton rows under the real header while the
 * first page loads, and — `virtual` — only the rows in and near the window in the DOM
 * (`useVirtualRows`), in a box that fills a list page's frame. An empty list is the caller's
 * to say (`TableOrState`).
 */
export function Table<T extends { id: number }, S extends string = never>({
  columns,
  sort,
  items,
  loading,
  label,
  minWidth = 760,
  virtual,
  currentId,
  className = '',
}: {
  columns: readonly Column<T, S>[];
  /** For columns with a `sort`. The server sorts: the rows show as they come. */
  sort?: TableSort<S>;
  items: readonly T[];
  /** The first page is on its way. `items` is empty until then, so `onEndReached`
   * cannot fire over the skeleton. */
  loading: boolean;
  /** Names the scroll box, a region a screen reader can jump to. */
  label?: string;
  /** In px: narrower than this, the box scrolls sideways rather than squeezing the
   * cells. */
  minWidth?: number;
  virtual?: {
    /** The next page, when the last loaded row enters the window (ADR-0030). */
    onEndReached?: () => void;
    /** The list's filter and order: a change scrolls the box back to the top. */
    resetKey: string;
  };
  /** The row to mark and scroll into view — the one whose button opened a dialog. */
  currentId?: number;
  /** For the box: a height cap. */
  className?: string;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const noBox = useRef(null);
  const { virtualItems, paddingTop, paddingBottom, measureElement } = useVirtualRows(
    // Not virtualized, the hook gets no box: its mount-time scroll to the top would
    // undo `scrollToCurrent` below.
    virtual ? boxRef : noBox,
    virtual ? items.length : 0,
    virtual?.onEndReached,
    virtual?.resetKey,
  );
  const rows = virtual
    ? virtualItems.map(({ index }) => ({ item: items[index], index }))
    : items.map((item, index) => ({ item, index }));

  // Once per mount, not on every render: a refetch re-renders the row, and pulling the
  // list back to it would undo the user's own scrolling.
  const scrolledToCurrent = useRef(false);
  const scrollToCurrent = (row: HTMLTableRowElement | null) => {
    if (!row || scrolledToCurrent.current) return;
    scrolledToCurrent.current = true;
    row.scrollIntoView({ block: 'nearest' });
  };
  // A virtual row is measured; otherwise only the current one needs its element.
  const rowRef = (current: boolean) => {
    if (virtual) return measureElement;
    if (current) return scrollToCurrent;
    return undefined;
  };

  const spacer = (height: number) =>
    height > 0 && (
      <tr aria-hidden>
        <td colSpan={columns.length} style={{ height }} />
      </tr>
    );

  const Box = label ? 'section' : 'div';
  return (
    <Box
      ref={boxRef}
      aria-label={label}
      className={`overflow-auto ${virtual ? FILL : ''} ${className}`}
    >
      <table
        className={`w-full border-collapse ${virtual ? 'table-fixed' : ''}`}
        style={{ minWidth }}
        aria-busy={loading}
      >
        <thead className={HEAD}>
          <tr>
            {columns.map((column, col) => (
              <HeaderCell key={column.header} column={column} sort={sort}>
                {/* A row holds only cells, so the row's glow lives in the first one. */}
                {col === 0 && <Glow />}
              </HeaderCell>
            ))}
          </tr>
        </thead>
        <tbody className="[&>tr:last-child>td]:border-b-0">
          {loading &&
            Array.from({ length: SKELETON_ROWS }, (_, row) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders, never reordered
              <tr key={row}>
                {columns.map((column, col) => (
                  <td key={column.header} className={CELL}>
                    {/* The bars are decoration; this is what a screen reader hears. */}
                    {row === 0 && col === 0 && <span className="sr-only">Loading…</span>}
                    {column.skeleton}
                  </td>
                ))}
              </tr>
            ))}
          {spacer(paddingTop)}
          {rows.map(({ item, index }) => {
            const current = item.id === currentId;
            return (
              <tr
                key={item.id}
                data-index={index}
                ref={rowRef(current)}
                aria-current={current || undefined}
                className={current ? 'bg-accent-soft/50' : 'hover:bg-hover'}
              >
                {columns.map((column) => (
                  <td key={column.header} className={CELL}>
                    {column.cell(item)}
                  </td>
                ))}
              </tr>
            );
          })}
          {spacer(paddingBottom)}
        </tbody>
      </table>
    </Box>
  );
}
