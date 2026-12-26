import type { ReactNode } from 'react';
import { Card, CardHead, CardSub, CardTitle } from '@/components/ui/Card';
import { FactList, FactRow } from '@/components/ui/FactList';
import { KpiRow, KpiTileSkeleton } from '@/components/ui/KpiTile';
import { Skeleton } from '@/components/ui/Skeleton';
import { SplitGrid } from '@/components/ui/SplitGrid';
import { View } from '@/components/ui/View';
import { TIMEOUT_DAYS } from '@/lib/applications/constants';
import { FunnelSkeleton } from './Funnel';
import { LIST_HEIGHT } from './RecentActivity';
import { RecentActivityHead } from './RecentActivityCard';

interface TileText {
  label: string;
  /** Absent when the note has a number from the server. */
  note?: string;
}

/** The tiles' texts, in the order the page draws them. */
export const TILES: Record<
  'logged' | 'awaitingAnalysis' | 'awaitingTriage' | 'recommended' | 'applied' | 'interviews',
  TileText
> = {
  logged: { label: 'Logged', note: 'postings seen, deduped by URL' },
  awaitingAnalysis: { label: 'Awaiting analysis', note: 'in the inbox, not yet scored' },
  awaitingTriage: { label: 'Awaiting triage', note: 'scored, not yet decided' },
  recommended: { label: 'Recommended', note: 'analyzer says apply' },
  applied: { label: 'Applications sent' },
  interviews: { label: 'Interviews' },
};

export const DROPPED_LABELS = {
  notRecommended: 'Not recommended by the analyzer',
  declined: 'Declined by you',
  unavailable: 'No longer accepting applications',
  rejected: 'Rejected',
  timedOut: `Timed out (no move for ${TIMEOUT_DAYS}+ days)`,
};

/** The box of the review queue: it fills the card under its heading, and on a
 * stacked screen sizes to its list. */
export const REVIEW_BOX = 'min-h-0 flex-1 rounded-b-xl contain-size stacked:contain-none';

export function FunnelHead() {
  return (
    <CardHead>
      <div>
        <CardTitle>Pipeline funnel</CardTitle>
        <CardSub>From logged to interview</CardSub>
      </div>
    </CardHead>
  );
}

export function DroppedHead() {
  return (
    <CardHead className="border-t border-border">
      <div>
        <CardTitle>Dropped out</CardTitle>
        <CardSub>Where the rest went</CardSub>
      </div>
    </CardHead>
  );
}

export function ReviewHead() {
  return (
    <CardHead>
      <div>
        <CardTitle>Needs your review</CardTitle>
        <CardSub>Top recommended, not yet triaged</CardSub>
      </div>
    </CardHead>
  );
}

/** As many rows as a full list shows on a wide screen; a stacked one shows three. */
const ROWS = 10;

/** A list while it loads: rows as high as a `LinkRow`, each a title and a line under
 * it, with `lead` before them and `trail` after. */
function ListSkeleton({ lead, trail }: { lead?: ReactNode; trail?: ReactNode }) {
  return Array.from({ length: ROWS }, (_, i) => (
    <div
      // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders, never reordered
      key={i}
      className={`flex items-center gap-3 border-b border-border px-4 py-3 last:border-b-0 ${i === 2 ? 'stacked:border-b-0' : ''} ${i > 2 ? 'stacked:hidden' : ''}`}
    >
      {lead}
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-center">
          <Skeleton className="h-3 w-3/5" />
        </div>
        <div className="mt-px flex h-4 items-center">
          <Skeleton className="h-2 w-2/5" />
        </div>
      </div>
      {trail}
    </div>
  ));
}

/** The page while it loads: the texts it already knows, and bars for the server's data. */
export function DashboardSkeleton() {
  return (
    <View aria-busy="true">
      <span className="sr-only">Loading…</span>
      <div aria-hidden>
        <KpiRow data-testid="dashboard-tiles">
          {Object.values(TILES).map((tile) => (
            <KpiTileSkeleton key={tile.label} {...tile} />
          ))}
        </KpiRow>

        <SplitGrid>
          <Card data-testid="funnel-card">
            <FunnelHead />
            <FunnelSkeleton />
            <DroppedHead />
            <FactList>
              {Object.values(DROPPED_LABELS).map((label) => (
                <FactRow key={label}>
                  <span className="text-ink-muted">{label}</span>
                  <Skeleton className="h-3 w-4" />
                </FactRow>
              ))}
            </FactList>
          </Card>

          <Card className="flex flex-col" data-testid="review-card">
            <ReviewHead />
            <div className={`${REVIEW_BOX} overflow-hidden`}>
              <ListSkeleton lead={<Skeleton className="h-7 w-10 flex-none" />} />
            </div>
          </Card>
        </SplitGrid>

        <Card className="mt-4" data-testid="activity-card">
          <RecentActivityHead />
          <div className="px-4">
            <KpiRow variant="chips">
              {Array.from({ length: 4 }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: identical placeholders, never reordered
                <Skeleton key={i} className="h-8 w-16 flex-none" />
              ))}
            </KpiRow>
          </div>
          <div className={`${LIST_HEIGHT} overflow-hidden rounded-b-xl`}>
            <ListSkeleton
              trail={
                <div className="w-28 flex-none">
                  <Skeleton className="h-5 w-16" />
                </div>
              }
            />
          </div>
        </Card>
      </div>
    </View>
  );
}
