import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SkeletonCard, SkeletonList } from './SkeletonCard';

describe('SkeletonCard', () => {
  it('is decoration: hidden, with its real title over the body', () => {
    const { container } = render(<SkeletonCard title="Details">the body</SkeletonCard>);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect(container).toHaveTextContent('Detailsthe body');
    expect(screen.queryByRole('heading')).toBeNull();
  });
});

describe('SkeletonList', () => {
  it('draws its rows as decoration, beside one loading text', () => {
    const { container } = render(<SkeletonList rows={3} actions={2} />);
    expect(screen.getAllByTestId('skeleton-row')).toHaveLength(3);
    expect(screen.queryByRole('list')).toBeNull();
    expect(container).toHaveTextContent(/^Loading…$/);
  });
});
