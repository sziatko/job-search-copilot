import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { KpiRow, KpiTile, KpiTileSkeleton } from './KpiTile';

describe('KpiRow', () => {
  it('variant="chips" marks the row for the chips\' look', () => {
    render(
      <>
        <KpiRow variant="chips" data-testid="chips" />
        <KpiRow data-testid="plain" />
      </>,
    );
    expect(screen.getByTestId('chips')).toHaveAttribute('data-chips');
    expect(screen.getByTestId('plain')).not.toHaveAttribute('data-chips');
  });
});

describe('KpiTileSkeleton', () => {
  it('shows the label and the note it has, and no value', () => {
    render(<KpiTileSkeleton label="Logged" note="postings seen" />);
    expect(screen.getByTestId('kpi-tile')).toHaveTextContent('Loggedpostings seen');
    expect(screen.queryByTestId('kpi-value')).toBeNull();
  });

  it('shows only the label while the note is not known', () => {
    render(<KpiTileSkeleton label="Interviews" />);
    expect(screen.getByTestId('kpi-tile').textContent).toBe('Interviews');
  });

  it('has a tile with no label and no note line', () => {
    render(<KpiTileSkeleton note={false} />);
    expect(screen.getByTestId('kpi-tile').textContent).toBe('');
  });
});

describe('KpiTile', () => {
  it('is inert without an onClick', () => {
    render(<KpiTile label="Logged" value={12} note="postings seen" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('kpi-value')).toHaveTextContent('12');
    expect(screen.getByText('postings seen')).toBeInTheDocument();
  });

  it('is a toggle named by its label and value when it filters', async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const { rerender } = render(
      <KpiTile label="Timeout" value={3} tone="warn" onClick={onClick} />,
    );

    const tile = screen.getByRole('button', { name: 'Timeout: 3' });
    expect(tile).toHaveAttribute('aria-pressed', 'false');
    await user.click(tile);
    expect(onClick).toHaveBeenCalledOnce();

    rerender(<KpiTile label="Timeout" value={3} tone="warn" selected onClick={onClick} />);
    expect(screen.getByRole('button', { name: 'Timeout: 3' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});
