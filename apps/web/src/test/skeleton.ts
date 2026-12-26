import { screen, within } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * The table under the header `column`, caught while its rows load: busy, the
 * "Loading…" a screen reader hears, and three skeleton rows with one cell per header
 * column, each with a bar in it, and `icons` icon squares in the row — so a table that
 * gains a column but not in its skeleton fails here.
 */
export async function expectSkeletonTable(
  column: string,
  icons: number,
  scope: Pick<typeof screen, 'findByRole'> = screen,
) {
  const header = await scope.findByRole('columnheader', { name: column });
  const table = header.closest('table') as HTMLElement;
  expect(table).toHaveAttribute('aria-busy', 'true');
  expect(within(table).getByText('Loading…')).toBeInTheDocument();
  const [, ...rows] = within(table).getAllByRole('row') as HTMLTableRowElement[];
  expect(rows).toHaveLength(3);
  const [firstRow] = rows;
  expect(firstRow.cells).toHaveLength(within(table).getAllByRole('columnheader').length);
  for (const cell of firstRow.cells) {
    expect(within(cell).queryAllByTestId('skeleton-bar')).not.toHaveLength(0);
  }
  const squares = within(firstRow)
    .queryAllByTestId('skeleton-icons')
    .flatMap((group) => within(group).getAllByTestId('skeleton-bar'));
  expect(squares).toHaveLength(icons);
  return table;
}

/** A whole page caught while it loads: busy, with the "Loading…" a screen reader
 * hears in place of its content. */
export async function expectSkeletonPage() {
  // A hidden part of the placeholder may hold a loading text of its own.
  const [loading, ...others] = (await screen.findAllByText('Loading…')).filter(
    (text) => !text.closest('[aria-hidden="true"]'),
  );
  expect(others).toHaveLength(0);
  const page = loading.closest('[aria-busy="true"]') as HTMLElement;
  expect(page).not.toBeNull();
  return page;
}

/** The page once everything on it loaded: nothing busy, nothing loading. */
export function expectLoadedPage() {
  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
}

/** The same table once its rows arrived: `text` in it, the skeleton gone. */
export async function expectLoadedTable(table: HTMLElement, text: string) {
  expect(await within(table).findByText(text)).toBeInTheDocument();
  expect(table).toHaveAttribute('aria-busy', 'false');
  expect(within(table).queryByText('Loading…')).not.toBeInTheDocument();
}
