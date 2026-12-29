/** 70 and up is a good match, 55 and up a maybe, below that neutral. */
function scoreColor(score: number): string {
  if (score >= 70) return 'text-green-line';
  if (score >= 55) return 'text-amber-line';
  return 'text-ink-muted';
}

/** A match score: a coloured number, as high as the `Tag` beside it. No score (not analysed
 * yet) draws `—`. */
export function ScorePill({ score }: { score: number | null }) {
  if (score === null) return '—';
  return (
    <span
      className={`inline-block whitespace-nowrap text-small leading-6.5 font-semibold tabular-nums ${scoreColor(score)}`}
    >
      {score}%
    </span>
  );
}
