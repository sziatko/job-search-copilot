import { z } from 'zod';

/** Max items one save / record / intake batch call accepts; the analysis batches take
 * core's ANALYSIS_BATCH_MAX. */
export const BATCH_MAX = 100;

/** Score the analyzer assigns a vacancy, 0-100. Shared by save_* and submit_* inputs. */
export const matchScore = z.number().int().min(0).max(100);

/** A vacancy's id. One past Int4 (a LinkedIn job id) names no vacancy: refused here in core's
 * own words, as Postgres would fail on it. */
export const vacancyId = z.int32({
  error: ({ code, input }) => (code === 'too_big' ? `Vacancy ${input} not found` : undefined),
});

/** The items of a batch write, 1 to `max`, each id once: the second of two writes to one
 * vacancy would silently win or be dropped. */
export function uniqueIdBatch<Item extends z.ZodType<{ id: number }>>(item: Item, max: number) {
  return (
    z
      .array(item)
      .min(1)
      .max(max)
      .refine((items) => new Set(items.map(({ id }) => id)).size === items.length, {
        error: 'An id is repeated: send each vacancy once',
      })
      // A refinement is not in the JSON Schema a client sees.
      .describe('Each id once; a repeated one refuses the whole call.')
  );
}

/**
 * Cursor paging shared by the two list tools (ADR-0030). They differ only in their
 * ceiling (list_vacancies: 100, list_applications: 500) — pass that in.
 */
export function pagination(maxLimit: number) {
  return {
    limit: z.number().int().min(1).max(maxLimit).optional(),
    cursor: z
      .int32()
      .min(1)
      .optional()
      .describe("The next page: the previous call's `nextCursor`. Absent = the first page."),
  };
}

/** What a list tool's description says about its paging. */
export const PAGING_NOTE =
  'Returns { items, total, nextCursor }: `total` counts every match, `nextCursor` is ' +
  'null on the last page — pass it back as `cursor` for the next one.';
