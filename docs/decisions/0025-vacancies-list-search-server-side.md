# 0025 — The vacancies list: server-side search, a derived company count, and the application on the list item

- Status: Accepted · Date: 2026-09

## Context
The vacancy tables load a page at a time ([ADR-0030](0030-cursor-paging.md)), so a
search or a filter over what the page holds would miss everything not loaded yet. Each row also
shows whether its company appeared before. Both reach into `core`'s `list()`, whose
item shape feeds the API, MCP and the web at once, and is kept by hand in `core` and
in the web's schema ([ADR-0012](0012-web-hand-written-contract.md)).

## Decision
1. **Search is server-side**, one `search` param: `company` OR `title`, ILIKE
   `%term%` with `%` / `_` / `\` escaped (`escapeLikePattern`), ANDed with the other
   filters. Over REST only `company` and `search` exist; core and MCP also take
   `title`.
   So is every filter: a list of statuses or recommendations (any of them), a score range with
   both ends included, a date range. The dates cross as instants, the first included and the
   last excluded, and the browser works them out (`dateBounds` in the web's `lib/filters.ts`):
   the server does not know the user's time zone, so it cannot tell when "today" starts.
2. **`companyMatchCount` is derived on the list item**: how many of the user's
   vacancies are the same company by [ADR-0032](0032-same-company-normalised-name.md)'s
   key — the same rows `sameCompanyAs` lists in the company-history modal. Computed in
   `core` (`companyMatchCounts` in `domain/company.ts`), for `/applications`' list too.
   With `hasAnalysis` and `hasText` it goes through one `withDerivedFields`.
3. **A derived field is required in the web schema.** Only the list answers with this
   schema: a status write has no body ([ADR-0044](0044-writes-on-the-vacancy-answer-204.md)).
4. **The list item carries `application`**: `salaryInApplication`, `usedTailoredResume`,
   `sentCoverLetter` and `timedOut` for a vacancy in the pipeline, `null` for any other
   status. The company modal and the search modal show these, and send only
   `GET /vacancies`.

## Why this and not the alternatives
- **Client-side search** — searches only the loaded page, and says nothing about the
  rest.
- **Separate `company` and `title` params for one search box** — the client ORs them
  itself, and the contract grows a field to say one thing.
- **Days (`YYYY-MM-DD`) as the date params** — the server would read them in its own zone, and a
  row added in the evening would land on the wrong day.
- **Search over the analyzer's comment too** — long free text, no trigram index; the
  ask was company and title.
- **Join two lists in the browser** (`GET /vacancies` and `GET /applications`, by id) —
  the lists differ in order and are both cut at a page, so a row whose application is not
  in the other page silently reads as not applied to.
- **A company-history endpoint** — a new surface for a read the list already answers.

## Consequences
- Search finds what was never loaded; `total` stays "rows matching the filter".
- The company button costs no request: the count comes with the list. The cost: one
  more query per `list()` call.
- A modal asks once, and each row it shows has its application data. The cost: every row
  of every table and of `list_vacancies` carries `application`, a `null` outside the
  pipeline.

## What this constrains — breaks if you change it
- `search` as an AND → a term naming a company or a role stops matching, silently.
- `recommendation` or `status` no longer taking a single plain value → old links and the calls
  outside the repo, which send one.
- A date filter sent as a bare day → a `400`.
- `companyMatchCount` and `sameCompanyAs` counting different rows → the button's
  number disagrees with the modal it opens. Both use `companyGroupKey`.
- `application` gone from the list item, or renamed → the list fails to parse in the web
  ("unexpected format").
- `staleTime: 0` gone from the company modal's query → a salary changed elsewhere (MCP,
  another tab) shows old until the default stale time ends.

## Related
[ADR-0030](0030-cursor-paging.md), [ADR-0032](0032-same-company-normalised-name.md),
[`../contracts.md`](../contracts.md).
