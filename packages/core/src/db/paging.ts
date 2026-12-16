/**
 * Cursor paging (ADR-0030), shared by the paged lists. One row past the page answers
 * "is there a next page" without a second query.
 *
 * No `skip: 1`: it assumes the cursor row is in the result, and a row that has left
 * the filter since (triaged out of NOT_REVIEWED) is not — the skip would drop the next
 * real row instead. The cursor row is fetched when it still matches, and dropped here.
 */
export function cursorArgs(
  cursor: number | undefined,
  limit: number,
): { take: number; cursor?: { id: number } } {
  return cursor === undefined ? { take: limit + 1 } : { cursor: { id: cursor }, take: limit + 2 };
}

/**
 * `where` with the cursor row kept in it. Prisma pages a nullable sort (a score, a
 * recommendation) in memory from the cursor row, and finds nothing when that row has left
 * the filter; toCursorPage drops it. An empty `where` matches every row already, and Prisma
 * reads `{}` in an OR as false.
 *
 * Limit: that in-memory path reads every row after the cursor, not one page — fine at a few
 * thousand rows. Past that: a hand-written keyset.
 */
export function keepCursorRow<W extends object>(
  where: W,
  cursor: number | undefined,
): W | { OR: [W, { id: number }] } {
  return cursor === undefined || Object.keys(where).length === 0
    ? where
    : { OR: [where, { id: cursor }] };
}

export function toCursorPage<T extends { id: number }>(
  rows: T[],
  cursor: number | undefined,
  limit: number,
) {
  const after = rows.filter((row) => row.id !== cursor);
  const items = after.slice(0, limit);
  return { items, nextCursor: after.length > limit ? items[items.length - 1].id : null };
}
