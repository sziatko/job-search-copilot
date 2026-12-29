import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Select } from './Select';
import { TONE } from './tone';

describe('Select', () => {
  it("takes its value's tone, and keeps the options plain", () => {
    render(
      <Select
        label="Status"
        value="a"
        options={[{ value: 'a', label: 'Interview' }]}
        tone="interview"
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('combobox')).toHaveClass(...TONE.interview.split(' '));
    expect(screen.getByRole('option')).toHaveClass('text-ink');
  });
});
