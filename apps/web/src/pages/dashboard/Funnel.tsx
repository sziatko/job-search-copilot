import { Meta } from '@/components/ui/Meta';
import { Skeleton } from '@/components/ui/Skeleton';

/** Each stage's colour, by row (`--color-funnel-1…5` in index.css). */
const BAR = ['bg-funnel-1', 'bg-funnel-2', 'bg-funnel-3', 'bg-funnel-4', 'bg-funnel-5'];

/** The five stages' names, in the funnel's order. */
export const FUNNEL_LABELS = {
  logged: 'Logged',
  recommended: 'Recommended',
  applied: 'Applied',
  responded: 'Got a response',
  interview: 'Interview',
};

const LIST = 'flex flex-col gap-3 px-4 pt-2 pb-4';
const ROW = 'flex flex-wrap items-baseline gap-2';
const LABEL = 'whitespace-nowrap text-small font-bold text-ink-soft';
const BAR_BOX = 'order-1 h-7 basis-full';
const VALUE = 'font-mono text-body font-semibold';

export interface FunnelStep {
  label: string;
  value: number;
}

/** A stage against the one above it; the first is the baseline. */
function conversionLabel(step: FunnelStep, previous: FunnelStep | undefined): string {
  if (!previous) return 'baseline';
  if (previous.value === 0) return '—';
  return `${Math.round((step.value / previous.value) * 100)}% of ${previous.label.toLowerCase()}`;
}

/**
 * Five stages, each bar scaled against the first and each label against the one
 * above it. Each stage has its own colour (`BAR`).
 * Name · value · conversion, then the bar at the card's full width: on one line the
 * card (~330px at 1100 wide) left the bar nothing. When even the text line is too
 * wide, the conversion wraps under the name — never out of the card.
 */
export function Funnel({ steps }: { steps: FunnelStep[] }) {
  const baseline = steps[0]?.value ?? 0;

  return (
    <div className={LIST}>
      {steps.map((step, i) => {
        const width = baseline > 0 ? (step.value / baseline) * 100 : 0;
        const conversion = conversionLabel(step, steps[i - 1]);

        return (
          <div className={ROW} data-testid="funnel-row" key={step.label}>
            <div className={LABEL}>{step.label}</div>
            <div className={`${BAR_BOX} overflow-hidden rounded-sm bg-surface-sunken`}>
              <div
                className={`h-full min-w-[3%] rounded-sm ${BAR[i % BAR.length]}`}
                style={{ width: `${width}%` }}
              />
            </div>
            <div className={VALUE} data-testid="funnel-value">
              {step.value}
            </div>
            <Meta as="div" className="ml-auto whitespace-nowrap narrow:hidden">
              {conversion}
            </Meta>
          </div>
        );
      })}
    </div>
  );
}

/** The funnel while it loads: the stages' names, a bar for each number and bar. */
export function FunnelSkeleton() {
  return (
    <div className={LIST}>
      {Object.values(FUNNEL_LABELS).map((label) => (
        <div className={ROW} key={label}>
          <div className={LABEL}>{label}</div>
          <Skeleton className={BAR_BOX} />
          {/* The space keeps the number's line box, so the row is as high as a loaded one. */}
          <div className={`relative w-8 ${VALUE}`}>
            &nbsp;
            <Skeleton className="absolute inset-x-0 inset-y-1" />
          </div>
        </div>
      ))}
    </div>
  );
}
