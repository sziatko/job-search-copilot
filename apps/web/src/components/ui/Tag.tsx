import type { ReactNode } from 'react';
import { TONE, type Tone } from './tone';

/** A framed label's box, without its colour and corners: `Chip` is round, `FilterChip` has a
 * button's. `dense` is its size in a table row with many of them. */
export function tagClass(dense: boolean): string {
  return `inline-flex items-center whitespace-nowrap border px-2 ${dense ? 'py-0' : 'py-1'} font-sans text-caption font-semibold`;
}

/** The × of a chip: 24 px to hit, with margins that keep the chip's own height. */
export const CHIP_REMOVE =
  'flex size-6 -my-1 -mr-1 flex-none cursor-pointer items-center justify-center hover:opacity-70 [&_svg]:size-3';

/** A word-sized status label: a vacancy's status, the analyzer's recommendation. Only its
 * tone's colour, no frame. */
export function Tag({
  tone,
  dense = false,
  className = '',
  children,
}: {
  tone: Tone;
  dense?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap ${dense ? 'text-caption' : 'py-1 text-small'} font-semibold ${TONE[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
