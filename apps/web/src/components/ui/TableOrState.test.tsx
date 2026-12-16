import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TableOrState } from './TableOrState';

describe('TableOrState', () => {
  it.each([
    { error: null, empty: null, shown: 'the table' },
    { error: null, empty: 'Nothing here.', shown: 'Nothing here.' },
    { error: 'Failed.', empty: 'Nothing here.', shown: 'Failed.' },
  ])('shows "$shown" alone', ({ error, empty, shown }) => {
    const { container } = render(
      <TableOrState error={error} empty={empty}>
        the table
      </TableOrState>,
    );
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(container).toHaveTextContent(new RegExp(`^${shown}$`));
  });
});
