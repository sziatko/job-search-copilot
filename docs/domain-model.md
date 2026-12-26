# Domain model

Source of truth: [`packages/core/prisma/schema.prisma`](../packages/core/prisma/schema.prisma),
[`vacancy.service.ts`](../packages/core/src/vacancies/vacancy.service.ts),
[`application.service.ts`](../packages/core/src/applications/application.service.ts) and
[`status.ts`](../packages/core/src/domain/status.ts). The shape as a whole:
[ADR-0029](decisions/0029-one-vacancy-table.md).

## Glossary

| Term | Meaning |
| --- | --- |
| **vacancy** | One job posting the user tracks, one row per posting and user, from intake to an offer — [`Vacancy`](#vacancy). |
| **analyzer** | Claude, scoring a vacancy through the MCP tools, driven by the owner's skills (not in this repo) — [Analyze-once](#analyze-once). |
| **analysis** | What the analyzer writes, replaced only by an explicit re-analysis: `matchScore`, `recommendation`, and its reasoning as an `ANALYZER` comment (read back as `estimationComment`) — [Analyze-once](#analyze-once). |
| **recommendation** | The analyzer's call, `APPLY` \| `APPLY_WITH_CAVEATS` \| `SKIP`, changed only by a re-analysis and never the user's — [Two independent axes](#two-independent-axes-recommendation-vs-status). |
| **intake** | Taking a posting in before any analysis, through n8n's `POST /vacancies/intake` or the MCP `intake_*` tools, so it lands in `NEW` — [Intake](#intake). |
| **queue** | The analysis queue is `NEW`, the triage queue is `NOT_REVIEWED`, and "the queue" alone (`OPEN_QUEUE`) is the three the user has not acted on: those two and `SAVED_FOR_LATER` — [the statuses](#two-independent-axes-recommendation-vs-status). |
| **triage** | The user's first decision on an analysed vacancy (apply, decline, save for later), and the statuses before the pipeline — [the statuses](#two-independent-axes-recommendation-vs-status). |
| **pipeline** | The statuses after applying, `APPLIED` … `REJECTED`; an *application* is a vacancy in the pipeline, not a row of its own — [Applications](#applications-the-pipeline-view). |
| **journal** | `StatusChange`, one row per status move, of which `status` on the vacancy is the cache — [`StatusChange`](#statuschange). |
| **event** | A pipeline status written again, such as a second interview round: journaled, while a triage repeat is refused — [`StatusChange`](#statuschange). |
| **timeout** | An open pipeline status with no move for 30 days, derived and never stored — [`StatusChange`](#statuschange). |
| **placeholder** | A vacancy `record_application` created, before ADR-0045, because no match existed: no posting text, no analysis — [Applications](#applications-the-pipeline-view). |
| **comment source** | Who wrote a note on a vacancy: `ANALYZER`, `USER` or `AGENT` (an agent acting for the user) — [`Comment`](#comment). |
| **context** | The statuses one web page lists (`STATUS_CONTEXT`), which no status filter means there rather than the whole table — [the statuses](#two-independent-axes-recommendation-vs-status). |
| **tag** | A free mark on a vacancy, a name and a tone, written by the user or a machine, outside both axes — [`Tag`](#tag). |
| **owner** | The user a vacancy belongs to (`userId`), to whom every query is scoped — [`Vacancy`](#vacancy). |

## `Vacancy`

One table. One row per vacancy, keyed for the outside world by `applyUrl` — the
analyzer's fields and the user's current state beside them. A vacancy
can exist before its analysis: intake takes a posting in as `NEW`, both analysis fields
`null` ([ADR-0033](decisions/0033-unscored-vacancies-in-one-table.md)). An
"application" is not a row of its own: it is a vacancy whose `status` is in the
pipeline.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `Int` autoincrement | Primary key. |
| `createdAt` | `DateTime @default(now())` | When first saved. |
| `updatedAt` | `DateTime @default(now()) @updatedAt` | Bumped on any row update; not a semantic date. |
| `userId` | `String` → `User` | The owner, `onDelete: Cascade`. |
| `company` | `String` | |
| `title` | `String` | |
| `applyUrl` | `String`, `@@unique([userId, applyUrl])` | **The natural key, per user**, stored **canonicalized**. |
| `companyKey` / `titleKey` | `String?` | The posting's match by name. |
| `source` | `String?` | Where intake found it (`justjoin`, `linkedin`, …). |
| `fullText` | `String? @db.Text` | The whole vacancy text; `null` = none yet. |
| `matchScore` | `Int?` | 0–100; `null` = not analysed yet. |
| `recommendation` | `Recommendation?` enum | **The analyzer's call**, `APPLY` \| `APPLY_WITH_CAVEATS` \| `SKIP`; `null` = not analysed yet. |
| `comments` | `Comment[]` | Every note on the vacancy: [`Comment`](#comment). |
| `status` | `VacancyStatus` enum, default `NEW` | **The user's call**, a cache of the latest [`StatusChange`](#statuschange). |
| `statusChangedAt` | `DateTime @default(now())` | The latest `StatusChange`'s date: the last move. |
| `salaryInApplication` | `String?` | Free text ("90 PLN/h"), entered when applying. |
| `usedTailoredResume` | `Boolean @default(false)` | Entered when applying. |
| `sentCoverLetter` | `Boolean @default(false)` | Entered when applying. |
| `statusChanges` | `StatusChange[]` | The journal — see below. |

Indexes: `@@index([userId, recommendation])`, `@@index([userId, status, statusChangedAt])`,
`@@index([userId, companyKey, titleKey])`, and GIN `gin_trgm_ops` indexes on `company` and
`title` (see "pg_trgm index" below).

The statuses — triage (`TRIAGE_STATUSES` in `status.ts`), then the pipeline
(`PIPELINE_STATUSES`), each pipeline one saying whose move it is:

| Status | Means |
| --- | --- |
| `NEW` | Waiting for an analysis, never on an analysed row (a CHECK). |
| `FILTERED_OUT` | Screened out before triage: the analyzer's `SKIP`, or the user. |
| `NOT_REVIEWED` | Analysed, waiting for the user's triage. |
| `SAVED_FOR_LATER` | A bookmark: maybe later. |
| `DECLINED` | The user read the analysis and chose not to apply. |
| `UNAVAILABLE` | The posting no longer takes applications (triage only). |
| `APPLIED` | Applied, waiting for a first answer. |
| `ACTION_NEEDED` | The company wrote; the user must act (a question, a call to book, a test task). |
| `INTERVIEW` | An interview is set or done. |
| `AWAITING` | The user answered or did what was asked; waiting on the company. |
| `OFFER` | An offer (closed). |
| `REJECTED` | The company said no (closed). |

`GET /stats` counts `ACTION_NEEDED` and `AWAITING` as *responded*, not *interview*.

### Field notes

- **`id`** — server-assigned; the URI for a row.
- **`updatedAt`** — a status, salary, CV or letter change bumps it, and an analysis or a
  re-analysis. For a semantic date read `statusChangedAt` or the journal.
- **`userId`** — every query reaches the row through `forUser` (core), which adds it;
  `Comment` and `StatusChange` are owned through their vacancy. It leads the list indexes.
  → [ADR-0038](decisions/0038-multi-user-shared-schema.md)
- **`applyUrl`** — two users may track one posting. The unique constraint keeps one
  row per posting, which [analyze-once](#analyze-once) rests on. `normalizeApplyUrl()` drops the query string, the fragment
  and a trailing slash, so the spellings one posting arrives in share one row. Exception:
  a domain with a site rule keeps the param that *is* the vacancy id — Indeed is stored as
  `<locale>.indeed.com/viewjob?jk=…`, locale and all. The raw listing URL is not kept.
  → [ADR-0023](decisions/0023-canonical-applyurl.md)
- **`companyKey` / `titleKey`** — `record()` / `updateStatusByVacancy`'s lookup by
  name (intake matches by url only): `normalizeCompanyKey` / `normalizeTitleKey`
  (`identity.ts` — lowercase, punctuation collapsed, company legal suffixes stripped).
  Written on every create (intake, `save()` — `matchKeys`); `null` only when
  the name normalizes to nothing (`—`), and such a row is matched by url only. Not
  `companyGroupKey()` — ADR-0032's company identity, which also drops places and notes, and
  is not stored (`identity.ts` says why the two differ).
- **`source`** — free text, so a new source needs no migration; `null` on rows from
  `save()` and on placeholders.
- **`fullText`** — `null` after intake until `saveTexts` or an analysis writes it, and on a placeholder. Text too short to be
  a posting is stored as `null` on every path (`posting-text.ts`). A list item carries
  `hasText` (`fullText !== null`, derived) and `list({ hasText })` filters on it. It can be
  large, and is kept on the row, not a side table:
  [DB-level rules](#db-level-rules-not-expressible-in-the-prisma-schema-dsl).
- **`matchScore`** — app-validated *and* DB-constrained:
  [DB-level rules](#db-level-rules-not-expressible-in-the-prisma-schema-dsl).
- **`recommendation`** — with `matchScore`, both or neither (a CHECK).
- **`comments`** — the analyzer's reasoning is its `ANALYZER` row: reads still return it as
  `estimationComment` (`string | null`), derived from the latest one.
- **`status`** — three machine moves: a first analysis's out of `NEW`, a re-analysis's
  between `NOT_REVIEWED` and `FILTERED_OUT`, a closed posting's from the queue to
  `UNAVAILABLE`
  ([Two independent axes](#two-independent-axes-recommendation-vs-status)). The values are
  in the table above.
- **`statusChangedAt`** — timeout and the `/applications` sort read it.

## Two independent axes: `recommendation` vs `status`

This is the central modelling decision. The analyzer's suggestion and the user's
decision are **different things on different axes**:

- `recommendation` — set with `matchScore`, from the analyzer (`save()`,
  `submitAnalysis()`), and changed only by an explicit re-analysis (`reanalyze()`);
  `null` until the first.
- `status` — set only through `writeStatus()`, from the user (or an agent acting for
  them). Starts at `NEW`. Never inferred from `recommendation` — **with two exceptions**:
  a first analysis moves a vacancy out of `NEW` in the transaction that writes it, `SKIP` →
  `FILTERED_OUT`, anything else → `NOT_REVIEWED` (`statusAfterAnalysis` in `status.ts`;
  the rule is `core`'s, never an agent's). It only fires from `NEW`, so it never
  clobbers the user's progress ([ADR-0033](decisions/0033-unscored-vacancies-in-one-table.md)).
  And a re-analysis moves it between those two statuses, only when it is in the
  one the old recommendation gives ([the table](decisions/0046-reanalysis-is-explicit.md#decision)).
  One more machine move, not from `recommendation`: a posting found closed goes from
  [the queue](#glossary) to `UNAVAILABLE`, any other row untouched
  ([ADR-0040](decisions/0040-machine-moves-queue-to-unavailable.md)).

**Status lifecycle** (enforced by the UI, not the DB — the API allows any move,
including back to `NOT_REVIEWED`; the one DB rule is "an analysed row is never `NEW`",
which `writeStatus` refuses first as `AnalysedNotNewError`, REST `422`). The web draws
it as each row's buttons (`actionsFor` in `VacancyTable`; the vacancy page's status
select offers the same): a `NEW` row gets Filter out only, a `FILTERED_OUT` one Back to
queue without an analysis, and Apply, Save for later and Mark not reviewed with one (the
user overrules the analyzer's `SKIP`), the rest the `/vacancies` actions. The vacancy
page's select offers `FILTERED_OUT` every `/vacancies` action, analysed or not: an
application made elsewhere is recorded there.

```
     analysis, not SKIP               ┌─▶ SAVED_FOR_LATER ─┬─▶ APPLIED ─▶ ACTION_NEEDED ⇄ AWAITING ─▶ INTERVIEW ─▶ AWAITING ─┬─▶ OFFER
NEW ─────────────────▶ NOT_REVIEWED ──┼────────────────────┘      (any pipeline status) ─────────────────────────────────────┴─▶ REJECTED
 │ ▲                                  ├─▶ DECLINED ◀── (from SAVED_FOR_LATER too)
 │ │ back to the queue                └─▶ UNAVAILABLE ◀── (from SAVED_FOR_LATER too)
 │ │ (no analysis only)
 ▼ │
FILTERED_OUT ◀── analysis SKIP, or the user   (out of it, analysed: APPLIED, SAVED_FOR_LATER,
                                               NOT_REVIEWED; its page: any /vacancies action)

NOT_REVIEWED ◀── re-analysis ──▶ FILTERED_OUT   (a SKIP taken back, or a new one)
```

`NEW`'s only exits: an analysis (by the rule), or the user's `FILTERED_OUT`. A
vacancy applied to before its analysis (and a placeholder) is journaled `NEW` → `APPLIED`
without passing `NOT_REVIEWED`.

Each page has its own statuses, its **context** (`STATUS_CONTEXT` in the web's
`vacancies/types.ts`). No status filter (no status checked, or every one) means them, never the
whole table:

- `/vacancies` — `NOT_REVIEWED`, `SAVED_FOR_LATER`, `DECLINED`, `UNAVAILABLE`. It opens on
  `NOT_REVIEWED`, ordered by `recommendation` (APPLY first, the unanalysed last), then
  `matchScore` desc. Without a status filter (`?status=ALL`, as the absent value is the
  default) it sends the four. A row moved to `APPLIED` leaves it for `/applications`.
- `/applications` — the pipeline, the last move first. Its endpoint lists only the pipeline, so
  without a status filter no `status` is sent.
- `/inbox` — `NEW`, `FILTERED_OUT`, in three tabs and no status filter: Queue (`NEW`
  with posting text), No text (`NEW` without), Filtered out (`FILTERED_OUT`).

> **What this constrains — breaks if you change it**
> - Making a first analysis move a status from anything but `NEW`, a re-analysis move one
>   outside [its table](decisions/0046-reanalysis-is-explicit.md#decision), or a status
>   write touch analysis fields → the analyzer would clobber the user's progress (or
>   vice-versa). The two writers overlap only in those moves.
> - Adding a `Recommendation` value → a migration (`ADD VALUE … BEFORE`/`AFTER`: the
>   enum's order is the order of a sort by recommendation, ADR-0030). Core, the MCP enum and the
>   API DTOs follow the Prisma enum; the web does not — `recommendationSchema`
>   (`vacancies/types.ts`), `constants.ts` and `RecommendationTag`.
> - Adding a `VacancyStatus` value → there is no single source
>   ([ADR-0012](decisions/0012-web-hand-written-contract.md)). Touch:
>   - core: a migration (`ADD VALUE … AFTER`: the enum's order is the order of a sort by
>     status, ADR-0030), `TRIAGE_STATUSES` or `PIPELINE_STATUSES`
>     in [`status.ts`](../packages/core/src/domain/status.ts), `RECENT_STATUSES` there if
>     the dashboard's activity feed shows it, a `StatsService` count if the dashboard shows it;
>   - MCP: the enums follow core and Prisma; touch only the tool descriptions and
>     `SERVER_INSTRUCTIONS` that list statuses;
>   - API: `@IsIn(PIPELINE_STATUSES)` follows; `@IsEnum(VacancyStatus)` too;
>   - web: `vacancyStatusSchema` and the page's `STATUS_CONTEXT`, the `extract` lists
>     (`VacancyAction`, `RowAction`, `recentStatusSchema` for a feed one), `STATUS_LABELS` / `STATUS_TAGS`, `VacancyTable`'s
>     `ROW_BUTTONS` / `actionsFor` for a `/vacancies` one (the filters take their options from
>     the context),
>     `InboxPage`'s `TABS` for an inbox one, `Timeline.tsx`'s `CLOSED_BAD` if it ends a
>     vacancy, the `APPLICATION_STATUS_*` maps for a pipeline one;
>   - the skills that list statuses (re-upload them).

## `StatusChange`

The status journal: one row per change of status. Append-only.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `Int` autoincrement | The tie-break for rows that share a `createdAt`. |
| `createdAt` | `DateTime` | The date of that change — the only one. |
| `status` | `VacancyStatus` | The status moved to. |
| `vacancyId` | `Int` | FK to `Vacancy`, `onDelete: Cascade`. |

Indexes: `@@index([vacancyId, createdAt])`, `@@index([status, vacancyId])`, the second read by
the "ever reached" counts and `recent` on the dashboard.

**`writeStatus(tx, vacancyId, status, at = now, from?)` is the only writer of status.** In
the caller's transaction it moves `status` + `statusChangedAt` and inserts the row, both
dated `at`. With `from`, only a vacancy in one of those statuses moves; any other is a
miss, not an error (how `markUnavailable` skips a vacancy that has left the queue).
**Every pipeline call is an event** — the status the vacancy already has is journaled
too and moves the date: the next interview round is `INTERVIEW` again, and the timeout
clock restarts from it. So a caller writes once per real event (the email sync
skips reminders). **A triage repeat is refused:** a `TRIAGE_STATUSES` status the vacancy
already has carries no event, so `writeStatus` throws `SameStatusError` (API 422, MCP
`isError`) and writes nothing; so does `NEW` on an analysed vacancy
(`AnalysedNotNewError`), which the CHECK would otherwise refuse as a 500; the web does not offer a row's current status
([ADR-0029](decisions/0029-one-vacancy-table.md)). Every vacancy's journal
starts with a `NEW` row dated the day it came in (`firstStatus`, on every create path).
`save()` journals `NEW`, then the rule's status, both dated now.

**The applied date** is the `createdAt` of the latest `APPLIED` row — `appliedAt` on an
`/applications` item. A vacancy set straight past `APPLIED` has none (`null`).

**Active / Timeout are derived, not stored.** The pipeline splits on
`statusChangedAt`: `REJECTED` and `OFFER` are *closed*; of the rest, anything whose last
move is more than 30 days old (`statusChangedAt < now − 30 days`) is a *timeout*, and
the remainder is *active*. So `total = active + timeout + rejected + offer`, with no
overlap and no remainder. The window floats: from applying while `APPLIED`, from the
interview after `INTERVIEW`. There is deliberately no column and no job for it — the
rule lives in `core` (`TIMEOUT_DAYS`, `timedOutWhere` in `packages/core/src/domain/status.ts`),
`GET /stats`' `pipeline` counts it, the `/applications` list filters on it and
flags each item `timedOut`, and the `/vacancies` list flags `application.timedOut`
([ADR-0022](decisions/0022-timeout-derived-until-scheduled.md),
[ADR-0031](decisions/0031-stats-endpoint.md)). `/applications`'s
Status filter offers two values that are **not** stored statuses, `ACTIVE` and `TIMEOUT`.
Neither is ever sent as a `status`: they go out as the separate `state=active|timedOut`
param, and each goes alone, never beside another status.

> **What this constrains — breaks if you change it:**
> [ADR-0029](decisions/0029-one-vacancy-table.md#what-this-constrains--breaks-if-you-change-it).

## Applications: the pipeline view

`ApplicationService` is `/applications`' view of the same rows, not a second status
zone: its `id` is the vacancy's, and applying moves the vacancy's own `status`.

- **`list`** sees only the pipeline. `list` orders by
  `statusChangedAt desc, id desc` — a fresh application tops the list; a comment or
  an edit does not reorder.
- **Record** (`record`, one transaction): link by `vacancyId` (web), or (MCP) to
  the vacancy with the passed `applyUrl`, else a `(companyKey, titleKey)` match —
  an unknown url falling through to the name; zero matches →
  `VacancyNotFoundError`, nothing written — it **never creates** a vacancy (placeholders
  created before stay). Every vacancy is a candidate, and a single match is taken whatever
  its status. Of several, those set aside (`FILTERED_OUT`, `DECLINED`, `UNAVAILABLE`) are
  passed over: exactly one left is the match; two or more left, or none →
  `AmbiguousVacancyMatchError`, listing those left, or all when none is. A vacancy already in the pipeline →
  `AlreadyAppliedError`; one set back to triage can be applied to again. Then
  `writeStatus(APPLIED)` — and `writeStatus(status)` when the caller records it further
  along, so the applied date is journaled either way — and salary / CV / letter / comment.
  [ADR-0045](decisions/0045-record-finds-never-creates.md).
- **`updateStatus` / `updateStatusByVacancy`** move a vacancy to any status (the MCP
  `update_vacancy_status`). `updateStatus` takes any vacancy by id;
  `updateStatusByVacancy` matches `(companyKey, titleKey)`, as `record` does, **among the
  vacancies already in the pipeline only** — an email about a vacancy never applied to
  is "not found" and goes to need-attention — and **never creates** anything.
- **`list` (both services)** also takes `applyUrl`, compared exactly after the
  normalization `save` applies (`applyUrlKey`; an unusable url is compared raw, so a
  `tracker://` key still matches) — how an email's posting link finds its application.
  `VacancyService.list` takes a list of them (any matches; `[]` matches nothing, unlike
  `status`) — the Chrome extension's lookup; `ApplicationService.list` takes one.
- **`update`** edits salary / CV / letter and appends a comment in the caller's source.
- **`addComment`** appends a dated comment to any vacancy, no status move (the MCP
  `add_comment`, `POST /vacancies/:id/comments`).

> **What this constrains — breaks if you change it**
> - Adding a field `/applications` needs → `APPLICATION_SELECT` + `flatten()` in
>   `application.service.ts` **and** `applicationListItemSchema` in the web contract
>   (parallel maintenance — [ADR-0012](decisions/0012-web-hand-written-contract.md)).

## `Comment`

One note on a `Vacancy`, whoever wrote it — [ADR-0029](decisions/0029-one-vacancy-table.md).
**Append-only**: no surface edits or deletes one. Read oldest first.

| Field | Type | Notes |
| --- | --- | --- |
| `id` | `Int` autoincrement | Primary key; the tie-break for notes that share a `createdAt`. |
| `createdAt` | `DateTime @default(now())` | When the note was written. |
| `body` | `String @db.Text` | Trimmed; a blank note is never stored. |
| `source` | `CommentSource` enum | Who wrote it: `ANALYZER` \| `USER` \| `AGENT`. |
| `vacancyId` | `Int` | FK to `Vacancy`, `onDelete: Cascade`, `@@index([vacancyId, createdAt])`. |

The writers, by source:

- **`ANALYZER`** — with each analysis, through `storeAnalysis` (`VacancyService.save()`,
  `submitAnalysis()`, `reanalyze()`; a save on an analysed row writes nothing:
  [analyze-once](#analyze-once)). Reads of `estimationComment` take the latest; the older
  ones stay.
- **`USER`** or **`AGENT`**, by the caller: over REST a session writes `USER` and an API
  key `AGENT` (`@CallerSource()`) — `record()`'s and `update()`'s `comment`, the note of
  `updateStatus()`, `markUnavailable()`'s `reason`. Over MCP, each tool's description says
  which source it writes.

`hasAnalysis` on a vacancy list item is `recommendation !== null` (ADR-0033).

## `Tag`

A mark a table shows at a glance: the source, the country, the work format, a note to self.
`Tag` belongs to a user (`name`, `tone`, a colour: `GREY` \| `GREEN` \| `AMBER` \| `RED` \| `BLUE` \| `TEAL` \| `VIOLET` \|
`PINK` \| `ORANGE` \| `LIME`, a unique `nameKey`); `VacancyTag` links it to a vacancy, a vacancy holding at most
`TAGS_PER_VACANCY_MAX`. Neither axis: writing a tag moves no `status` and no
`recommendation`. Anyone acting for the user writes them, the analyzer with its analysis
included; the server holds no rule about a particular tag. Writes go by name: `" Remote "` and
`"remote"` are one tag, the first spelling kept, and a new name creates a `GREY` one. Rename,
tone and delete are on `/profile` and REST, not in MCP.
Why: [ADR-0042](decisions/0042-tags-written-by-anyone.md).

## Intake

How a posting enters `Vacancy` before any analysis — `VacancyIntakeService`
(`vacancy-intake.service.ts`), [ADR-0033](decisions/0033-unscored-vacancies-in-one-table.md).

- An entry needs an http(s) `applyUrl`, a `company` and a `title`; `source` is optional.
  Without the three it is an `InvalidIntakeEntryError`, in a batch naming the entry's
  index and writing nothing.
- Match by `applyUrl` (normalized) only: a match by name would take another posting with
  the same company and title for this one. A role reposted under a new link is a second
  vacancy.
- A miss creates the vacancy in `NEW` (`firstStatus`), with `source`, without text:
  `outcome: 'created'`. A hit is left untouched — never a status, a source, a text or an
  analysis: `outcome: 'duplicate'`. Both answer the `id` and `needsText` (no
  text after the call). A batch answers one result per entry, in order, in one
  transaction, so a posting twice is a duplicate of itself the second time.
- `tags` go on the vacancies the call created only: who brought a posting tags it.
- The text comes after, by id: `saveTexts` (`POST /vacancies/text`, MCP's
  `save_vacancy_texts`), up to
  `POSTING_TEXTS_MAX`. A text under `MIN_TEXT_LENGTH` (a captcha page), a row that has
  text, an unknown or another user's id is skipped; no status moves.

## Analyze-once

A vacancy can exist before its analysis, so the rule is "a stored analysis is never
replaced, except by an explicit re-analysis". `save()` and `submitAnalysis()` write a
first one through `writeAnalysis` (`vacancy.service.ts`), in the caller's transaction: first a conditional write
(`WHERE recommendation IS NULL`, which takes the row lock — a concurrent analysis waits,
then finds the row analysed), then from `NEW` the rule's status through `writeStatus`,
then the analysis and its `ANALYZER` comment. Any status but `NEW` is left as it is (a
vacancy applied to before its analysis). `reanalyze()` is the only other writer.

- `save()`: *find by the user's `applyUrl`* — none → create it in `NEW` and write the analysis
  (`created: true`); found without an analysis (intake took it in) → attach this one,
  and `fullText` when the row has none (`attached: true`); found with one → return it
  untouched (both `false`). The `(userId, applyUrl)` unique constraint is the real guard — a lost race on
  `create` (P2002) is caught and re-resolved to the existing row. MCP's `success` is
  `created || attached`. `saveMany` runs it per item: an item that throws a `DomainError`
  is reported in its place in the results, and the others are still saved.
- `submitAnalysis({ id, … })` / `submitAnalyses([...])` (≤ `ANALYSIS_BATCH_MAX` = 10,
  one transaction — one failure writes none): a vacancy that has an analysis →
  `AlreadyAnalysedError` (REST `409`, MCP `isError`), an unknown id →
  `VacancyNotFoundError` (`404`).
- `reanalyze([...])` (one transaction, one failure writes none): replaces the score and the
  recommendation, adds its `ANALYZER` comment and tags, moves the status by
  `statusAfterReanalysis`. A vacancy without an analysis → `NotAnalysedError`, an unknown
  id → `VacancyNotFoundError`, a blank comment → `InvalidApplicationInputError`.

A `fullText` sent with any of them only fills an empty text.

Rationale and the status table:
[ADR-0046](decisions/0046-reanalysis-is-explicit.md).

> **Breaks if you change it:**
> [ADR-0046](decisions/0046-reanalysis-is-explicit.md#what-this-constrains--breaks-if-you-change-it).

## `recommendation` input

English only, exact: `APPLY`, `APPLY_WITH_CAVEATS`, `SKIP` — the Prisma enum, on input
and in every filter. MCP checks it with `z.enum(Recommendation)`, REST with
`@IsEnum(Recommendation)`; `parseRecommendation()` in core is the last guard and throws
`InvalidRecommendationError` (a `DomainError`) on anything else.

> **Breaks if you change it:** accepting another spelling means mapping it on the way
> in — storing it raw is impossible (the DB enum can't hold it), and every filter
> (`@IsEnum`, the zod enum) compares against the English value.

## DB-level rules (not expressible in the Prisma schema DSL)

Added by hand in `--create-only` migrations — see
[`packages/core/prisma/README.md`](../packages/core/prisma/README.md).

- **The analysis CHECKs** (`20261003130100_vacancy_log_into_vacancy`,
  [ADR-0033](decisions/0033-unscored-vacancies-in-one-table.md)):
  `Vacancy_analysis_both_or_neither` — `("matchScore" IS NULL) = ("recommendation" IS NULL)`;
  `Vacancy_new_is_unanalysed` — `"status" <> 'NEW' OR "recommendation" IS NULL`.
  > Breaks if you change it: an insert or update that writes an analysis on a `NEW` row,
  > or one field of it, is rejected — `save()` creates the row unanalysed, moves it out
  > of `NEW`, then writes the analysis.
- **`matchScore` CHECK** (`20260909224918_add_match_score_check`):
  `CHECK ("matchScore" >= 0 AND "matchScore" <= 100)`. The app validates 0–100 too
  (DTO, MCP zod); the DB does not rely on it.
  > Breaks if you change it: widening the app-level bound without dropping the
  > constraint → inserts silently rejected by Postgres with a constraint error.
- **`pg_trgm` GIN index on `company`** (`20260909225003_company_trigram_index`):
  `list({ company })` filters with `contains` + `mode: 'insensitive'`, i.e.
  `ILIKE '%term%'`, which a b-tree can't serve. The extension is declared in
  `datasource.extensions = [pg_trgm]` (needs `previewFeatures =
  ["postgresqlExtensions"]`). `title` has the same index
  (`20260910205538_add_application_model`).
  > Breaks if you change it: removing `previewFeatures`/`extensions` from the
  > schema → `prisma migrate` wants to drop the extension and the GIN index;
  > company search falls back to a full scan.
- **`fullText` stays on the row** (not a 1:1 side table): Postgres TOASTs large
  `TEXT` out-of-line, and every read path except `getById` / `getMany` projects it out
  (`LIST_SELECT`), so queries that don't need it already don't pay for it. A side
  table would duplicate what TOAST does for free.
