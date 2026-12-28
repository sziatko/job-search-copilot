import { KpiRow, KpiTile, KpiTileSkeleton } from '@/components/ui/KpiTile';
import {
  APPLICATION_STATE_LABELS,
  APPLICATION_STATUS_LABELS,
  APPLICATION_STATUS_ORDER,
} from '@/lib/applications/constants';
import {
  APPLICATION_STATE,
  type ApplicationStatus,
  type ApplicationStatusFilter,
  applicationStatusSchema,
} from '@/lib/applications/types';
import { STATUS_TAGS } from '@/lib/vacancies/constants';

// Which tiles get a coloured value, in their status's tone.
const TONED: ApplicationStatus[] = ['OFFER', 'INTERVIEW', 'ACTION_NEEDED', 'APPLIED', 'REJECTED'];

// Always show these two; then any other status with a non-zero count, so an
// empty pipeline doesn't render a row of zeros.
const ALWAYS: ApplicationStatus[] = ['APPLIED', 'REJECTED'];

const TOTAL_LABEL = 'Total';

/** The tiles while `/stats` loads, in the page's order: every status but Offer. The three
 * that show only with a count have no label yet. */
export function ApplicationsKpisSkeleton() {
  const labels = [
    TOTAL_LABEL,
    APPLICATION_STATE_LABELS.ACTIVE,
    APPLICATION_STATE_LABELS.TIMEOUT,
    undefined,
    undefined,
    undefined,
    APPLICATION_STATUS_LABELS.APPLIED,
    APPLICATION_STATUS_LABELS.REJECTED,
  ];
  return (
    <div aria-busy="true">
      <span className="sr-only">Loading…</span>
      <div aria-hidden inert>
        <KpiRow>
          {labels.map((label, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, never reordered
            <KpiTileSkeleton key={i} label={label} note={false} />
          ))}
        </KpiRow>
      </div>
    </div>
  );
}

/**
 * The summary tiles above the /applications table, each one a quick filter: it sets the Status
 * filter to its own status and leaves the others alone. Total clears it.
 *
 * Total / Active / Timeout sit beside the status counts. The derived pair is what
 * the 30-day timeout rule surfaces, so dropping them would hide the only place a
 * stalled application is visible at a glance.
 */
export function ApplicationsKpis({
  stats,
  status: current,
  onStatusChange,
}: {
  stats: {
    total: number;
    byStatus: Record<ApplicationStatus, number>;
    active: number;
    timedOut: number;
  };
  /** The Status filter; a tile is pressed when it is exactly the tile's own. */
  status: readonly ApplicationStatusFilter[];
  onStatusChange: (status: ApplicationStatusFilter[]) => void;
}) {
  const shown = applicationStatusSchema.options
    .filter((status) => ALWAYS.includes(status) || (stats.byStatus[status] ?? 0) > 0)
    .sort((a, b) => APPLICATION_STATUS_ORDER[a] - APPLICATION_STATUS_ORDER[b]);

  const quickFilter = (status: ApplicationStatusFilter) => ({
    selected: current.length === 1 && current[0] === status,
    onClick: () => onStatusChange([status]),
  });

  return (
    <KpiRow>
      <KpiTile
        label={TOTAL_LABEL}
        value={stats.total}
        tone="accent"
        selected={current.length === 0}
        onClick={() => onStatusChange([])}
      />
      <KpiTile
        label={APPLICATION_STATE_LABELS.ACTIVE}
        value={stats.active}
        {...quickFilter(APPLICATION_STATE.ACTIVE)}
      />
      <KpiTile
        label={APPLICATION_STATE_LABELS.TIMEOUT}
        value={stats.timedOut}
        tone="warn"
        {...quickFilter(APPLICATION_STATE.TIMEOUT)}
      />
      {shown.map((status) => (
        <KpiTile
          key={status}
          label={APPLICATION_STATUS_LABELS[status]}
          value={stats.byStatus[status] ?? 0}
          tone={TONED.includes(status) ? STATUS_TAGS[status].tone : undefined}
          {...quickFilter(status)}
        />
      ))}
    </KpiRow>
  );
}
