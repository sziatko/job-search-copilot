/** A tone is a hue with a meaning: good news, a caution, bad news, the accent, none, or a
 * stage of a vacancy. Each recipe below is one way to paint it from the colours in index.css. */

/** Text and, where there is a frame, its border, in one hue: a `Tag` (no frame), a `Select`, a
 * pressed `Toggle`. No fill: a table has many tags, and fills would draw the eye from the titles. */
export const TONE = {
  good: 'border-current/60 text-green-line',
  warn: 'border-amber-bright text-amber-line',
  bad: 'border-current/60 text-red-line',
  neutral: 'border-border-strong text-ink-muted',
  accent: 'border-current/60 text-accent',
  fresh: 'border-current/60 text-lime-line',
  /** Waits for the user's decision: the strongest of the neutral ones. */
  waiting: 'border-ink-muted text-ink',
  saved: 'border-current/60 text-blue-line',
  interview: 'border-current/60 text-violet-line',
  awaiting: 'border-current/60 text-orange-line',
  offer: 'border-current/60 text-pink-line',
  declined: 'border-current/60 text-brown-line',
  filtered: 'border-dashed border-border-strong text-ink-muted',
} as const;

export type Tone = keyof typeof TONE;

/** A borderless badge — fill and small text. */
export const TONE_FILL = {
  warn: 'bg-warn-soft text-warn-ink',
  neutral: 'bg-grey-soft text-grey-ink',
  accent: 'bg-accent-soft text-accent-ink',
} as const satisfies Partial<Record<Tone, string>>;

/** A number or a word in the hue (a KPI's value, large or as a strip's chip). */
export const TONE_TEXT = {
  good: 'text-good-ink',
  warn: 'text-warn',
  bad: 'text-bad-ink',
  accent: 'text-accent',
  interview: 'text-violet-ink',
  awaiting: 'text-orange-ink',
  offer: 'text-pink-ink',
} as const satisfies Partial<Record<Tone, string>>;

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
