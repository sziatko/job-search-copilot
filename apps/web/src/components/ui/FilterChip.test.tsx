import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FilterChip } from './FilterChip';

describe('FilterChip', () => {
  it('opens by its text and removes by its ×, each its own button', async () => {
    const onOpen = vi.fn();
    const onRemove = vi.fn();
    render(
      <FilterChip onOpen={onOpen} onRemove={onRemove} removeLabel="Remove filter Score">
        Score: from 70
      </FilterChip>,
    );

    // The whole text, for when the chip is cut.
    expect(screen.getByTitle('Score: from 70')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Score: from 70' }));
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onRemove).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Remove filter Score' }));
    expect(onRemove).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledOnce();
  });
});
