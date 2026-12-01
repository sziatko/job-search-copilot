# 0044 — Writes live under `/vacancies` and answer 204; `/applications` is a read view

- Status: Accepted · Date: 2026-12

## Context
An application is not a row of its own: it is the same `Vacancy`, in a pipeline status
([ADR-0029](0029-one-vacancy-table.md)). Yet REST had two ways to the same row —
`POST /applications`, `PATCH /applications/:id` and `PATCH /applications/:id/status`
beside `PATCH /vacancies/:id/status` — and every write answered with the whole row,
which the web parsed and then threw away for a refetch. A collector agent calling REST
with an API key ([ADR-0039](0039-api-keys-per-user.md)) has to learn two names for one
thing, and each answer can carry up to 200k characters of `fullText` it never reads.

## Decision
Every write on a vacancy lives under `/vacancies` and answers `204`, no body:
`PATCH /vacancies/:id/status`, `POST /vacancies/:id/comments`,
`POST /vacancies/:id/apply` (`ApplicationService.record` by the path's id) and
`PATCH /vacancies/:id` (`ApplicationService.update`: the apply dialog's fields and a
comment, in one request). `/applications` keeps one route, `GET /applications`, the
pipeline's list. The batch writes (`/intake`, `/text`, `/analysis`, `/unavailable`)
keep their `200` answers: those are per-item results the caller acts on.

The web refetches what a write makes stale (`staleAfter`, `lib/queryKeys.ts`); a
toast takes the row's title and company from the mutation's variables (`toastDone`,
`lib/vacancies/constants.ts`).

## Why this and not the alternatives
- **Keep `/applications` writes as an alias** — two routes, two DTOs and two sets of
  tests for one rule, which drift apart; the agent still meets two names.
- **Answer the row, without `fullText`** — a second shape of the vacancy to keep in step
  with the list's and the detail's, for a caller that refetches anyway.
- **Answer only `{ id }`** — the caller sent the id; nothing to read.

## Consequences
- The web's zod contract for a write is gone: nothing to parse, so nothing to drift.
  `applicationListItemSchema`'s derived fields are required, as the list is its only
  response.
- MCP is untouched: its tools answer short confirmations, and `record_application`
  still returns the application.

## What this constrains — breaks if you change it
- A write answering a body again → the web caller would have to parse it through a
  schema, and `apps/api/test/contract.e2e.spec.ts` would cover it.
- A toast built from a response → it has none; `toastDone`'s callers pass the row.
- A new write route on a vacancy belongs under `/vacancies/:id`, in
  `VacanciesController` (guarded, invariant 9), and joins `auth.e2e.spec.ts`' table.

## Related
[ADR-0029](0029-one-vacancy-table.md), [ADR-0039](0039-api-keys-per-user.md),
[ADR-0042](0042-tags-written-by-anyone.md); `vacancies.controller.ts`,
`applications.controller.ts`.
