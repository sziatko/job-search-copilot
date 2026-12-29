import type { ComponentProps, KeyboardEvent, ReactNode } from 'react';
import { IconCheck } from '../icons';
import { CHIP_COLOR, type ChipColor, TONE, type Tone } from './tone';

const CONTROL =
  'w-full rounded-sm border border-border-field bg-transparent px-3 py-2 text-body text-ink focus:outline-2 focus:outline-offset-0 focus:outline-accent';

/** A form control's visible name, above it. */
export function Label({ htmlFor, children }: { htmlFor: string; children: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className="mb-2 block text-small font-semibold text-ink-soft">
      {children}
    </label>
  );
}

/** A one-line text field. */
export function Input(props: ComponentProps<'input'>) {
  return <input className={CONTROL} {...props} />;
}

function submitOnEnter(e: KeyboardEvent<HTMLTextAreaElement>) {
  const { form } = e.currentTarget;
  if (e.key !== 'Enter' || e.shiftKey || !form) return;
  e.preventDefault();
  form.requestSubmit();
}

/** A multi-line text field, resizable in height. In a form, Enter submits it and
 * Shift+Enter breaks the line; no `onKeyDown`, which would replace that. */
export function Textarea(props: Omit<ComponentProps<'textarea'>, 'onKeyDown'>) {
  return <textarea className={`${CONTROL} resize-y`} {...props} onKeyDown={submitOnEnter} />;
}

/** A checkbox — or a radio, by `type` — inside its own label. Dimmed when disabled. */
export function Checkbox({
  label,
  type = 'checkbox',
  ...props
}: Omit<ComponentProps<'input'>, 'type'> & { label: ReactNode; type?: 'checkbox' | 'radio' }) {
  return (
    <label className="flex items-center gap-2 text-body text-ink-soft has-disabled:opacity-50">
      <span className="relative flex flex-none">
        <input
          type={type}
          className={`peer size-4 appearance-none border border-border-field ${type === 'radio' ? 'rounded-full checked:border-5 checked:border-accent' : 'rounded-2xs checked:border-accent checked:bg-accent'}`}
          {...props}
        />
        {type === 'checkbox' && (
          <IconCheck className="pointer-events-none absolute inset-0 m-auto hidden size-3 text-bg peer-checked:block" />
        )}
      </span>
      {label}
    </label>
  );
}

/** A checkbox, or a radio, drawn as a button that stays pressed: a filter's option. Pressed, it
 * looks like what it picks: a status's `tone`, or the `color` of the user's own tag. The input
 * covers the label, unseen, so it takes the click and the focus. */
export function Toggle({
  label,
  tone,
  color,
  type = 'checkbox',
  ...props
}: Omit<ComponentProps<'input'>, 'type' | 'checked' | 'color'> & {
  label: string;
  type?: 'checkbox' | 'radio';
  checked: boolean;
} & ({ tone: Tone; color?: undefined } | { tone?: undefined; color: ChipColor })) {
  const shape = color ? 'rounded-full' : 'rounded-sm';
  // A grey tag's own look is close to an option not picked, so it is pressed as a neutral status is.
  const pressed =
    color && color !== 'grey'
      ? CHIP_COLOR[color]
      : `${TONE[color ? 'waiting' : tone]} bg-current/10`;
  const look = props.checked
    ? pressed
    : 'border-border-strong text-ink-muted not-has-disabled:hover:bg-hover';
  return (
    <label
      className={`relative max-w-full border px-3 py-1 text-small font-medium wrap-anywhere has-disabled:opacity-50 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent ${shape} ${look}`}
    >
      <input
        type={type}
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0 disabled:cursor-default"
        {...props}
      />
      {label}
    </label>
  );
}
