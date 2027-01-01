# Architecture

## What the system is

A personal job-search tool. Vacancies come in unscored (n8n workflows through
`POST /vacancies/intake`, then their text by id through `POST /vacancies/text`, or Claude
saving one) and are analysed **elsewhere** — by
Claude over the MCP tools, driven by the owner's skills, which are not part of this
repo — producing a match score, a recommendation, and reasoning. This repo is the
plumbing around that output: somewhere to store each vacancy, and a UI to work
through them from *new* to *applied* or *declined*, then through the pipeline.

Several users in one database, each signed in with Google / LinkedIn / a passkey and
seeing only their own vacancies ([ADR-0038](decisions/0038-multi-user-shared-schema.md));
sign-up is limited to an allowlist. Developed on Docker Compose on a laptop, Postgres
in a container; runs on one VPS ([`deployment.md`](deployment.md)).

## The four packages

```
packages/core   ── domain layer: Prisma schema/client, the services,
                   the status rules, auth, DomainError types.
                   Framework-agnostic — no @nestjs/*, no MCP SDK.
      ▲     ▲
      │     └───────────────┐
apps/api (NestJS REST)      apps/mcp (MCP server, stdio + HTTP)
      ▲                            ▲
      │ HTTP /api/v1               │ stdio (per Claude Desktop session), or
      │                            │ Streamable HTTP /mcp + an OAuth token from api
apps/web (React SPA)        Claude (the owner's skills)
```

| Package | Responsibility | Depends on |
| --- | --- | --- |
| [`packages/core`](../packages/core/README.md) | The only database client: the schema and migrations; `VacancyService`, `ApplicationService`, `VacancyIntakeService`, `StatsService`; `writeStatus`, the only writer of status; the timeout rule; the `DomainError`s; Better Auth and API keys. | `@prisma/client`, `pg`, `better-auth` |
| `apps/api` | Thin NestJS transport over the core services, for the web app and n8n: DTO validation, versioned routes, a health check. | `core`, `@nestjs/*`, `class-validator` |
| `apps/mcp` | Thin transport over the *same* services, as tools for Claude ([ADR-0010](decisions/0010-mcp-server-factory.md)). | `core`, `@modelcontextprotocol/sdk`, `express`, `jose`, `zod` |
| `apps/web` | React SPA that talks to `apps/api` only, through its **own** hand-written schema of the API — it never imports `core`. | `react`, `@tanstack/react-query`, `@tanstack/react-router`, `zod` |

`apps/mcp` has one `createServer()` and two entrypoints: `src/index.ts` (stdio, as the
owner of `JSC_API_KEY`) and `src/http.ts` (Streamable HTTP, an OAuth 2.1 resource server or
an API key — [ADR-0035](decisions/0035-mcp-over-http-oauth-resource-server.md),
[ADR-0039](decisions/0039-api-keys-per-user.md)).

`apps/web` sits in an app shell, routed by `@tanstack/react-router`: `/` dashboard,
`/vacancies`, `/vacancies/$id`, `/applications`, `/inbox`, `/profile`, `/settings`, plus
`/login` and `/consent` (the OAuth consent page) ([ADR-0024](decisions/0024-web-shell-and-theme.md)).

Rationale for this split: [ADR-0001](decisions/0001-monorepo-npm-workspaces.md)
(monorepo), [ADR-0002](decisions/0002-core-shared-domain-layer.md) (core as the
shared domain layer), [ADR-0004](decisions/0004-one-service-two-transports.md) (two
transports over one service).

### Inside `packages/core/src`

Folders by feature, as `apps/api` is laid out. One public surface: `src/index.ts`,
which is all the apps import (`@job-search-copilot/core`); no folder has an index of
its own.

```
src/
  index.ts           the package's exports
  db/                Prisma client, forUser scoping, paging, LIKE escaping
  domain/            rules shared by more than one feature: errors, status (writeStatus,
                     the timeout rule), recommendation, url, identity, company, comments,
                     posting text
  vacancies/         VacancyService and its types
  applications/      ApplicationService and its types
  intake/            VacancyIntakeService: intake, and the posting text by id
  stats/             StatsService
  auth/              Better Auth, API keys
  seed/              the made-up seed and resetToSeed
```

A new file goes into the folder of the one feature that uses it; once a second feature
needs it, into `domain/`; plumbing over Prisma with no domain meaning, into `db/`. A
spec sits next to its file; `isolation.spec.ts`, across every service, stays at the
root.

### Inside `apps/web/src`

```
src/
  main.tsx, App.tsx  boot and the providers; router.tsx is the route tree
  index.css          the design tokens (@theme), the custom variants (narrow,
                     rail, compact, …), the base styles; no component classes
  pages/<route>/     one folder per route: the page, the sections it is split
                     into, its hooks, its own components/
  components/ui/     the UI library: primitives that own their styles
  components/<feature>/  domain widgets more than one page shows: the vacancy
                     table and dialogs, the status tags and selects
  components/        the shell (RootLayout.tsx, shell/), the icons, the
                     virtualized rows
  lib/<feature>/     each API resource's zod schemas (types.ts), calls (api.ts),
                     labels (constants.ts), and the hooks pages share
  lib/               the rest that is not UI: the HTTP helper (api.ts), the
                     cursor-paged query (useInfiniteList.ts, ADR-0030), the row
                     mutation, the query keys, each route's title, which is the
                     browser tab's too (routeMeta.ts)
```

**A page imports only from its own folder, `components/` and `lib/`** — never from
another page; and `components/` and `lib/` never import a page. What a second page
needs moves out to one of them. Biome's `noRestrictedImports` enforces both
(`biome.json`): inside `pages/`, no `@/pages/…` and no relative path that climbs into a
sibling folder.

**A file is split by job, not by length**: one that holds several sections, its own
data writes beside its markup, or a near-copy of a sibling. A page's sections are files
beside it (`pages/vacancy/Header.tsx`, `Timeline.tsx`, …); its queries and mutations
are a hook there (`useSettings.ts`). A large file of one uniform kind (`icons.tsx`,
`router.tsx`) stays whole.

**The UI is built from `components/ui`.** Markup starts from a primitive there, and a
piece more than one page needs becomes one — never a new component class in
`index.css`. How to use one and how to add one:
[`apps/web/src/components/ui/README.md`](../apps/web/src/components/ui/README.md).

## Request lifecycles

**Analyzer saves a vacancy** (the write path):

```
Claude analyses a vacancy (a skill, not in this repo)
  → calls MCP tool save_vacancy (apps/mcp/src/vacancies/vacancies.tools.ts)
  → VacancyService.save()  (packages/core)
      → findUnique by applyUrl
          → analysed?    return { created: false, attached: false, vacancy }   (analysis discarded)
          → unanalysed?  writeAnalysis() → { created: false, attached: true, vacancy }
          → new?         create (NEW) → writeAnalysis() → { created: true, attached: false, vacancy }
  → tool returns { success: created || attached, vacancy: { id, company, title } } as JSON text

The analysis queue: list_vacancies({ status: ['NEW'], hasText: true })
  → get_vacancies_batch → submit_analyses_batch → VacancyService.submitAnalyses()
      → writeAnalysis() per item, one transaction

A re-analysis, when the user asks: reanalyze_vacancies → VacancyService.reanalyze()
```

**User works through the list** (the read/update path):

```
apps/web  useVacancyRows()  (TanStack Query)
  → GET  /api/v1/vacancies?limit=100        → VacancyService.list()
  → PATCH /api/v1/vacancies/:id/status     → VacancyService.updateStatus() → writeStatus()
        (optimistic cache update in the hook; rollback on error; invalidate on settle)
```

**User records an application**:

```
apps/web  ApplyDialog "mark as applied"  →  POST /api/v1/vacancies/:id/apply { salaryInApplication?, ... }
apps/mcp  record_application { company, title, ... }
  → ApplicationService.record()   (packages/core, one transaction)
      → find the vacancy: by id / by applyUrl / by (company,title): the only match, or
        the only one not FILTERED_OUT, DECLINED or UNAVAILABLE;
        none → VacancyNotFoundError, nothing written (never creates)
      → writeStatus(APPLIED), only from a triage status: already in the pipeline, or
        another record got there first → AlreadyAppliedError
      → then writeStatus(status) if recorded further along
        (each a StatusChange row + the status / statusChangedAt cache)
      → set salary / tailored-CV and cover-letter flags; add the comment as a USER Comment
  → REST answers 204 (the web refetches); MCP gets { success, application: { id, company, title } }
```

Both transports call the same core service methods; there is no business logic in
`apps/api` or `apps/mcp` beyond input validation and shaping the response. See
[`contracts.md`](contracts.md) for the exact surfaces.

## Dev stack (Docker Compose)

`docker-compose.yml` runs: `postgres`, a `core` build watcher (`tsc --watch`),
`api`, `mcp`, `mcp-http`, `web`. One more, `visual`, starts only on
`npm run test:visual`: the visual tests in the Playwright image
([ADR-0037](decisions/0037-e2e-playwright.md)).

- **File watchers use file events, not polling.** The repo sits on a Linux filesystem
  (on Windows, inside WSL), where a change on the host reaches the containers as an
  event. `tsc --watch` and `nest start --watch` watch a file's folder, not the file
  (`watchOptions` in `tsconfig.base.json`): a `git switch` replaces the file, and a
  watcher tied to the old one can miss the next edit.
  > **Breaks if you change it:** `watchFile` back to TypeScript's default → after a
  > `git switch`, some edits silently don't rebuild. The repo on a Windows drive → no
  > events, so no rebuilds or HMR.
- **`mcp` idles** on `sleep infinity`. A fresh container takes 15–20s, most of it
  Docker filling the `node_modules` volumes — too close to Claude's ~30s MCP connect timeout.
  A session `docker exec`s into the already-running container and starts its own
  `npm run dev` (the container's workdir is `apps/mcp`).
  > **Breaks if you change it:** giving `mcp` a real long-running `command` →
  > only one MCP session at a time, and `docker exec`-based session startup no
  > longer applies.
- **`mcp-http` is MCP over HTTP** on port 3001 (`npm run dev:http`), a service of its
  own so a crash there never touches stdio. It fetches the API's JWKS at
  `AUTH_URL=http://api:3000` — inside a container `localhost` is the container — while
  the tokens' issuer stays `${BETTER_AUTH_URL}/api/auth`, the public URL.
- **The apps don't watch `core`'s `dist/`.** They run `core`'s compiled output, and
  their watchers don't see it change ([ADR-0003](decisions/0003-core-consumed-as-dist.md)).
- **Healthchecks gate startup.** `api` and `mcp` wait for `postgres`'s `pg_isready`;
  `web` waits for `api`'s `/health` ([ADR-0016](decisions/0016-docker-dev-stack-and-ci.md)).
- **Each service has its own `node_modules` volume**, not shared, and `core`, `api`,
  `mcp` and `mcp-http` regenerate the Prisma client into theirs on start.

So, after a change to:

- `packages/core` code or `schema.prisma` (a migration included) →
  `docker compose restart core api mcp mcp-http`. A missed regeneration shows as an
  `@IsEnum(<NewEnum>)` DTO crashing on boot, or a 400 / 500 on a new enum value.
- a dependency → `docker compose up -d --build`, then `docker compose up -d -V`: a
  recreated container keeps its old anonymous `node_modules` volume unless `-V`
  renews it.

## System invariants

The load-bearing assumptions. Each links to the section or ADR that owns it.

1. **`packages/core` is the only database client.** `apps/api` and `apps/mcp`
   reach the DB *only* through `core`'s services. A
   query written in a controller or a tool handler is a bug; Biome's
   `noRestrictedImports` rejects `@prisma/*` and `pg` imports there. The exception is
   `/health`'s `SELECT 1` (`apps/api/src/health/health.controller.ts`): it reads no
   user's data. Auth is another door: the Better Auth instance `createAuth` builds in `core` on `core`'s client; the
   apps mount it, never build their own.
   → [ADR-0002](decisions/0002-core-shared-domain-layer.md),
   [ADR-0034](decisions/0034-auth-better-auth-in-core.md)
2. **A stored analysis is replaced only by an explicit re-analysis.** A vacancy can exist
   before its analysis (status `NEW`, `matchScore` and `recommendation` both `null`). A
   first analysis never overwrites one — `writeAnalysis` in `vacancy.service.ts`
   (`save()`, `submitAnalysis`) is a conditional write (`recommendation IS NULL`);
   `save()` returns an analysed row for a given `applyUrl` untouched, `submitAnalysis`
   refuses one (`AlreadyAnalysedError`). `reanalyze` alone replaces one, and refuses a
   vacancy without (`NotAnalysedError`): a queue run or a retry must never reach it.
   Both fields or neither, and never on a `NEW` row: two DB CHECKs.
   → [ADR-0046](decisions/0046-reanalysis-is-explicit.md),
   [ADR-0033](decisions/0033-unscored-vacancies-in-one-table.md),
   [`domain-model.md`](domain-model.md)
3. **`recommendation` is the analyzer's; `status` is the user's.** They are
   independent axes and neither is derived from the other, and they have disjoint
   writers: `save()` / `submitAnalysis()` / `reanalyze()` (through `storeAnalysis`) alone
   write the analysis fields — `record()` creates no vacancy
   ([ADR-0045](decisions/0045-record-finds-never-creates.md)); `writeStatus()` alone
   writes `status` + `statusChangedAt` and the `StatusChange` journal, in one
   transaction, a new vacancy's first `NEW` (`firstStatus`) aside. **Three
   exceptions**, none from `DECLINED` or a pipeline status: a first analysis moves a
   vacancy out of `NEW`, through `writeStatus()` in the transaction that writes it —
   `SKIP` → `FILTERED_OUT`, else `NOT_REVIEWED` (`statusAfterAnalysis`, in `core`, never
   in an agent); a re-analysis moves it between those two, only when it is where the old
   recommendation puts one (`statusAfterReanalysis`) — even if the user moved it there
   (ADR-0046 § Consequences); and `markUnavailable` moves a closed posting from
   [the queue](domain-model.md#glossary) to `UNAVAILABLE`, any other row skipped
   ([ADR-0040](decisions/0040-machine-moves-queue-to-unavailable.md)).
   → [`domain-model.md`](domain-model.md),
   [ADR-0029](decisions/0029-one-vacancy-table.md),
   [ADR-0033](decisions/0033-unscored-vacancies-in-one-table.md),
   [ADR-0046](decisions/0046-reanalysis-is-explicit.md)
4. **`recommendation` is stored canonical-English.** Only the English enum is
   accepted on the way in (`parseRecommendation`, the MCP and REST validators). Every
   filter/enum downstream assumes English. → [`domain-model.md`](domain-model.md)
5. **The web app's API contract is a hand-written zod schema**, not a `core`
   import. `core` pulls in Prisma/pg and must never enter the browser bundle; Biome's
   `noRestrictedImports` rejects a `@job-search-copilot/core` import in `apps/web`.
   → [ADR-0012](decisions/0012-web-hand-written-contract.md)
6. **`apps/api` disables Biome's `useImportType`.** NestJS DI + `class-validator`
   need types used in decorated positions to be *runtime* imports. Turning the
   rule back on silently breaks DI. → [ADR-0014](decisions/0014-biome-and-nest-di-import-type.md)
7. **Tests run against a real `job_search_copilot_test` database**, files in parallel,
   each test cleaning up only its own users' rows; integration tests, not Prisma mocks.
   → [ADR-0015](decisions/0015-testing-strategy.md)
8. **Env is loaded by the app entrypoint, validated at boot.** `packages/core`
   does not load `.env`; a missing/invalid var fails startup with a readable
   message. → [ADR-0007](decisions/0007-env-config-and-loading.md)
9. **Every REST route is closed by default.** A global guard
   wants a session; anonymous access is explicit (`@AllowAnonymous()`: `/health` and the
   OAuth metadata at `/.well-known/…`), machine access is explicit (`ApiKeyGuard` on each
   domain controller's class, beside an `@AllowAnonymous()` that hands the check to it —
   session or key; a new controller takes no key until it says so).
   An anonymous route has no user to scope its queries to (invariant 11).
   → [ADR-0034](decisions/0034-auth-better-auth-in-core.md),
   [ADR-0039](decisions/0039-api-keys-per-user.md)
10. **No real job-search data in the repo.** The repo is public; the dev DB holds the
    owner's real search. Code, tests, fixtures, docs and commit messages use made-up
    companies, ids, rates and counts (`Acme`, `3912345678`, `100 PLN/h`), never ones
    copied from the dev DB, a log or a mailbox. Git keeps what was ever committed, so a
    leak means rewriting history. The owner's personal skills, which do hold real data,
    live in a separate private repo cloned into the gitignored `skills/`.
11. **Every domain query is scoped to its user.** `Vacancy`
    has a `userId`; core's services take it as their first argument and query only
    through `forUser(db, userId)`, which adds the owner to every `Vacancy`, `Comment`,
    `StatusChange`, `Tag` and `VacancyTag` query and throws on any other model. The
    services hold the raw client as `Unscoped` (`$extends` only), so a query on it does
    not compile — one would read every user's rows. Another user's row answers like a
    missing one (404, never 403). A tag link cannot cross users even past `forUser`: its
    two foreign keys share one `userId`.
    → [ADR-0038](decisions/0038-multi-user-shared-schema.md),
    [ADR-0039](decisions/0039-api-keys-per-user.md),
    [ADR-0042](decisions/0042-tags-written-by-anyone.md)
12. **The web UI is built from `components/ui`; a page never imports another page.** A
    page's markup comes from the primitives there, which own their styles; no new
    component class goes into `index.css`. Nothing fails when a page styles a
    `<button>` by hand — it just drifts from every other one. The import rule is the
    one part a tool checks (Biome's `noRestrictedImports`).
    → [Inside `apps/web/src`](#inside-appswebsrc),
    [`components/ui/README.md`](../apps/web/src/components/ui/README.md)
