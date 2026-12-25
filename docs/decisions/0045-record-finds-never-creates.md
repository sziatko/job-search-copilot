# 0045 — Recording an application finds the `Vacancy`, never creates one

- Status: Accepted · Date: 2026-12
- Replaces: 0019

## Context
An application is a `Vacancy` whose status is in the pipeline
([ADR-0029](0029-one-vacancy-table.md)). `record_application` used to create a
placeholder when it found no vacancy: no posting text, no analysis, a synthetic
`tracker://` url when none was given. Since intake takes a posting in before its
analysis ([ADR-0033](0033-unscored-vacancies-in-one-table.md)), a posting the user
applied to is already a row; a miss is more often a wrong name in an email than a
posting never seen — and the placeholder hid it, a second row beside the real one.

## Decision
`ApplicationService.record` finds the vacancy in one transaction and never creates one:

- **by id** (the web, REST `POST /vacancies/:id/apply`) — the given `vacancyId`.
- **by name** (MCP) — the same posting (`identity.ts`): the vacancy with
  the passed `applyUrl` (normalized) if there is one, else an equal
  `(companyKey, titleKey)` — case, punctuation and legal forms aside, so `Acme` finds
  `Acme Sp. z o.o.`. A url that matches nothing (the company's ATS link for a posting
  stored under its LinkedIn link) falls through to the name.
- none → `VacancyNotFoundError`, nothing written. The skill routes a miss to
  need-attention, as it does for `update_vacancy_status` by name.
- several by name → those set aside (`FILTERED_OUT`, `DECLINED`, `UNAVAILABLE`) are passed
  over, and exactly one left is the match. Two or more left →
  `AmbiguousVacancyMatchError`, listing their ids; none left → the same error, listing all.
  A single match is taken whatever its status. The status decides, not the analysis, and
  `NEW` is not set aside: nobody has turned it down yet.
- Then `writeStatus(APPLIED)`, and `writeStatus(status)` if the caller records it
  further along — so the applied date is in the journal either way.

A vacancy already in the pipeline → `AlreadyAppliedError`; one set back to triage can
be applied to again. `record` returns the application; `recordMany` an array of them,
all or none.

## Why this and not the alternatives
- **Keep creating a placeholder** — a misspelt name becomes a second vacancy, unanalysed,
  in the pipeline, while the real one stays in triage.
- **Create, but only with an `applyUrl`** — the email's link is often the company's ATS,
  not the stored one: the same duplicate, by url.
- **A fuzzy match** — links an application to the wrong posting, silently.

## Consequences
- A second application to a reposted role that was set aside needs its link or its
  `vacancyId`: by name, the one already in the pipeline answers `AlreadyAppliedError`.
- An application told in a chat for a posting never taken in is intake first, then
  `record_application`.
- Placeholders created before stay; no migration. They read as unanalysed pipeline rows
  (`hasAnalysis: false`), as a vacancy applied to before its analysis does.
- `record()` writes no analysis and status only through `writeStatus`, so invariant 3
  holds.

## What this constrains — breaks if you change it
- A create branch back in `resolveVacancy` → a typo in an email makes a second vacancy
  in the pipeline; `application.service.spec.ts`' "creates nothing" fails.
- A status written in `record()` other than through `writeStatus` → the applied date
  goes missing and the cache drifts from the journal.
- Matching on `companyGroupKey` ([ADR-0032](0032-same-company-normalised-name.md))
  instead of `companyKey` → one wrong match links the application to another posting.

## Related
[ADR-0029](0029-one-vacancy-table.md), [ADR-0044](0044-writes-on-the-vacancy-answer-204.md),
[`../domain-model.md`](../domain-model.md) § Applications.
