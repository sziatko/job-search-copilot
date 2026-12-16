import { ExpandableText } from '@/components/ui/ExpandableText';
import { TONE_TEXT } from '@/components/ui/tone';
import { AnalysisComment } from '@/components/vacancies/AnalysisComment';
import type { ApplicationComment, CommentSource } from '@/lib/applications/types';
import { shortDate } from '@/lib/dates';
import { COMMENT_SOURCE } from '@/lib/vacancies/types';

/** Who wrote it decides how it reads; the agent's tone matches its badge on the vacancy page. */
const SOURCE_CLASS: Record<CommentSource, string> = {
  USER: 'text-ink',
  ANALYZER: 'text-ink-muted',
  AGENT: TONE_TEXT.warn,
};

/**
 * The vacancy's comments in one cell, in the order the API sends them (oldest first) —
 * of the analyzer's only the latest: a re-analysis replaces the one before it (ADR-0046),
 * which stays on the vacancy page. Each comes with its date, styled by its source: run
 * together, joined by dashes, while clamped; one under another, ruled, once expanded. A
 * comment's own line breaks show in both.
 */
export function MergedComment({ comments }: { comments: ApplicationComment[] }) {
  if (comments.length === 0) {
    return <span className="text-ink-faint">—</span>;
  }

  const latestAnalysis = comments.findLast(({ source }) => source === COMMENT_SOURCE.ANALYZER);
  const shown = comments.filter(
    (comment) => comment.source !== COMMENT_SOURCE.ANALYZER || comment === latestAnalysis,
  );

  return (
    <ExpandableText>
      {(expanded) =>
        shown.map((comment, i) => (
          <span key={comment.id}>
            {i > 0 && (expanded ? <hr className="my-1 border-t border-border" /> : ' — ')}
            <span className={SOURCE_CLASS[comment.source]} data-source={comment.source}>
              <time className="font-mono tabular-nums text-ink-faint">
                {shortDate(comment.createdAt)}:{' '}
              </time>
              {comment.source === COMMENT_SOURCE.ANALYZER ? (
                <AnalysisComment text={comment.body} />
              ) : (
                comment.body
              )}
            </span>
          </span>
        ))
      }
    </ExpandableText>
  );
}
