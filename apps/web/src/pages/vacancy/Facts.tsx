import { Fact, FactList } from '@/components/ui/FactList';
import { ScorePill } from '@/components/ui/ScorePill';
import { RecommendationTag } from '@/components/vacancies/RecommendationTag';
import { dateTime } from '@/lib/dates';
import type { VacancyDetail } from '@/lib/vacancies/types';

/** The labels of the rows `Facts` lists, in their order; its skeleton shows the same. */
export const FACT_LABELS = {
  matchScore: 'Match score',
  recommendation: 'Recommendation',
  salary: 'Salary',
  resume: 'Tailored resume used',
  coverLetter: 'Cover letter sent',
  source: 'Source',
  statusChanged: 'Status changed',
  updated: 'Last updated',
  id: 'Vacancy ID',
};

function hostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '—';
  }
}

/** The Details card: the analysis, the application's fields, where and when. */
export function Facts({ vacancy }: { vacancy: VacancyDetail }) {
  return (
    <FactList>
      <Fact label={FACT_LABELS.matchScore}>
        <ScorePill score={vacancy.matchScore} />
      </Fact>
      <Fact label={FACT_LABELS.recommendation}>
        <RecommendationTag recommendation={vacancy.recommendation} />
      </Fact>
      <Fact label={FACT_LABELS.salary}>{vacancy.salaryInApplication ?? 'not listed'}</Fact>
      <Fact label={FACT_LABELS.resume}>{vacancy.usedTailoredResume ? 'Yes' : 'No'}</Fact>
      <Fact label={FACT_LABELS.coverLetter}>{vacancy.sentCoverLetter ? 'Yes' : 'No'}</Fact>
      <Fact label={FACT_LABELS.source}>{hostname(vacancy.applyUrl)}</Fact>
      <Fact label={FACT_LABELS.statusChanged}>{dateTime(vacancy.statusChangedAt)}</Fact>
      <Fact label={FACT_LABELS.updated}>{dateTime(vacancy.updatedAt)}</Fact>
      <Fact label={FACT_LABELS.id}>
        <span className="font-mono tabular-nums">#{vacancy.id}</span>
      </Fact>
    </FactList>
  );
}
