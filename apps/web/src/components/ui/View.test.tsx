import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { View } from './View';

describe('View', () => {
  it('is the main landmark, and marks a list page for the shell to fill', () => {
    const { rerender } = render(<View>body</View>);
    const page = screen.getByRole('main');
    expect(page).toHaveTextContent('body');
    expect(page).not.toHaveAttribute('data-view');

    rerender(<View fill>body</View>);
    expect(screen.getByRole('main')).toHaveAttribute('data-view', 'fill');
  });
});
