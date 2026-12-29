import type { HTMLAttributes } from 'react';
import { InlineSkeleton } from './SkeletonCard';
import { TONE_TEXT } from './tone';

/** A row of `KpiTile`s: a grid that fits as many as the width takes (two on a narrow
 * screen) — and, on the table pages, the `strip` of chips. `variant="chips"` gives the
 * chips' look on any page. */
export function KpiRow({
  variant,
  ...props
}: HTMLAttributes<HTMLDivElement> & { variant?: 'chips' }) {
  return (
    <div
      className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))] narrow:grid-cols-2 strip:flex strip:gap-2 strip:overflow-x-auto strip:px-4"
      data-chips={variant === 'chips' ? '' : undefined}
      {...props}
    />
  );
}

// The bottom line is always there, so selecting a tile does not move its number.
const BOX =
  'border-l border-b-2 first:border-l-0 narrow:odd:border-l-0 px-4 py-4 text-left strip:flex strip:flex-none strip:items-baseline strip:gap-2 strip:rounded-sm strip:border strip:px-3 strip:py-1';
const IDLE = 'border-border border-b-transparent strip:border-border-strong';
/** An accent line under the tile; a chip has the fill of a pressed `Tabs` button. */
const SELECTED = 'border-border border-b-accent strip:border-transparent strip:bg-accent-soft';

const LABEL = 'text-overline text-ink-muted';
const VALUE = 'mt-2 text-display strip:mt-0 strip:text-title strip:tracking-normal';
const NOTE = 'mt-1 text-caption text-ink-faint';

/**
 * A summary tile. It doubles as a quick filter, so it renders as a button when given
 * an onClick and has a `selected` state.
 */
export function KpiTile({
  label,
  value,
  note,
  tone,
  selected,
  onClick,
}: {
  label: string;
  value: number | string;
  note?: string;
  /** The value's colour, by what the number means — `warn` is the Timeout tile's,
   * between good and bad. A selected tile's is the accent. */
  tone?: keyof typeof TONE_TEXT;
  selected?: boolean;
  onClick?: () => void;
}) {
  const box = `${BOX} ${selected ? SELECTED : IDLE}`;

  const valueTone = selected ? 'accent' : tone;

  const body = (
    <>
      <div className={LABEL}>{label}</div>
      <div className={`${VALUE} ${valueTone ? TONE_TEXT[valueTone] : ''}`} data-testid="kpi-value">
        {value}
      </div>
      {note && <div className={`${NOTE} strip:hidden`}>{note}</div>}
    </>
  );

  if (!onClick) {
    return (
      <div className={box} data-testid="kpi-tile">
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      className={`${box} cursor-pointer transition-colors hover:bg-hover`}
      data-testid="kpi-tile"
      onClick={onClick}
      aria-pressed={!!selected}
      // Without this the name is the label and value run together ("Timeout1").
      aria-label={`${label}: ${value}`}
    >
      {body}
    </button>
  );
}

/** A tile while its number loads. A bar stands for the value, for a label not known yet,
 * and for a note not known yet (one with a number in it); `note={false}` is a tile with
 * no note line. Each is as high as its text. */
export function KpiTileSkeleton({ label, note }: { label?: string; note?: string | false }) {
  return (
    <div className={`${BOX} ${IDLE}`} data-testid="kpi-tile">
      <div className={LABEL}>{label ?? <InlineSkeleton className="w-16" bar="h-3" />}</div>
      <div className={VALUE}>
        <InlineSkeleton className="w-2/5 strip:w-6" bar="h-7 strip:h-4" />
      </div>
      {note !== false && (
        <div className={`${NOTE} strip:hidden`}>
          {note ?? <InlineSkeleton className="w-4/5" bar="h-3" />}
        </div>
      )}
    </div>
  );
}
