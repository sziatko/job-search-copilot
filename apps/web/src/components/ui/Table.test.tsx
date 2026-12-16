import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { expectLoadedTable, expectSkeletonTable } from '@/test/skeleton';
import { type Column, Table } from './Table';

interface Row {
  id: number;
  name: string;
}

const COLUMNS: Column<Row>[] = [
  { header: 'Name', cell: (row) => row.name },
  { header: 'Id', width: 90, cell: (row) => `#${row.id}` },
];
const ROWS: Row[] = [
  { id: 1, name: 'Northwind' },
  { id: 2, name: 'Fabrikam' },
];

type Order = 'newest' | 'oldest' | 'statusAsc' | 'statusDesc';
const SORTED: Column<Row, Order>[] = [
  { header: 'Added', sort: { desc: 'newest', asc: 'oldest' }, cell: (row) => row.id },
  {
    header: 'Status',
    sort: { desc: 'statusDesc', asc: 'statusAsc', first: 'asc' },
    cell: (row) => row.name,
  },
  { header: 'Action', cell: () => null },
];

/** A page around the table: it holds the order its URL would, the default as absent. */
function SortedPage({ onChange }: { onChange: (next: Order | undefined) => void }) {
  const [order, setOrder] = useState<Order>();
  const sort = {
    current: order ?? 'newest',
    initial: 'newest' as const,
    onChange: (next: Order | undefined) => {
      onChange(next);
      setOrder(next);
    },
  };
  return <Table columns={SORTED} items={ROWS} loading={false} sort={sort} />;
}

describe('Table', () => {
  it('cycles a column: its first side, the reverse, then the default', async () => {
    const onChange = vi.fn();
    render(<SortedPage onChange={onChange} />);
    const user = userEvent.setup();
    const header = (name: string) => screen.getByRole('columnheader', { name });
    const order = () => ['Added', 'Status'].map((name) => header(name).getAttribute('aria-sort'));
    const click = (name: string) => user.click(screen.getByRole('button', { name }));
    expect(order()).toEqual(['descending', null]);

    await click('Status');
    expect(order()).toEqual([null, 'ascending']);
    await click('Status');
    expect(order()).toEqual([null, 'descending']);
    await click('Status');
    expect(order()).toEqual(['descending', null]);

    // The default column is already on its first side.
    await click('Added');
    expect(order()).toEqual(['ascending', null]);
    await click('Added');
    expect(order()).toEqual(['descending', null]);

    // Back on the default by its own column, not by a third click.
    await click('Status');
    await click('Added');
    expect(onChange.mock.calls.map(([next]) => next)).toEqual([
      'statusAsc',
      'statusDesc',
      undefined,
      'oldest',
      undefined,
      'statusAsc',
      undefined,
    ]);
  });

  it('sorts from the keyboard, and gives a column without a sort no button', async () => {
    const onChange = vi.fn();
    render(<SortedPage onChange={onChange} />);
    const user = userEvent.setup();

    await user.tab();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Status' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith('statusAsc');
    expect(screen.getByRole('button', { name: 'Status' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Action' })).not.toBeInTheDocument();
  });

  it('renders a header per column and a cell per column in each row', () => {
    render(<Table columns={COLUMNS} items={ROWS} loading={false} />);

    expect(screen.getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['Name', 'Id']);
    const [, first, second] = screen.getAllByRole('row');
    expect(
      within(first)
        .getAllByRole('cell')
        .map((td) => td.textContent),
    ).toEqual(['Northwind', '#1']);
    expect(second).toHaveTextContent('Fabrikam#2');
  });

  it('shows skeleton rows under the real header while it loads, then the rows', async () => {
    const { rerender } = render(<Table columns={COLUMNS} items={[]} loading />);
    const table = await expectSkeletonTable('Name');

    rerender(<Table columns={COLUMNS} items={ROWS} loading={false} />);
    await expectLoadedTable(table, 'Northwind');
  });

  it('shows `empty` in place of rows, and not while it loads', () => {
    const { rerender } = render(
      <Table columns={COLUMNS} items={[]} loading empty="Nothing here." />,
    );
    expect(screen.queryByText('Nothing here.')).toBeNull();

    rerender(<Table columns={COLUMNS} items={[]} loading={false} empty="Nothing here." />);
    expect(screen.getByRole('cell', { name: 'Nothing here.' })).toHaveAttribute('colspan', '2');
  });

  it('names its box when given a label', () => {
    render(<Table label="Companies" columns={COLUMNS} items={ROWS} loading={false} />);
    expect(screen.getByRole('region', { name: 'Companies' })).toContainElement(
      screen.getByRole('table'),
    );
  });

  it('marks the current row and scrolls it into view once', () => {
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { rerender } = render(
      <Table columns={COLUMNS} items={ROWS} loading={false} currentId={2} />,
    );
    rerender(<Table columns={COLUMNS} items={[...ROWS]} loading={false} currentId={2} />);

    expect(screen.getByRole('row', { current: true })).toHaveTextContent('Fabrikam');
    expect(scrollIntoView).toHaveBeenCalledOnce();
    scrollIntoView.mockRestore();
  });

  it('virtualized: renders the rows and asks for the next page at the end', () => {
    const onEndReached = vi.fn();
    render(
      <Table
        label="Companies"
        columns={COLUMNS}
        items={ROWS}
        loading={false}
        virtual={{ onEndReached, resetKey: 'ALL' }}
      />,
    );

    expect(screen.getByText('Fabrikam')).toBeInTheDocument();
    expect(onEndReached).toHaveBeenCalled();
  });
});
