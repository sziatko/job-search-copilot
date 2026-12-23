# Backlog

Work not yet planned into a phase, in two lists: **ideas** (what the app does not do
yet) and **improvements and fixes** (what exists and works wrongly, slowly or
awkwardly). A phase that takes an item deletes its section when the item is done; so
does an item that no longer applies.

## Ideas

### Public demo

Its own phase, when there is time for it. The same images, a separate database,
`DEMO_MODE=true`: an email + password sign-in that exists only in that mode, one shared
demo user who owns the seed, MCP / API keys / social sign-in off, a rate limit. Made-up
data only: the e2e seed, reset nightly by `resetToSeed`.

### `/profile` page

The candidate profile is a `ComingSoon` panel there. It needs a store, where the master
resumes would live ([Tailor a resume from the vacancy
page](#tailor-a-resume-from-the-vacancy-page)).

### Tailor a resume from the vacancy page

A button runs what the `resume-ats-tailor` skill does today. The posting text is in JSC
already; the master resumes are not — they move into `/profile` first.

### A UI for the status journal, and comment CRUD

The `StatusChange` journal and the `Comment` table exist; nothing shows the journal, and
comments can only be appended.

### Recent activity: every move, and a full table

The dashboard shows the pipeline moves and the triage moves (saved, declined, unavailable) of the
last 48 hours, and the card filters them by status (chips, one at a time). `NEW`, `NOT_REVIEWED` and `FILTERED_OUT` are not in it: intake and analysis write
them in large batches. Wanted: every move, wherever
it came from — the journal does not record a move's source yet — then a scrolling table
of the latest 100 with a status filter. Overlaps the journal UI above. `StatusChange` has
no `("createdAt" DESC, id DESC)` index (it costs on every write and walks other users' rows
first); measure one when the table is built.

### Collectors in the app, not n8n

After the demo, its own phase. Sources collected by code in this repo — versioned,
tested, configurable in the app — set up by a prompt: the profile says what to look for,
an AI turns it into each source's config. A sketch: an `apps/worker` workspace on a
schedule, one module per source, writing through `core`'s intake (invariant 1). JSON
APIs (justjoin.it, nofluffjobs) are easy; LinkedIn needs a hosted scraper; the email
flow can stay in n8n longest. Today the n8n workflows (recommendation emails, a LinkedIn
scraper) live outside the repo.

### AI scoring and the email flow in n8n

A cloud model in a separate n8n flow, writing through `POST /vacancies/analysis`; the
email-driven status updates move into n8n too. To design.

### Company exclusion list

Companies the user wants no vacancies from (a ban for some months, a rejection after an
interview). Edited in `/profile`, added in one click from a vacancy page. To decide: an
optional "until" date; whether an excluded company's postings land `FILTERED_OUT` or are
not stored; the analysis queue skips them. Matches through company aliases ([Company
aliases](#company-aliases)).

### Company aliases

One company under several names. Options: an alias table applied wherever names are
compared, or a `Company` entity the vacancies point to (bigger: intake, the MCP tools,
`/stats`). Then store the company key as an indexed column: today `companyMatchCounts`
(`company.ts`) reads every distinct company name on each list call.

### Catch duplicates intake misses

Many lately. Intake matches by url only (ADR-0033), so a posting with a new url comes in
again: the same role reposted, or with a slightly different title (`Senior Frontend
Developer` / `Senior Front-End Engineer (React)`) or company (`Acme` / `Acme Polska`). First look at a few real ones to see which kind
dominates. The idea: a fuzzy match is never discarded automatically — a separate posting
would vanish without a trace — so the analyzer catches them: an MCP tool
(`find_similar_vacancies`) returns candidates with the same `companyGroupKey` and a
similar title or text (`pg_trgm` `similarity()` is installed), the analyzer reads both
and decides whether it is the same offer. Today it already notices some and writes a
"duplicate" comment, nothing more. Wanted: the analyzer does not skip a duplicate on its
own — the user picks which one to apply through (LinkedIn over justjoin.it, say). It
scores the posting as usual and marks it with a tag "duplicate of #id", the comment saying
the other one's status (applied, rejected, not yet acted on); the user skips it. Open: when
the other one is already applied to, is a `SKIP` from the analyzer fine after all?
Optional, if exact copies dominate: a hash of the normalised `fullText` in an indexed
column, which `saveTexts` can treat as a sure duplicate — intake has no text, it arrives
after, by id. [Merging](#merge-duplicate-vacancies) covers a duplicate found
after both were acted on.

### Merge duplicate vacancies

Low priority. A merge action on the vacancy page or the company modal. To decide: what
moves to the main row (comments, the journal, a second url), and whether the other is
deleted or hidden.

### Score breakdown per criterion

Store each part of `matchScore` (technical match, location, growth, deal-breakers)
0–100: a child table written with the analysis, and replaced by a re-analysis
(invariant 2); `matchScore` / `recommendation` stay the headline. Touches the analyzer
skill, the MCP and REST analysis inputs, a web view.

### Filter by tag, and a tag with a date

Tags exist ([ADR-0042](decisions/0042-tags-written-by-anyone.md)); two uses are not built.
Filter a list by tag: one more field of the tables' filters modal
(`apps/web/src/components/filters`). A tag with an optional date ("chase on 3 Nov"), shown on
the dashboard when due.

A draft for the filter, to settle when it is planned as its own phase, after phase 13:

- On all three tables, in every `/inbox` tab: any vacancy can have a tag.
- The URL holds the tag's id, not its name, so a link survives a rename. The id of a deleted
  tag is ignored.
- One chip for the field: `Tags: remote, chase`.
- No migration: the tables, `GET /tags` and the web's `useTags` exist. No new filter in the MCP
  tools.
- Open: do several tags mean any of them, as Status and Recommendation do, or all of them?

### Live updates over WebSocket

Statuses change without the user (an email read by an agent). The server pushes the
change; the web updates without a reload.

### Google One Tap / FedCM

An existing Google session signs in by itself.

### GitHub sign-in

Plain OAuth 2.0, no `id_token`: the email comes from `/user/emails` (the primary,
verified one). Decide whether it is a trusted provider for account linking.

### Email sign-in (OTP or magic link)

Allows passkey-first sign-up and recovery when both social accounts are lost. Needs SMTP
or Resend.

### Turborepo / Nx

npm workspaces is enough for four packages. Wanted for learning, in its own phase; would
also answer [`core` dev-loop friction](#core-dev-loop-friction) below.

### Search from the top bar, on every page

The Search button sits in the toolbar of three pages (Inbox, Vacancies, Applications), and
each opens the same `SearchModal`. It is its own modal, so it belongs in the top bar once,
reachable from any page, the dashboard too; maybe named "Find" or "Quick search". Open:
the modal's Context scope (`context`, the page's statuses) needs a page that has one;
from the top bar it could follow the current route, or drop to "all" off those pages.

## Improvements and fixes

### The dashboard's skeleton does not match its content

While `/stats` loads, `DashboardSkeleton` does not look like the loaded page. On a wide screen the
placeholder of the funnel and Needs your review row is much shorter than the loaded row (about 330
against 700 px on an older build). So everything below it, Recent activity too, moves down when the
data comes. Seen by hand on `main`. The fix: each placeholder takes the shape and height of its loaded
card, on wide and narrow screens. To check it: Chrome's Layout Shift Regions, or a test that compares
the cards' boxes before and after the data.

### Sign out asks first

Sign out ends the session at one click, with no question. On a phone it becomes an icon button beside
Search and the theme toggle (card 7, search in the top bar), so a missed tap signs the user out. A
confirm dialog from `components/ui` ("Sign out?" with Sign out and Cancel), on every width; focus goes
back to the button on Cancel.

### A Dependabot security update that fails on the submodule

A security update of `minimatch` failed with `Cloning of submodule failed` for the private `.claude`
submodule, and the update was not applied. Dependabot has no access to that repo. Runs after the
submodule was added had passed, so the clone may not be the whole cause: read the run's log first.

### A tag name of invisible characters

`parseTagName` rejects spaces, tabs and NBSP, but `trim` and `\s` miss zero-width and filler
characters such as U+200B, so such a name is accepted and the chip looks nameless. Seen in a direct
call on core's `dist/`, not over HTTP. The check belongs there, since every write of a name passes
through it; it must reject only and not strip, or an emoji joined by a ZWJ breaks.

### A rejected item in `save_vacancies_batch`

Its error does not say which item stopped the batch, so the caller sends all of it again,
every `fullText` included; that is safe by `applyUrl`, only costly. Checking the names at the
top of `saveMany` would stop a bad name before anything is written. A resend also misses the
first row when `applyUrl` is not http (`z.url()` takes `mailto:`): `save()` keys such a row on
a `tracker://` URL with the date in it, so past UTC midnight it makes a second vacancy.

### Security leftovers

Found by the 2026-10-27 security review and left as they are. The API parses JSON bodies
up to 5 MB before its guard runs (the MCP parses after auth): a 100 KB default with 5 MB
only on intake and save would close it. `companyGroupKey`'s place-suffix loops are
bounded only by the input caps. Swagger is gated on `NODE_ENV !== 'production'` and
`NODE_ENV` defaults to `development`, so an api started without it serves `/api/docs`
(the production image sets it). Postgres sits on the shared `web` network (the infra
repo) rather than one only its clients join.

### Uptime monitoring

Nothing notices when prod is down: healthchecks.io watches only the nightly backup. An
outside check of `jsc.<domain>` and `jsc-mcp.<domain>` (a healthchecks.io HTTP check, or
UptimeRobot) that emails when either stops answering. The api's `/health` sits outside
the `/api` path Caddy routes: from outside, `/health` is the web's `index.html` (200
whatever the api does) and `/api/health` a 404 — the check needs the api's health under
`/api`, or a keyword match.

### A deploy that did not happen goes unnoticed

Seen 2026-10-30, three merges in two minutes: one deploy failed in `deploy.sh`'s
`docker compose pull` (a GHCR connection reset), and the newest was cancelled by the
`deploy` concurrency group ("a higher priority waiting request"), so `main` was ahead of
prod until a manual re-run. GitHub emails a failure, not a cancel. Options: a retry
around the pull; a check that the deployed `JSC_TAG` is `main`'s head (a scheduled
workflow, or the uptime check above), which catches a cancel and a failure alike.

### `core` dev-loop friction

A `core` edit needs a rebuild and an app restart. Candidates: tsconfig `paths` → `src`
with an swc / tsx runner, or TS project references.
[ADR-0003](decisions/0003-core-consumed-as-dist.md).

### npm updates

Nothing reminds of a new major: `dependabot.yml` watches only GitHub Actions and Docker,
and Dependabot opens npm PRs only for security fixes. Either `npm` in `dependabot.yml`
(weekly, grouped, majors in their own PR) or an `npm outdated` pass now and then.

First, one PR, no migration: `npm audit fix` — `cross-spawn` 7.0.6 is **critical**
(command injection on Windows when spawning a batch file; via `prisma`'s `@prisma/dev`
and the MCP SDK; prod is Linux, dev is Windows) — and `npm update` for the patches and
minors behind on 2026-12-01: Biome, TanStack Query and Virtual, `better-auth`,
`@nestjs/*`, `vite`, `vitest`, `jose`, the `@types`. Bumping Biome may surface new lint
findings.

Behind, one migration per PR: `typescript` 7, `msw` 3, `jsdom` 31,
`@testing-library/jest-dom` 8, `dotenv` 18, `unplugin-swc` 2; `prisma` 8 (`latest` is an
RC), see [Prisma 8: `forUser`, and which ORM](#prisma-8-foruser-and-which-orm). TypeScript
7 is the big one — every workspace.

### Prisma 8: `forUser`, and which ORM

Prisma 8 drops `$extends`, which `forUser` (ADR-0038) stands on, so moving off Prisma 7
rewrites it either way. That is the moment to compare, not before: Prisma 8 (typed raw
SQL, RLS policies in the schema), Drizzle and Kysely (both write a filtered aggregate like
`count(*) FILTER (WHERE …)`, which Prisma's query API cannot). The cost of leaving Prisma:
the services in `core`, Better Auth's adapter, the migration history and the tests.

### MCP SDK v2

The SDK is split into v2 packages (`@modelcontextprotocol/server`, `/express`, `/node`).
Moving touches every `*.tools.ts`, `server.ts`, `http-app.ts` and the tests.

### `record_application` by name meets old filtered-out rows

Every vacancy is a candidate for `record`, the never-analysed `FILTERED_OUT` ones
included, and a role reposted under a new link is two rows with one name (intake matches
by url only), so `AmbiguousVacancyMatchError` fires more often than it should. Nothing is
lost — the error lists the ids, the agent retries with `vacancyId` — but it costs a
round-trip. Fix: among several matches, prefer analysed rows, or rows not
`FILTERED_OUT`.

### TanStack Form

At the first genuinely complex form. [ADR-0020](decisions/0020-web-router-tanstack.md).

### A tip bubble on the top visible row is clipped

The scroll box cuts it. Flip it below the control there; needs `useVirtualRows` to
expose the row's offset.

### The full `npm test` stalls now and then

An api `beforeAll` or a web `findBy*` times out under load and passes on a rerun. No
cause found; the api `hookTimeout` is raised to 30 s meanwhile.

### `isolate: false` in vitest: prove or drop

Every project turns per-file isolation off for a speed-up measured once (the root
`vitest.config.mts` says how much), at the price of state leaking between files —
re-measure, and drop it if the gain is small or it turns out to cause the stalls above.

### Keyset paging for the nullable sorts

Under a sort by score or recommendation Prisma pages in memory, reading every row after the
cursor, on both lists — the `Limit:` comment on `keepCursorRow` (`packages/core/src/db/paging.ts`)
names the ceiling; a hand-written keyset on (sort key, id) reads one page.

### A `contracts` package for api, mcp and web

One Prisma-free workspace of zod schemas the three apps share would end the hand-written
duplication that [ADR-0012](decisions/0012-web-hand-written-contract.md) accepts and
invariant 5 states, so both are rewritten with it.

### Local sign-in without an OAuth client

Signing in locally needs a Google or LinkedIn OAuth client; a dev script could mint a
session cookie for a local user the way `sessionCookie` in `e2e/session.ts` does.

### Biome rules left off

`noImportCycles` reports 125 cycles, every one through `router.tsx`: the router imports
the pages and the pages import their routes from it (code-based routing), so turning it
on means file-based routing or the routes in a module of their own.
`noUndeclaredDependencies` reports 92, all false: `vitest` and the e2e imports are
declared in the root `package.json`, and the rule reads only the nearest one. The
complexity group (`noExcessiveCognitiveComplexity` and the like) is untried; at `warn`
first.

### Dead code and unused exports

Nothing finds them: Biome sees one file at a time. knip in CI, across the workspaces: a
step in `verify`, so a `code` PR's `gate` fails on it. Not a fourth review, since a yes/no
check costs no tokens in CI. One manual run in phase 10 found ten names exported but used
only in their own file. What blocks it:

- `knip@latest` crashed locally on Windows (an oxc-parser `ArrayBuffer` allocation);
  `knip@5` ran. Try latest on CI's Linux first, before pinning anything.
- False positives without a `knip.json`: the `e2e` entry points (run with `-c e2e`) and
  the `.claude` submodule.
- It sees no unused class members in `core`: a package other workspaces import counts
  its whole API as used. A dead service method stays a grep, or a review finding.

### Migrations are not linted

A migration that locks a table or drops a column in one go passes review unseen. squawk
on `packages/core/prisma/migrations` in CI.

### `noUncheckedIndexedAccess`

Off in every tsconfig, so `arr[i]` and `record[key]` type as never `undefined`. Turning
it on flags every index read at once; one workspace at a time.

### `estimationComment`

The analysis's text is sent as `estimationComment` and stored as the `ANALYZER` comment;
the name says neither. A rename reaches REST, MCP, the skills and n8n at once.

### One status code for "already done"

Applying twice is `AlreadyAppliedError` → 422; analysing twice is `AlreadyAnalysedError`
→ 409 (`apps/api/src/common/domain-exception.filter.ts`). A caller handles the same case
two ways.

### List limits differ

`GET /vacancies` takes `limit` up to 100, `GET /applications` up to 500 (their DTOs, and
MCP's `pagination` the same), with different defaults in core.

### An accessibility audit of the web app

The page's body has been the `<main>` landmark since `View` became one; nothing has checked the
rest. Audit it: landmarks, headings, names of icon buttons, focus order, contrast in both themes.
An automatic check in e2e (axe) may find most of it; try it on one page first, and keep the fixes
and the new check as separate changes.
