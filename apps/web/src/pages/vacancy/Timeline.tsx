import { IconCheck, IconCross } from '@/components/icons';
import { Meta } from '@/components/ui/Meta';
import { date } from '@/lib/dates';
import { STATUS_LABELS } from '@/lib/vacancies/constants';
import type { VacancyDetail, VacancyStatus } from '@/lib/vacancies/types';
import { CARD_TITLES } from './VacancySkeleton';

/** The statuses that end a vacancy: a bad one, and the good one. */
const CLOSED_BAD: readonly VacancyStatus[] = [
  'DECLINED',
  'UNAVAILABLE',
  'FILTERED_OUT',
  'REJECTED',
];
const CLOSED_GOOD: VacancyStatus = 'OFFER';

/** Whether a status closes the vacancy, and how. */
function closedAs(status: VacancyStatus): 'bad' | 'good' | 'open' {
  if (CLOSED_BAD.includes(status)) return 'bad';
  if (status === CLOSED_GOOD) return 'good';
  return 'open';
}

/** A step's dot and label: done (passed through), current (open, here now), or the
 * closing bad / good one. */
const NODE = {
  done: {
    dot: 'border-border-strong bg-surface-sunken text-ink-muted',
    label: 'font-semibold text-ink-muted',
  },
  current: {
    dot: 'border-accent bg-accent-soft text-accent-ink ring-3 ring-accent-soft',
    label: 'font-semibold text-ink',
  },
  bad: { dot: 'border-bad bg-bad-soft text-bad-ink', label: 'font-semibold text-ink' },
  good: { dot: 'border-good bg-good-soft text-good-ink', label: 'font-semibold text-ink' },
};

/** Every step but the last is done; the last is where the vacancy is now. */
function nodeKind(closed: ReturnType<typeof closedAs>, isLast: boolean): keyof typeof NODE {
  if (!isLast) return 'done';
  if (closed === 'open') return 'current';
  return closed;
}

/** The line into a step; `trailing` runs off the last one while the vacancy is open. */
const CONNECTOR = {
  plain: 'bg-border-strong',
  bad: 'bg-[repeating-linear-gradient(90deg,var(--color-bad),var(--color-bad)_4px,transparent_4px,transparent_8px)]',
  good: 'bg-good',
  trailing:
    'max-w-10 bg-[repeating-linear-gradient(90deg,var(--color-border-strong),var(--color-border-strong)_4px,transparent_4px,transparent_8px)]',
};

/** Fixed, not flex-1: a short timeline stays compact at the left edge, and a long one
 * lays its steps out evenly (the card scrolls sideways). */
function Connector({ kind }: { kind: keyof typeof CONNECTOR }) {
  return <div className={`mt-3 h-0.5 w-15 ${CONNECTOR[kind]}`} />;
}

/** Every `StatusChange`, oldest first. The last step is where the vacancy is now:
 * marked bad or good when it is closed, and trailing off when it is still open. */
export function Timeline({ steps }: { steps: VacancyDetail['timeline'] }) {
  const last = steps.at(-1)?.status;
  const open = last !== undefined && closedAs(last) === 'open';

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields
    <div
      role="group"
      aria-label={CARD_TITLES.history}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the keyboard scrolls it only when it has focus
      tabIndex={0}
      className="flex items-start overflow-x-auto px-4 py-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      {steps.map((step, i) => {
        const closed = closedAs(step.status);
        const isLast = i === steps.length - 1;
        const node = NODE[nodeKind(closed, isLast)];
        return (
          // The journal is append-only, and two moves never share a date and a status.
          <div key={`${step.createdAt}-${step.status}`} className="contents">
            {i > 0 && <Connector kind={closed === 'open' ? 'plain' : closed} />}
            <div className="flex w-27 flex-none flex-col items-center gap-2 text-center">
              <div
                className={`flex size-6.5 flex-none items-center justify-center rounded-full border-2 text-caption font-semibold [&_svg]:size-3 ${node.dot}`}
              >
                {isLast && closed === 'bad' && <IconCross />}
                {isLast && closed === 'good' && <IconCheck />}
              </div>
              <div className={`text-caption ${node.label}`} data-testid="timeline-status">
                {STATUS_LABELS[step.status]}
              </div>
              <Meta as="time" dateTime={step.createdAt}>
                {date(step.createdAt)}
              </Meta>
            </div>
          </div>
        );
      })}
      {open && <Connector kind="trailing" />}
    </div>
  );
}
