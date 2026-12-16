# 0030 — Every list pages by a Prisma cursor

- Status: Accepted · Date: 2026-09

## Context
Every web table fetches its next page as it scrolls, with the server filtering,
sorting and counting. Offset paging is wrong for `/applications`: by default it orders by
`statusChangedAt desc`, and every status write moves a row to the top, so between two page
requests the window shifts — a row skipped or shown twice. The other orders go by a score, a
recommendation or a status, none of them unique and two of them nullable. An agent paging
through the queue has the same problem: each analysis it writes takes a row out of `NEW`, and
the next offset skips one.

## Decision
A list — REST and the MCP tools `list_vacancies` / `list_applications` alike — takes
`cursor?` (the `id` of the last row the client has: the previous page's `nextCursor`)
and `limit`, and answers `{ items, total, nextCursor: number | null }`. Core pages with
Prisma's `cursor: { id }` over the list's own `orderBy`, with `id` as the last key so
the order is total (`cursorArgs` / `toCursorPage` in `packages/core/src/db/paging.ts`).
`total` is the count for the same `where`; `nextCursor` is the last item's `id` when
more rows follow. There is no `offset`.

The order is one `sort` param, a name for a field and its direction together, so no invalid
pair exists; `newest` is the default. The names are `VACANCY_SORTS` and `APPLICATION_SORTS` in
core, and `ORDER_BY` in each service is what they mean:

| `sort` | `GET /vacancies` | `GET /applications` |
| --- | --- | --- |
| `newest`, `oldest` | the day it was added | the last status move |
| `highestScore`, `lowestScore` | the score | the score |
| `statusAsc`, `statusDesc` | the lifecycle, the enum's order | the same |
| `recommended`, `leastRecommended` | the recommendation, then the highest score | — |

A row without a score or a recommendation goes last in both directions. The MCP list tools take
no `sort`: they promise the newest first. The web has the same names in its URLs, sorts from the
column headers (on a narrow screen, from the filters modal), and opens `/vacancies` on
`recommended`.

The web pages with `useInfiniteQuery` (`useInfiniteList`) and `useVirtualRows`: near
the last loaded row, the table calls `loadMore`.

## Why this and not the alternatives
- **Offset** — skips or repeats rows whenever a status is written mid-scroll, or an
  agent's own writes move rows out of its filter.
- **Offset beside the cursor for MCP** — two schemes on one list, a `400` for asking
  both, and a skill told to read the whole list before writing so its own writes would
  not shift the offset.
- **Hand-written keyset SQL** (`WHERE (a, b, id) < (…)`) — exact, but one predicate
  per sort, and an enum-aware comparison for the recommendation and the status. Prisma's
  cursor does any `orderBy` at this size.

## Consequences
- A table reaches every row its filter matches; its count is the server's `total`.
- An agent can write between pages: the cursor is a row, not a position.
- When the cursor row itself moves (a status write under an order by status or by the last move,
  a re-analysis under one by score or recommendation), the next page starts from its new place,
  so it can skip rows or come back empty. Every write invalidates the web's list, and a refetch
  restarts from page one, so the window heals.
- **No `skip: 1`.** It assumes the cursor row is in the result, and a cursor row that
  left the filter (a vacancy triaged out of `NOT_REVIEWED`) is not, so the next real
  row was dropped. `paging.ts` fetches one row more and drops the cursor row itself
  when it is there. And Prisma pages a nullable `orderBy` (a score, a recommendation) in
  memory from the cursor row, finding nothing once that row left the filter — so both
  lists keep the cursor row in their `where` (`keepCursorRow`, `OR id = cursor`).

## What this constrains — breaks if you change it
- **`id` must stay the last `orderBy` key** in every paged list, or ties skip or repeat
  at a page boundary, silently.
- **`total` must mean "rows matching the filter"** — the tables' counts read it.
- **A skill that pages** passes `nextCursor` back as `cursor`; a renamed field breaks
  it (the `vacancy-evaluator` skill).
- **The recommendation and status orders depend on the declaration order of `Recommendation`
  and `VacancyStatus`.** Postgres sorts an enum by creation order, and `ADD VALUE` appends: a
  new value goes in with `ADD VALUE … BEFORE` / `AFTER`.
- **A nullable sort names its nulls** (`nulls: 'last'` on `desc`), or Postgres puts the rows
  without a value first.
- **The refetch after a write is what heals the window**: without it, a page fetched from a moved
  cursor row leaves a list that looks complete.
- **An optimistic write patching `data` but not `data.pages[]`** leaves the old status
  on screen until the refetch.

## Related
[ADR-0025](0025-vacancies-list-search-server-side.md), [ADR-0011](0011-web-tanstack-query.md),
[`../contracts.md`](../contracts.md).
