import { Fact, FactList } from '@/components/ui/FactList';
import { Skeleton } from '@/components/ui/Skeleton';
import { InlineSkeleton, SkeletonCard } from '@/components/ui/SkeletonCard';
import { SplitGrid } from '@/components/ui/SplitGrid';
import { IconsSkeleton } from '@/components/ui/TableCells';
import { BackLink } from './BackLink';
import { FACT_LABELS } from './Facts';
import { HEADER_ROW } from './Header';
import { OtherVacancies } from './OtherVacancies';

/** The cards' titles, here and on the loaded page. */
export const CARD_TITLES = {
  history: 'Status history',
  description: 'Description',
  comments: 'Comments & history',
  details: 'Details',
  /** The company's name follows. */
  others: 'Other vacancies at',
};

const ROUND = 'overflow-hidden rounded-full';

function factValue(key: string) {
  if (key === 'matchScore') {
    return <InlineSkeleton className={`w-12 ${ROUND}`} bar="h-6.5" />;
  }
  if (key === 'recommendation') {
    return <InlineSkeleton className={`w-20 ${ROUND}`} bar="h-6.5" />;
  }
  return <InlineSkeleton className="w-20" bar="h-3" />;
}

function HeaderSkeleton() {
  return (
    <div className={HEADER_ROW}>
      <div className="w-full max-w-130">
        <div className="mb-2 text-body">
          <InlineSkeleton className="w-3/10" bar="h-3" />
        </div>
        <div className="text-headline">
          <InlineSkeleton className="w-4/5" bar="h-5.5" />
        </div>
        <Skeleton className="mt-2 h-6.5 w-2/5" />
      </div>
      <div className="flex flex-none items-center gap-2 narrow:w-full">
        <Skeleton className="h-8.5 w-36" />
        <IconsSkeleton count={2} />
      </div>
    </div>
  );
}

/** Two steps of the status history, joined. */
function TimelineSkeleton() {
  const step = (
    <div
      className="flex w-27 flex-none flex-col items-center gap-2 text-center"
      data-testid="skeleton-step"
    >
      <div className={`size-6.5 ${ROUND}`}>
        <Skeleton className="h-full" />
      </div>
      <div className="w-full text-caption">
        <InlineSkeleton className="w-16" bar="h-3" />
      </div>
      <div className="w-full text-caption">
        <InlineSkeleton className="w-20" bar="h-3" />
      </div>
    </div>
  );
  return (
    <div className="flex items-center overflow-hidden px-4 py-4">
      {step}
      <Skeleton className="mb-5 h-0.5 w-15" />
      {step}
    </div>
  );
}

/** The description of a long text, cut where the real one is, and its button. */
function DescriptionSkeleton() {
  return (
    <>
      <div className="h-55 overflow-hidden px-4 pb-4">
        {Array.from({ length: 10 }, (_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders, never reordered
          <div key={i} className="flex h-5 items-center">
            <Skeleton className="h-3 w-full" />
          </div>
        ))}
      </div>
      <div className="mx-4 mt-2 mb-4">
        <Skeleton className="h-9 w-44" />
      </div>
    </>
  );
}

/** One comment and the form under it. */
function CommentsSkeleton() {
  return (
    <>
      <div className="flex items-start gap-3 px-4 py-3" data-testid="skeleton-comment">
        <div className={`size-6.5 flex-none ${ROUND}`}>
          <Skeleton className="h-full" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-small">
            <InlineSkeleton className="w-24" bar="h-3" />
          </div>
          <div className="mt-1 text-small leading-5">
            <InlineSkeleton className="w-3/5" bar="h-3" />
          </div>
        </div>
      </div>
      <div
        className="flex flex-col items-end gap-2 border-t border-border px-4 py-3"
        data-testid="skeleton-comment-form"
      >
        <Skeleton className="h-14.5 w-full" />
        <Skeleton className="h-9.5 w-28" />
      </div>
    </>
  );
}

/** The page while the vacancy loads: the real Back link and every text that needs no
 * data, with bars in the shape of the rest. */
export function VacancySkeleton() {
  return (
    <div aria-busy="true">
      <span className="sr-only">Loading…</span>
      <BackLink />
      <div aria-hidden inert>
        <HeaderSkeleton />
        <SkeletonCard title={CARD_TITLES.history} className="mb-4">
          <TimelineSkeleton />
        </SkeletonCard>
        <SplitGrid>
          <div className="flex flex-col gap-4">
            <SkeletonCard title={CARD_TITLES.description}>
              <DescriptionSkeleton />
            </SkeletonCard>
            <SkeletonCard
              title={CARD_TITLES.comments}
              sub={<InlineSkeleton className="w-16" bar="h-3" />}
            >
              <CommentsSkeleton />
            </SkeletonCard>
          </div>
          <SkeletonCard title={CARD_TITLES.details}>
            <FactList>
              {Object.entries(FACT_LABELS).map(([key, label]) => (
                <Fact key={key} label={label}>
                  {factValue(key)}
                </Fact>
              ))}
            </FactList>
          </SkeletonCard>
        </SplitGrid>
        <SkeletonCard
          className="mt-4"
          title={
            <>
              {CARD_TITLES.others} <InlineSkeleton className="w-24" bar="h-4" />
            </>
          }
          sub={<InlineSkeleton className="w-20" bar="h-3" />}
        >
          <OtherVacancies items={[]} pending />
        </SkeletonCard>
      </div>
    </div>
  );
}
