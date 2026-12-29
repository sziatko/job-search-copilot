import { IconCross } from '../icons';
import { CHIP_REMOVE, tagClass } from './Tag';

/** A filter in use, above its table: its text opens the filters, its × removes it. In a place too
 * narrow for the text, it ends with `…` and the whole of it is the `title`. The × shows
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
  children: string;
}) {
  return (
    <span
      className={`group ${tagClass(false)} rounded-sm border-button-border bg-button text-ink max-w-full`}
    >
      <button
        type="button"
        title={children}
        onClick={onOpen}
        className="min-w-0 cursor-pointer truncate font-medium hover:underline"
      >
        {children}
      </button>
      <button
        type="button"
        aria-label={removeLabel}
        onClick={onRemove}
        className={`${CHIP_REMOVE} opacity-0 transition-opacity group-hover:opacity-100 group-has-focus-visible:opacity-100 pointer-coarse:opacity-100`}
      >
        <IconCross />
      </button>
    </span>
  );
}
