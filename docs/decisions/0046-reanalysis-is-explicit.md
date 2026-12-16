# 0046 — Analyze-once: a stored analysis is replaced only by an explicit re-analysis

- Status: Accepted · Date: 2026-12
- Replaces: 0005

## Context
Two needs pull apart. A re-run of the analyzer, with worse or empty data, must not
silently overwrite a stored analysis; two runs over one batch must not overwrite each
other. Yet a score is sometimes wrong, or worth a second model's opinion, and then the
user asks for it to be replaced — with the vacancy back where they can act on it.

## Decision
**Two writers, told apart by what they expect to find.** Both end in `storeAnalysis`
(`vacancy.service.ts`).

**A first analysis** (`writeAnalysis`: `save()`, `submitAnalysis`, `submitAnalyses`) never
replaces one. A conditional write `WHERE recommendation IS NULL` comes first and takes the
row lock.

- `save()` is **create-if-absent** by the user's `applyUrl`: no row → create it, write the
  analysis (`created: true`); a row without an analysis (intake took it in,
  [ADR-0033](0033-unscored-vacancies-in-one-table.md)) → attach this one
  (`attached: true`); a row with one → return it untouched (both `false`); a lost race on
  `create` (`P2002`) → re-read and resolve to the winner.
- `submitAnalysis` on an analysed row throws `AlreadyAnalysedError`.

**A re-analysis** (`reanalyze`) replaces one, and only one that exists: a vacancy without
an analysis is `NotAnalysedError`. A batch is one transaction, all or nothing, its rows
locked before they are read.

- `matchScore` and `recommendation` are overwritten; the previous ones are not kept.
- The new `ANALYZER` comment is added and becomes `estimationComment`, which reads derive
  from the latest one. The old one stays among the comments, with its date. A blank one is
  refused: the old comment would stay beside the new score.
- Tags are added to those the vacancy has. A posting text only fills an empty one.
- The status moves only between the two a first analysis gives, and only when it is the
  one the old recommendation gives (`statusAfterReanalysis`):

  | Status | Old recommendation | New recommendation | Status after |
  | --- | --- | --- | --- |
  | `FILTERED_OUT` | `SKIP` | not `SKIP` | `NOT_REVIEWED` |
  | `NOT_REVIEWED` | not `SKIP` | `SKIP` | `FILTERED_OUT` |
  | any other combination | | | unchanged |

  So a `SKIP` the user overruled is not hidden again by a second `SKIP`, and a vacancy
  filtered out despite its score stays there.

Over the transports, a first analysis of an analysed vacancy is a `409` on REST
(`POST /api/v1/vacancies/analysis`, none of the batch written) and an `isError` on MCP;
`save_vacancy` answers `success: created || attached`, so the caller knows whether its
analysis was stored. A re-analysis is MCP's `reanalyze_vacancies`, whose description tells
the model to call it only when the user asks. REST has none: what calls it there are
collectors, which score nothing twice on purpose.

## Why this and not the alternatives
- **Upsert** — the data loss above.
- **An `overwrite` flag on the first-analysis calls** — one wrong argument in a queue run
  replaces scores nobody asked to replace; a call of its own cannot be reached by a retry.
- **An analysis-history table** — full audit and a comparison of models, but more schema
  and queries than the need: the latest score, and the old reasoning, which the comments
  keep.
- **The journal decides whether the user moved the vacancy** — exact, but a query and a
  rule over past rows, for two rare cases (below).

## Consequences
- A re-run of the analyzer is a cheap no-op.
- The old recommendation cannot tell the user's move from the analyzer's when both lead
  to the same status. So a vacancy filtered out by hand, then scored `SKIP`, goes to
  `NOT_REVIEWED` when a re-analysis says otherwise; and one scored `APPLY`, declined or
  saved, then set back to `NOT_REVIEWED`, goes to `FILTERED_OUT` when it says `SKIP`.
- Only the last recommendation is remembered, so a `SKIP` the user overruled, re-analysed
  as `APPLY` and then as `SKIP` again, goes back to `FILTERED_OUT`.
- `updatedAt` moves with a re-analysis too; the date of a status move is
  `statusChangedAt`.
- The `(userId, applyUrl)` unique constraint is the real guard against a second row.

## What this constrains — breaks if you change it
- `save()` back to an upsert, or `submitAnalysis` without its `recommendation IS NULL` →
  stored analyses get clobbered by a retry; `success` loses its meaning; the "second save
  leaves it untouched" tests in `vacancy.service.spec.ts` and `server.spec.ts` fail.
- `save()` returning a bare vacancy → `save_vacancy` cannot answer `success`.
- `AlreadyAnalysedError` no longer a `409` → `apps/api/test/vacancies.e2e.spec.ts`.
- `estimationComment` read from the first `ANALYZER` comment → a new score beside the old
  reasoning.
- The row read before `lockVacancies` in `reanalyze` → a status the user has just set is
  overwritten.

## Related
[`../domain-model.md`](../domain-model.md) § Analyze-once,
[ADR-0029](0029-one-vacancy-table.md), [ADR-0033](0033-unscored-vacancies-in-one-table.md).
