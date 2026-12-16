import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { expect } from 'vitest';

/** The chips above the table, in order. */
export function filterChipTexts(): (string | null)[] {
  const list = screen.queryByRole('list', { name: 'Filters in use' });
  if (!list) return [];
  return within(list)
    .getAllByRole('listitem')
    .map((chip) => chip.textContent);
}

/** The button that opens the filters: the number a narrow screen shows is in its name, as jsdom
 * loads no CSS. */
export const FILTERS_BUTTON = /^Filters( \(\d+\))?$/;

/** Opens the filters by their button; the queries of the dialog. */
export async function openFilters(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: FILTERS_BUTTON }));
  return within(await screen.findByRole('dialog', { name: 'Filters' }));
}

/** Filters by exactly these statuses; none is every status of the page. */
export async function applyStatuses(user: UserEvent, labels: string[]) {
  const modal = await openFilters(user);
  const status = within(modal.getByRole('group', { name: 'Status' }));
  for (const box of status.getAllByRole<HTMLInputElement>('checkbox')) {
    const label = box.parentElement?.textContent ?? '';
    if (box.checked !== labels.includes(label)) await user.click(box);
  }
  await user.click(modal.getByRole('button', { name: 'Apply' }));
  await waitFor(() => {
    const chip = filterChipTexts().find((text) => text?.startsWith('Status: '));
    expect(chip).toBe(labels.length > 0 ? `Status: ${labels.join(', ')}` : undefined);
  });
}
