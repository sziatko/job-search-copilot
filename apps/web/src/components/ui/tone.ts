/** A tone is a hue with a meaning: good news, a caution, bad news, the accent, none, or a
 * stage of a vacancy: `fresh`, `saved`, `interview`, `awaiting`, `offer`, and three outlines
 * with no fill for one that is over: `declined`, `closed`, `filtered`.
 * Each recipe below is one way to paint it from the colour steps in index.css. */

/** A tinted label — border, fill and small text: `Tag`, `Pill`. */
export const TONE = {
  good: 'border-transparent bg-good-soft text-good-ink',
  warn: 'border-transparent bg-warn-soft text-warn-ink',
  bad: 'border-transparent bg-bad-soft text-bad-ink',
  neutral: 'border-transparent bg-grey-soft text-grey-ink',
  accent: 'border-transparent bg-accent-soft text-accent-ink',
  saved: 'border-transparent bg-blue-soft text-blue-ink',
  interview: 'border-transparent bg-violet-soft text-violet-ink',
  offer: 'border-transparent bg-pink-soft text-pink-ink',
  fresh: 'border-transparent bg-lime-soft text-lime-ink',
  awaiting: 'border-transparent bg-orange-soft text-orange-ink',
  declined: 'border-red bg-transparent text-red-ink',
  closed: 'border-border-strong bg-transparent text-ink-muted',
  filtered: 'border-dashed border-border-strong bg-transparent text-ink-muted',
} as const;

export type Tone = keyof typeof TONE;

/** A borderless badge — fill and small text. */
export const TONE_FILL = {
  good: 'bg-good-soft text-good-ink',
  warn: 'bg-warn-soft text-warn-ink',
  bad: 'bg-bad-soft text-bad-ink',
  neutral: 'bg-grey-soft text-grey-ink',
  accent: 'bg-accent-soft text-accent-ink',
  saved: 'bg-blue-soft text-blue-ink',
  interview: 'bg-violet-soft text-violet-ink',
  offer: 'bg-pink-soft text-pink-ink',
  fresh: 'bg-lime-soft text-lime-ink',
  awaiting: 'bg-orange-soft text-orange-ink',
  declined: 'bg-surface-alt text-red-ink',
  closed: 'bg-surface-alt text-ink-muted',
  filtered: 'bg-surface-alt text-ink-muted',
} as const satisfies Record<Tone, string>;

/** A number or a word in the hue (a KPI's value, large or as a strip's chip). */
export const TONE_TEXT = {
  good: 'text-good-ink',
  warn: 'text-warn',
  bad: 'text-bad-ink',
  neutral: 'text-ink',
  accent: 'text-accent',
  saved: 'text-blue-ink',
  interview: 'text-violet-ink',
  offer: 'text-pink-ink',
  fresh: 'text-lime-ink',
  awaiting: 'text-orange-ink',
  declined: 'text-red-ink',
  closed: 'text-ink',
  filtered: 'text-ink',
} as const satisfies Record<Tone, string>;

/** A tinted label in a colour with no meaning of its own, for a label the user owns: `Chip`.
 * A status takes a `Tone`, so it cannot take one of these. */
export const CHIP_COLOR = {
  grey: 'border-transparent bg-grey-soft text-grey-ink',
  green: 'border-transparent bg-green-soft text-green-ink',
  amber: 'border-transparent bg-amber-soft text-amber-ink',
  red: 'border-transparent bg-red-soft text-red-ink',
  blue: 'border-transparent bg-blue-soft text-blue-ink',
  teal: 'border-transparent bg-teal-soft text-teal-ink',
  violet: 'border-transparent bg-violet-soft text-violet-ink',
  pink: 'border-transparent bg-pink-soft text-pink-ink',
  orange: 'border-transparent bg-orange-soft text-orange-ink',
  lime: 'border-transparent bg-lime-soft text-lime-ink',
} as const;

export type ChipColor = keyof typeof CHIP_COLOR;
