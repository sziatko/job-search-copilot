import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState } from 'react';
import { expect, it } from 'vitest';
import type { FilterSet, Filters } from '@/lib/filters';
import { buildHandlers } from '@/test/msw/handlers';
import { mswServer } from '@/test/msw/server';
import { FilterBar } from './FilterBar';

const SET: FilterSet<'NEW'> = { analysis: true };

function Host() {
  const [filters, setFilters] = useState<Filters<'NEW'>>({
    status: [],
    recommendation: ['APPLY'],
    minScore: 70,
    added: 'today',
    tag: [],
  });
  return (
    <FilterBar
      set={SET}
      filters={filters}
      sort={{ current: 'newest', initial: 'newest' }}
      sorts={['newest']}
      onChange={setFilters}
    />
  );
}

// StrictMode runs the modal's effect twice, so a target left from the last close would get focus.
it('returns focus to the chip that opened the modal, after an Apply that dropped another', async () => {
  mswServer.use(...buildHandlers([]));
  const user = userEvent.setup();
  render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient()}>
        <Host />
      </QueryClientProvider>
    </StrictMode>,
  );

  await user.click(screen.getByRole('button', { name: /^Recommendation: / }));
  const dialog = within(screen.getByRole('dialog', { name: 'Filters' }));
  await user.click(dialog.getByRole('checkbox', { checked: true }));
  await user.click(dialog.getByRole('button', { name: 'Apply' }));
  expect(screen.getByRole('button', { name: /^Score: / })).toHaveFocus();

  const added = screen.getByRole('button', { name: /^Added: / });
  await user.click(added);
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(added).toHaveFocus();
});
