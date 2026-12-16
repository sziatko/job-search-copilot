import { Pill } from './Pill';
import type { Tone } from './tone';

/** 70 and up is a good match, 55 and up a maybe, below that neutral. */
function scoreTone(score: number): Tone {
  if (score >= 70) return 'good';
  if (score >= 55) return 'warn';
  return 'neutral';
}

/** Match-score pill. No score (not analysed yet) draws `—`. */
export function ScorePill({ score }: { score: number | null }) {
  if (score === null) return '—';
  return <Pill tone={scoreTone(score)}>{score}%</Pill>;
}
