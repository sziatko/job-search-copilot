import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it } from 'vitest';
import { Modal } from './Modal';

function Host() {
  const [n, setN] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setN(n + 1)}>
        rerender {n}
      </button>
      {/* An inline onClose: a new function on every render of Host. */}
      <Modal onClose={() => setN(-1)}>
        <input aria-label="field" />
        <button type="button" onClick={() => setN(n + 1)}>
          bump
        </button>
      </Modal>
    </>
  );
}

function Openable() {
  const [open, setOpen] = useState(false);
  const returnFocus = useRef<HTMLElement>(null);
  const other = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        opener
      </button>
      <button type="button" ref={other}>
        other
      </button>
      {open && (
        <Modal onClose={() => setOpen(false)} returnFocus={returnFocus}>
          <button
            type="button"
            onClick={() => {
              returnFocus.current = other.current;
              setOpen(false);
            }}
          >
            close elsewhere
          </button>
        </Modal>
      )}
    </>
  );
}

describe('Modal', () => {
  it('renders in document.body, outside the element that renders it', () => {
    render(
      <div data-testid="wrapper">
        <Modal onClose={() => {}}>content</Modal>
      </div>,
    );
    const dialog = screen.getByRole('dialog');
    expect(document.body).toContainElement(dialog);
    expect(screen.getByTestId('wrapper')).not.toContainElement(dialog);
  });

  it('keeps focus on the field across a parent re-render', async () => {
    const user = userEvent.setup();
    render(<Host />);
    const field = screen.getByLabelText('field');
    await user.click(field);
    expect(field).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'bump' }));
    // The click focused "bump"; Host re-rendered, and focus must not jump back to the opener.
    expect(screen.getByRole('button', { name: 'bump' })).toHaveFocus();
    await user.click(field);
    await user.keyboard('x');
    expect(field).toHaveFocus();
    expect(field).toHaveValue('x');
  });

  it('returns focus to the opener, or to returnFocus once it is set', async () => {
    const user = userEvent.setup();
    render(<Openable />);

    await user.click(screen.getByRole('button', { name: 'opener' }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'opener' })).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'opener' }));
    await user.click(screen.getByRole('button', { name: 'close elsewhere' }));
    expect(screen.getByRole('button', { name: 'other' })).toHaveFocus();
  });

  it('keeps Tab inside when the first field is a radio group: its one stop is the checked radio', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">outside</button>
        <Modal onClose={() => {}}>
          <input type="radio" name="period" aria-label="any" />
          <input type="radio" name="period" aria-label="week" defaultChecked />
          <button type="button">apply</button>
        </Modal>
      </>,
    );
    const week = screen.getByRole('radio', { name: 'week' });
    act(() => week.focus());

    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'apply' })).toHaveFocus();
    await user.tab();
    expect(week).toHaveFocus();
  });

  it('keeps Shift+Tab inside when the focus is on the dialog itself, as it is on open', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">outside</button>
        <Modal onClose={() => {}}>
          <button type="button">first</button>
          <button type="button">last</button>
        </Modal>
      </>,
    );
    expect(screen.getByRole('dialog')).toHaveFocus();

    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'last' })).toHaveFocus();
  });

  it('keeps Tab inside when a tabindex -1 button is first or last: Tab skips it', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">outside</button>
        <Modal onClose={() => {}}>
          <button type="button" tabIndex={-1}>
            skipped first
          </button>
          <button type="button">first</button>
          <button type="button">last</button>
          <button type="button" tabIndex={-1}>
            skipped last
          </button>
        </Modal>
      </>,
    );
    const first = screen.getByRole('button', { name: 'first' });
    const last = screen.getByRole('button', { name: 'last' });
    act(() => first.focus());

    await user.tab({ shift: true });
    expect(last).toHaveFocus();
    await user.tab();
    expect(first).toHaveFocus();
  });
});
