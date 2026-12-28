import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Fact, FactList } from '@/components/ui/FactList';
import { KpiRow, KpiTile } from '@/components/ui/KpiTile';
import { SplitGrid } from '@/components/ui/SplitGrid';
import { View } from '@/components/ui/View';
import {
  DashboardSkeleton,
  DROPPED_LABELS,
  DroppedHead,
  FunnelHead,
  REVIEW_BOX,
  ReviewHead,
  TILES,
} from './DashboardSkeleton';
import { FUNNEL_LABELS, Funnel, type FunnelStep } from './Funnel';
import { RecentActivityCard } from './RecentActivityCard';
import { ReviewQueue } from './ReviewQueue';
import { useDashboard } from './useDashboard';

export function DashboardPage() {
  const { loading, loadError, stats, responseRate, reviewQueue } = useDashboard();

  if (loadError) {
    return (
      <View>
        <Card>
          <EmptyState>Failed to load the dashboard: {loadError}</EmptyState>
        </Card>
      </View>
    );
  }

  if (loading || !stats) {
    return <DashboardSkeleton />;
  }

  // Each stage past Recommended counts the journal — "ever reached", so a rejection
  // never shrinks an earlier stage (ADR-0031).
  const steps: FunnelStep[] = [
    { label: FUNNEL_LABELS.logged, value: stats.logged },
    { label: FUNNEL_LABELS.recommended, value: stats.recommended },
    { label: FUNNEL_LABELS.applied, value: stats.applied },
    { label: FUNNEL_LABELS.responded, value: stats.responded },
    { label: FUNNEL_LABELS.interview, value: stats.interview },
  ];
  // Counted on the one table (ADR-0033), not `logged − recommended`: that also
  // counted every vacancy still waiting for its analysis.
  const dropped: { label: string; value: number }[] = [
    { label: DROPPED_LABELS.notRecommended, value: stats.notRecommended },
    { label: DROPPED_LABELS.declined, value: stats.declined },
    { label: DROPPED_LABELS.unavailable, value: stats.unavailable },
    { label: DROPPED_LABELS.rejected, value: stats.pipeline.byStatus.REJECTED },
    { label: DROPPED_LABELS.timedOut, value: stats.pipeline.timedOut },
  ];

  return (
    <View>
      <KpiRow data-testid="dashboard-tiles">
        <KpiTile {...TILES.logged} value={stats.logged} />
        <KpiTile {...TILES.awaitingAnalysis} value={stats.awaitingAnalysis} />
        <KpiTile {...TILES.awaitingTriage} value={stats.awaitingTriage} tone="accent" />
        <KpiTile {...TILES.recommended} value={stats.recommended} />
        <KpiTile {...TILES.applied} value={stats.applied} note={`${responseRate}% response rate`} />
        <KpiTile
          {...TILES.interviews}
          value={stats.interview}
          tone="interview"
          note={`${stats.actionNeeded} need your reply`}
        />
      </KpiRow>

      <SplitGrid>
        <Card data-testid="funnel-card">
          <FunnelHead />
          <Funnel steps={steps} />
          <DroppedHead />
          <FactList>
            {dropped.map((row) => (
              <Fact key={row.label} label={row.label}>
                {row.value}
              </Fact>
            ))}
          </FactList>
        </Card>

        <Card className="flex flex-col" data-testid="review-card">
          <ReviewHead />
          {/* The grid stretches both cards to one row height. `contain-size` keeps the
              list out of that height, so the funnel card alone sets it, and the list
              fills what is left under its heading and scrolls. Stacked, the card is a
              row of its own and sizes to its list again. */}
          <div className={`${REVIEW_BOX} overflow-y-auto`}>
            <ReviewQueue items={reviewQueue} />
          </div>
        </Card>
      </SplitGrid>

      <RecentActivityCard items={stats.recent} />
    </View>
  );
}
