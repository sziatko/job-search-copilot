import type { HTMLAttributes } from 'react';
import { Skeleton } from './Skeleton';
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
      <div
        className={`mt-2 font-mono text-display font-semibold strip:mt-0 strip:text-title ${tone ? TONE_TEXT[tone] : ''}`}
        data-testid="kpi-value"
      >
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

/** A tile while its number loads: the label, a bar for the value, and the note — a bar
 * when there is none yet, as for a note with a number in it. Each as high as its text. */
export function KpiTileSkeleton({ label, note }: { label: string; note?: string }) {
  return (
    <div className={`${BOX} border-border bg-surface`} data-testid="kpi-tile">
      <div className={LABEL}>{label}</div>
      <div className="mt-2 flex h-9.5 items-center">
        <Skeleton className="h-7 w-2/5" />
      </div>
      {note ? (
        <div className={NOTE}>{note}</div>
      ) : (
        <div className="mt-1 flex h-4 items-center">
          <Skeleton className="h-3 w-4/5" />
        </div>
      )}
    </div>
  );
}
