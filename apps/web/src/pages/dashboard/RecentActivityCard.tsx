import { useState } from 'react';
import { Card, CardHead, CardSub, CardTitle } from '@/components/ui/Card';
import { KpiRow, KpiTile } from '@/components/ui/KpiTile';
import { type RecentMove, type RecentStatus, recentStatusSchema } from '@/lib/stats/types';
import { STATUS_LABELS } from '@/lib/vacancies/constants';
import { RecentActivity } from './RecentActivity';

export function RecentActivityHead() {
  return (
    <CardHead>
      <div>
        <CardTitle>Recent activity</CardTitle>
        <CardSub>Status changes in the last 48 hours</CardSub>
      </div>
    </CardHead>
  );
}

/** The Recent activity card: its feed, and a chip for each status the feed has. */
export function RecentActivityCard({ items }: { items: RecentMove[] }) {
  const [chosen, setChosen] = useState<RecentStatus | null>(null);

  const counts = recentStatusSchema.options
    .map((status) => ({ status, count: items.filter((item) => item.status === status).length }))
    .filter(({ count }) => count > 0);

  // The chosen status left the feed: back to "All", for good.
  if (chosen && !counts.some(({ status }) => status === chosen)) {
    setChosen(null);
  }

  const shown = chosen ? items.filter((item) => item.status === chosen) : items;

  return (
    <Card className="mt-4" data-testid="activity-card">
      <RecentActivityHead />
      {items.length > 0 && (
        <div className="px-4">
          <KpiRow variant="chips" role="group" aria-label="Filter by status">
            <KpiTile
              label="All"
              value={items.length}
              selected={chosen === null}
              onClick={() => setChosen(null)}
            />
            {counts.map(({ status, count }) => (
              <KpiTile
                key={status}
                label={STATUS_LABELS[status]}
                value={count}
                selected={chosen === status}
                onClick={() => setChosen(status)}
              />
            ))}
          </KpiRow>
        </div>
      )}
      <RecentActivity items={shown} />
    </Card>
  );
}
