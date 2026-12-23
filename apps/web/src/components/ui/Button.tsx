import type { ComponentProps, ReactNode } from 'react';

const TEXT = 'rounded-md border px-4 py-2 text-body';
// One rule in two places: IconTextButton's PHONE_ICON_LOOK copies this and `icon`'s hover.
const ICON =
  'relative inline-flex size-7.5 items-center justify-center rounded-md border border-border-strong bg-surface text-ink-muted disabled:opacity-50 [&_svg]:size-3.5';

/**
 * The looks a button comes in. `text-bg` on a filled one is an inversion: --color-accent
 * is dark in the light theme and light in the dark one, so a fixed white or black label
 * would fail contrast in one of them. An icon button is labelled by its `Tip` (and
 * `aria-label` where the bubble is not the name), which it is the positioning box for.
 */
const VARIANTS = {
  secondary: `${TEXT} border-border-strong bg-surface text-ink hover:bg-surface-alt`,
  primary: `${TEXT} border-transparent bg-accent text-bg hover:bg-accent-ink`,
  danger: `${TEXT} border-transparent bg-bad text-bg hover:bg-bad-ink`,
  /** Text only, for a toggle inside other text ("Show more"). */
  ghost: 'pt-1 text-small text-accent',
  icon: `${ICON} hover:border-accent-soft-border hover:bg-accent-soft hover:text-accent-ink`,
  /** Keeps the red on hover: turning accent would read as harmless on the one
   * control in a row that is not. */
  iconDanger: `${ICON} hover:border-bad-soft-border hover:bg-bad-soft hover:text-bad-ink`,
} as const;

export type ButtonVariant = keyof typeof VARIANTS;

/** The classes of a button's look, for a link that has to look like one. */
export function buttonClass(variant: ButtonVariant = 'secondary', className = '') {
  return `cursor-pointer font-bold ${VARIANTS[variant]} ${className}`;
}

/** A `<button>`, `type="button"` unless told otherwise — a bare one inside a form
 * would submit it. */
export function Button({
  variant,
  className,
  type = 'button',
  ...props
}: ComponentProps<'button'> & { variant?: ButtonVariant }) {
  return <button type={type} className={buttonClass(variant, className)} {...props} />;
}

// One rule in two places: this is ICON and `icon`'s hover, behind `narrow:`. Tailwind finds
// only class names written out in full, so it cannot be built from them.
const PHONE_ICON_LOOK =
  'narrow:size-7.5 narrow:justify-center narrow:p-0 narrow:text-ink-muted narrow:hover:border-accent-soft-border narrow:hover:bg-accent-soft narrow:hover:text-accent-ink';

/**
 * A button that is the `secondary` look with an icon before its word on a desktop, and the
 * `icon` look (30 × 30) on a phone. One element: the word is `narrow:sr-only`, so it names
 * the button at every width. It is named by its word, so it takes no `Tip`.
 * `iconOnDesktop` false: the icon shows on a phone only.
 */
export function IconTextButton({
  icon,
  label,
  iconOnDesktop = true,
  type = 'button',
  ...props
}: { icon: ReactNode; label: string; iconOnDesktop?: boolean } & Omit<
  ComponentProps<'button'>,
  'children' | 'className'
>) {
  return (
    <button
      type={type}
      className={buttonClass(
        'secondary',
        `relative inline-flex items-center gap-2 [&_svg]:size-3.5 ${PHONE_ICON_LOOK}`,
      )}
      {...props}
    >
      <span aria-hidden="true" className={iconOnDesktop ? 'contents' : 'hidden narrow:contents'}>
        {icon}
      </span>
      <span className="narrow:sr-only">{label}</span>
    </button>
  );
}
