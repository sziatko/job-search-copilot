import type { HTMLAttributes } from 'react';
import { InlineSkeleton } from './SkeletonCard';
import { TONE_TEXT, type Tone } from './tone';

/** A row of `KpiTile`s: a grid that fits as many as the width takes (two on a narrow
 * screen) — and, on the table pages, the `strip` of chips. `variant="chips"` gives the
 * chips' look on any page. */
export function KpiRow({
  variant,
  ...props
}: HTMLAttributes<HTMLDivElement> & { variant?: 'chips' }) {
  return (
    <div
      className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-3 narrow:grid-cols-2 strip:flex strip:gap-2 strip:overflow-x-auto"
      data-chips={variant === 'chips' ? '' : undefined}
      {...props}
    />
  );
}

const BOX =
  'rounded-lg border px-4 py-4 text-left shadow-card strip:flex strip:flex-none strip:items-baseline strip:gap-2 strip:rounded-full strip:px-3 strip:py-1';

const LABEL = 'text-overline uppercase text-ink-muted';
const VALUE = 'mt-2 font-mono text-display font-semibold strip:mt-0 strip:text-title';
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
   * between good and bad. */
  tone?: Tone;
  selected?: boolean;
  onClick?: () => void;
}) {
  const box = `${BOX} ${selected ? 'border-accent-soft-border bg-accent-soft' : 'border-border bg-surface'}`;

  const body = (
    <>
      <div className={LABEL}>{label}</div>
      <div className={`${VALUE} ${tone ? TONE_TEXT[tone] : ''}`} data-testid="kpi-value">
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
      className={`${box} cursor-pointer transition-colors hover:border-border-strong`}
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
    <div className={`${BOX} border-border bg-surface`} data-testid="kpi-tile">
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
