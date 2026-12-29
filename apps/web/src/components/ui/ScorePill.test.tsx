import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ScorePill } from './ScorePill';

describe('ScorePill', () => {
  it('shows a percentage, or a dash with no score yet', () => {
    const { container, rerender } = render(<ScorePill score={81} />);
    expect(screen.getByText('81%')).toBeInTheDocument();
    rerender(<ScorePill score={null} />);
    expect(container).toHaveTextContent(/^—$/);
  });

  it.each([
    [70, 'text-green-line'],
    [69, 'text-amber-line'],
    [55, 'text-amber-line'],
    [54, 'text-ink-muted'],
  ] as const)('a score of %i is %s', (score, color) => {
    render(<ScorePill score={score} />);
    expect(screen.getByText(`${score}%`)).toHaveClass(color);
  });
});
