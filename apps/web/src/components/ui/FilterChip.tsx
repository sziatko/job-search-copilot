import type { ReactNode } from 'react';
import { IconCross } from '../icons';
import { tagClass } from './Tag';

/** A filter in use, above its table: its text opens the filters, its × removes it. The × shows
 * on hover, on keyboard focus and where nothing hovers; its place is always kept. */
export function FilterChip({
  onOpen,
  onRemove,
  removeLabel,
  children,
}: {
  onOpen: () => void;
  onRemove: () => void;
  removeLabel: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`group ${tagClass(false)} border-transparent bg-border-strong text-ink max-w-full gap-1`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 cursor-pointer text-left whitespace-normal wrap-anywhere hover:underline"
      >
        {children}
      </button>
      <button
        type="button"
        aria-label={removeLabel}
        onClick={onRemove}
        className="flex-none cursor-pointer opacity-0 transition-opacity group-hover:opacity-100 group-has-focus-visible:opacity-100 hover:opacity-70 pointer-coarse:opacity-100 [&_svg]:size-3"
      >
        <IconCross />
      </button>
    </span>
  );
}
