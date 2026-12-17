import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FormEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Checkbox, Input, Label, Textarea } from './Field';

describe('Field', () => {
  it('names an input and a textarea by their labels', () => {
    render(
      <>
        <Label htmlFor="rate">Salary / rate</Label>
        <Input id="rate" />
        <Label htmlFor="note">Comment</Label>
        <Textarea id="note" />
      </>,
    );
    expect(screen.getByRole('textbox', { name: 'Salary / rate' }).tagName).toBe('INPUT');
    expect(screen.getByRole('textbox', { name: 'Comment' }).tagName).toBe('TEXTAREA');
  });

  it('wraps a checkbox in its label, so the text toggles it', async () => {
    const user = userEvent.setup();
    render(<Checkbox label="Used a tailored resume" />);

    await user.click(screen.getByText('Used a tailored resume'));
    expect(screen.getByRole('checkbox', { name: 'Used a tailored resume' })).toBeChecked();
  });

  it('is a radio when asked, and can be disabled', () => {
    render(
      <>
        <Checkbox type="radio" name="scope" label="All" />
        <Checkbox label="Hide Filtered out" disabled />
      </>,
    );
    expect(screen.getByRole('radio', { name: 'All' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Hide Filtered out' })).toBeDisabled();
  });

  describe('Textarea keys', () => {
    function renderInForm() {
      const onSubmit = vi.fn((e: FormEvent) => e.preventDefault());
      render(
        <form onSubmit={onSubmit}>
          <Textarea aria-label="Comment" />
        </form>,
      );
      return onSubmit;
    }

    it('submits its form once on Enter, adding no line', async () => {
      const user = userEvent.setup();
      const onSubmit = renderInForm();

      await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'one{Enter}');
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveValue('one');
    });

    it('breaks the line on Shift+Enter, submitting nothing', async () => {
      const user = userEvent.setup();
      const onSubmit = renderInForm();

      await user.type(
        screen.getByRole('textbox', { name: 'Comment' }),
        'one{Shift>}{Enter}{/Shift}two',
      );
      expect(onSubmit).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveValue('one\ntwo');
    });

    it('breaks the line on Enter when it has no form', async () => {
      const user = userEvent.setup();
      render(<Textarea aria-label="Comment" />);

      await user.type(screen.getByRole('textbox', { name: 'Comment' }), 'one{Enter}two');
      expect(screen.getByRole('textbox', { name: 'Comment' })).toHaveValue('one\ntwo');
    });
  });
});
