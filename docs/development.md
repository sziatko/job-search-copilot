# Development

How to run Job Search Copilot locally, and the scripts that work on it. What the app is
and why it is shaped this way: the root [`README.md`](../README.md) and
[`architecture.md`](architecture.md).

## Getting started

Prerequisites: Docker (with Compose) and — for running scripts on the host —
Node 24. On Windows, both live inside WSL, and so does the clone: on a Windows drive the
containers miss file changes ([`architecture.md` § Dev stack](architecture.md#dev-stack-docker-compose)).

```bash
cp .env.example .env
cp .env.test.example .env.test  # npm test; it refuses any database but *_test
cp .env.e2e.example .env.e2e    # npm run test:e2e
npm install
npm run generate                # the Prisma client; npm install does not make it
docker compose up -d            # postgres + api + mcp + mcp-http + web + a core build watcher

# First run only: create the schema and the separate test database
npm run migrate:dev             # dev DB (job_search_copilot)
docker compose exec postgres psql -U postgres -c "CREATE DATABASE job_search_copilot_test"
npm run test:db:migrate         # test DB (job_search_copilot_test)
```

`npm test -- --project web` needs no database.

Signing in needs a Google or LinkedIn OAuth client (redirect URIs in `.env.example`)
and your email in `AUTH_ALLOWED_EMAILS`; a passkey can be added on `/settings` after
the first sign-in ([ADR-0034](decisions/0034-auth-better-auth-in-core.md)).

**The owner's fresh clone.** `git clone --recurse-submodules`: it also brings `.claude/`,
the Claude Code setup, a private submodule (a plain `git clone` works too, without the
setup). Then, after a new clone:

- `git -C .claude switch main` — a submodule starts on a detached HEAD, where a commit
  gets lost;
- `git config push.recurseSubmodules check` — it stops a push of a pointer to a commit
  `.claude` has not pushed;
- `.claude/settings.local.json` with `"syncClaudeAiSkills": false` — the shared
  `settings.json` does not honour the key, see `.claude/AGENT-SETUP.md`;
- the skills: `git clone https://github.com/<owner>/job-search-copilot-skills.git skills`
  (private; without it the skill↔MCP sync test in `apps/mcp` skips), then an empty
  `skills/.git/info/publish-guard-off` — that repo holds real data on purpose;
- `git config user.name` / `user.email` in each repo, if git has no global identity
  (the GitHub noreply address).

| Service | URL |
| --- | --- |
| Web | http://localhost:5173 |
| API | http://localhost:3000/api/v1 · health at http://localhost:3000/health · docs (Swagger UI) at http://localhost:3000/api/docs |
| MCP over HTTP | http://localhost:3001/mcp — OAuth: sign in on the web, then consent ([ADR-0035](decisions/0035-mcp-over-http-oauth-resource-server.md)) |
| Postgres | `localhost:5432` (`postgres` / `postgres`) |

The `mcp` container idles (`sleep infinity`); a session connects by `docker exec`
into it and running `npm run dev`. `mcp-http` serves the same tools over HTTP for remote
clients: `claude mcp add --transport http jsc http://localhost:3001/mcp`, or the
MCP Inspector with transport *Streamable HTTP* and that URL.

**API keys** ([ADR-0039](decisions/0039-api-keys-per-user.md)) — create one on
`/settings`; it is shown once. The stdio MCP acts as the key's owner and refuses to boot
without a valid one: `JSC_API_KEY=jsc_…` in the repo-root `.env` (mounted into the `mcp`
container; `apps/mcp/src/env.ts` loads it). The `env` of Claude Desktop's stdio server
config alone does not reach it: that config runs `docker exec`, so its `env` is set on
the host's `docker` process, not inside the container — to keep the key there, add
`-e JSC_API_KEY` to the `docker exec` arguments, which passes it through. A client
without OAuth reaches the HTTP MCP with `Authorization: Bearer jsc_…`
(`mcp-remote --header`). n8n's credential, the same header on the intake, analysis and
`/vacancies/unavailable` routes, holds a key too.

After a change to `core` or its schema, or a new dependency, the containers need a
restart or a rebuild: [`architecture.md` § Dev stack](architecture.md#dev-stack-docker-compose).

## Scripts (repo root)

| Command | |
| --- | --- |
| `npm run dev:api` / `npm run dev:mcp` | run a service on the host instead of in Docker |
| `npm run dev:mcp:http` | MCP over Streamable HTTP on the host (`MCP_HTTP_PORT`, behind OAuth; needs the API up) |
| `npm run mcp:inspect` | the [MCP Inspector](https://github.com/modelcontextprotocol/inspector) web UI over the MCP server (stdio, needs `.env`) — browse the tools and call them |
| `npm test` / `npm run test:watch` | Vitest across all workspaces (needs the test DB) |
| `npm run test:e2e` | Playwright end-to-end over its own api, web and `job_search_copilot_e2e` ([ADR-0037](decisions/0037-e2e-playwright.md)); not part of `npm test` |
| `npm run test:visual` | the visual tests (`e2e/visual.spec.ts`) in the Playwright Linux image, through `docker compose run visual`; extra arguments go to Playwright |
| `npm run test:visual:update` | the same, rewriting the baselines it differs from; the fallback for [CI's run](#testing) |
| `npm run test:scripts` | the tests of the scripts CI runs (`scripts/*.test.mjs`, `node --test`); not part of `npm test` |
| `npm run review:attest` | after a PR's reviews, sets its `review` status; `-- --migration-checked` when a migration is in the diff ([ADR-0043](decisions/0043-one-merge-gate-by-kind-of-change.md)) |
| `npm run screenshots` | retake the README's screenshots (`docs/screenshots/`) on the e2e seed, light and dark |
| `npm run seed` | reset the e2e database to the made-up seed (refuses any DB not named `*_e2e` / `*_test` / `*_demo`) |
| `npm run lint` / `npm run lint:fix` / `npm run format` | Biome |
| `npm run typecheck` | builds core first, then `tsc --noEmit` on core's specs, the apps and e2e |
| `npm run build` | build all workspaces |
| `npm run generate` | regenerate the Prisma client |
| `npm run migrate:dev` | create + apply a migration on the dev DB |
| `npm run test:db:migrate` | apply committed migrations to the test DB |
| `npm run db:pull` | replace the dev DB with a copy of the production one ([`deployment.md`](deployment.md#pull-the-production-database)) |
| `npm run studio` | Prisma Studio |

CI gives a PR what its kind of change needs ([ADR-0043](decisions/0043-one-merge-gate-by-kind-of-change.md)).
`.github/workflows/ci.yml` finds the kind and, unless it is docs alone, calls `verify.yml` (lint →
typecheck → test → test:scripts → build against a Postgres service) and `e2e.yml`
(`npm run test:e2e` and the visual tests in the Playwright image,
[ADR-0037](decisions/0037-e2e-playwright.md)). `.github/workflows/images.yml` builds the three
production images on a code PR; a code push to `main` and any push to a `phase-*` branch also
publish them to GHCR as `ghcr.io/<owner>/jsc-{api,mcp,web}:sha-<commit>`, plus `latest` on `main`.

Database and migration conventions:
[`packages/core/prisma/README.md`](../packages/core/prisma/README.md).

## Testing

How a test finds an element, in the web tests and the Playwright specs alike:

- **By role, label or text** — `getByRole`, `getByLabel(Text)`, `getByText`, narrowed with
  `within` or a parent locator. When nothing names the element, give the component the
  name a screen-reader user would want too (a labelled list or region, a control named
  for its row) rather than a test hook.
- **`data-testid` only where nothing accessible exists** — a number in a KPI tile, a
  funnel or fact row, a timeline step. A state shown only by style is a `data-*`
  attribute that names it (`data-source`, `data-compact`).
- **Never by CSS class.** Classes belong to styling and can be renamed without a test
  noticing.

A DB-backed test (core, api, mcp) makes its own users — `createUser()` in core,
`signIn` / `signedInAgent` / `createApiKey` in api — and its rows hang off them; cleanup
deletes only those users, and the rest goes by cascade. Files run in parallel on the one
test DB, so every delete, count and lookup a test makes filters by its user: a bare
`count()` or `findFirst()` sees another file's rows, and passes only when the file runs
alone. Why: [ADR-0015](decisions/0015-testing-strategy.md).

On Windows, run the tests, `npm run test:e2e` and `npm run screenshots` from a cwd with
an upper-case drive letter (`C:\…`). From a lower-case one (`c:\…`, what VS Code hands
its terminals) Node loads `react` and `react-dom` under two path spellings, two React
copies, and most web tests fail with `Cannot read properties of null (reading
'useContext')`. Vite dev's pre-bundle does the same in the e2e: `/applications` fails
with `… (reading 'useReducer')`.

`apps/web/src/styles.test.ts` holds the web's styling rules (`components/ui/README.md`,
"Styling a new page") by reading every source file as text, comments included.

Visual tests (`npm run test:visual`) compare every page, dialog and empty state with a
baseline PNG in `e2e/visual.spec.ts-snapshots/`, at a desktop and a phone width, light
and dark. They run only in the Playwright image (`e2e/Dockerfile`, the image CI's `e2e`
job runs in): font rendering differs on Windows and macOS, so a baseline from the host
would never match. Like `test:e2e`, they read core's `dist/` (the stack's `core`
watcher, or `npm run build --workspace=@job-search-copilot/core`).

When a change is meant to look different, CI takes the new baselines, on the pushed branch:

    gh workflow run e2e.yml --ref <branch> -f update_snapshots=true
    rm -r e2e/visual.spec.ts-snapshots    # the artifact holds the whole folder
    gh run download <run id> -n visual-baselines -D e2e/visual.spec.ts-snapshots

Open the changed PNGs in the diff and commit them on that branch.
`npm run test:visual:update` does the same locally, slowly. `npm run test:visual --
-g dashboard` narrows a run. A failed run's diffs are in `playwright-report/`
(`npx playwright show-report`), and in CI in the `playwright-report` artifact. A new page,
dialog or empty state gets a test there.

## Standards

What enforces what; the reasoning stays in the doc each row links.

| Layer | Enforced by | What it holds |
| --- | --- | --- |
| Merge gate | The `gate` job of `.github/workflows/ci.yml`, required by the GitHub ruleset on `main` | A pull request merges only with what its kind of change needs from CI green ([what it runs](#scripts-repo-root)). |
| Merge gate | The `review` commit status (`scripts/review-status.mjs`), required by the same ruleset | Code merges only at a reviewed SHA, or with only tests or docs since one; this stops forgetting, not a deliberate bypass ([ADR-0043](decisions/0043-one-merge-gate-by-kind-of-change.md)). |
| Guard test | `packages/core/src/isolation.spec.ts` | User B, handed user A's ids and data, finds and changes nothing of A's ([invariant 11](architecture.md#system-invariants)). |
| Guard test | `packages/core/src/db/for-user.spec.ts` | `forUser` scopes or refuses every operation, and `npm run typecheck` holds each service to the raw client as `Unscoped`. |
| Guard test | `apps/api/test/contract.e2e.spec.ts` | Every response the web parses passes the web's own zod schema against the real API ([invariant 5](architecture.md#system-invariants)). |
| Guard test | `apps/web/src/styles.test.ts` | The web's [styling rules](#testing) hold over every source file. |
| Guard test | `vitest.test-db.ts` | The core, api and mcp tests refuse to start unless `DATABASE_URL` names a `*_test` database. |
| Database | `CHECK` constraints | `matchScore`'s range and the shape of an analysis hold whatever the code does ([DB-level rules](domain-model.md#db-level-rules-not-expressible-in-the-prisma-schema-dsl)). |
| Database | `UNIQUE` constraints | `(userId, applyUrl)` keeps one row per posting per user, so a lost race cannot analyse a vacancy twice ([Analyze-once](domain-model.md#analyze-once)). |
| Database | The `jsc_app` role | On the server the api and the MCP server change rows only, no DDL ([the database roles](deployment.md#the-database-roles)). |
| No tool | The [invariants](architecture.md#system-invariants), the [ADRs](decisions/) and the [doc rules](README.md#writing-docs-and-comments) | What the rows above do not cover holds only because an author or a reviewer reads them. |
| Local | Hooks and review agents, in `.claude/AGENT-SETUP.md` | The owner's Claude Code setup, which a plain clone does not bring, adds a lint on edit and the reviews behind the `review` status. |

**Code that deletes data checks its target first** (the database name), as
`vitest.test-db.ts`, `resetToSeed` and `e2e/db.ts` do; never trust an env fallback.

## Secrets

- **Credentials live in untracked files.** The apps read env vars loaded at boot
  ([ADR-0007](decisions/0007-env-config-and-loading.md)); the values sit in `.env`,
  `.env.test` and `.env.e2e`, which `.gitignore` covers. Only their `*.example`
  templates, with fake values, are tracked.
- **If a key reaches a commit, rotate it first.** Rewriting history cleans up but does
  not help: the key has already been through clones, backups and caches.

## Gotchas

- **`npm test` can pass while `core` does not build.** Vitest strips types without
  checking them; `npm run typecheck` is the one thing that typechecks `core`, its specs
  included (`packages/core/tsconfig.spec.json` — the build leaves them out). Read a
  build's exit code, not its output files: `tsc` emits JS even when it fails.
- **`npm run typecheck` fails with EACCES on a Linux host** while the stack has run: the
  `core` watcher writes `packages/core/dist` as root. Run the script's `tsc -p …` chain by
  hand, with `--noEmit` for core's build too.
- **`npm run test:e2e` on a host without Chromium's system libraries** fails to start the
  browser. The Playwright image has them: `docker compose run --rm --build -e E2E_VISUAL=0
  visual vacancies` (the last words pick the specs).
- **`npm install -w <workspace> <pkg>` crashes** here (arborist, `reading 'location'`).
  Add the dependency to the workspace's `package.json`, then run `npm install` at the
  root.
- **A migration needs the `-w` form**: `npm run migrate:dev -w @job-search-copilot/core
  -- --name <name>`. Through the root script npm eats `--name`, and Prisma then waits
  on its prompt holding the advisory lock. More in
  [`packages/core/prisma/README.md`](../packages/core/prisma/README.md).
- **A Biome override replaces a rule's options, it does not add to them.** When two
  overrides in `biome.json` set `noRestrictedImports` for the same file, the later one's
  list is the only one that applies: a ban for all of `apps/web/**` is repeated inside
  the `pages/**` override and the `components/**`, `lib/**` one. A new ban goes into every override that
  covers its files. In a ban's `group`, `*` matches one path segment: `pkg/*` lets
  `pkg/dist/index` through, so a package is banned as `pkg` and `pkg/**`.
- **Vitest from Git Bash after `cd /c/...`** fails every web file with "Vitest failed
  to find the runner", or most web tests with "Invalid Chai property:
  toBeInTheDocument" (the drive letter's case). Run it from PowerShell, or from the
  default working directory.
- **`allowScripts` in the root `package.json` names exact versions.** An update that
  moves one of its packages blocks that package's install script until the entry is
  moved to the new version; `npm install-scripts ls` lists what is blocked.
- **`overrides.effect` in the root `package.json`** lifts `@prisma/config`'s exact pin
  (`3.20.0`, a ReDoS advisory) to a patched 3.x. Drop it once a Prisma release pins a
  patched `effect` itself (`npm view @prisma/config dependencies.effect`).
- **Vitest's first run can fail with "Failed to start forks worker"** — a cold-start
  timeout, not a test failure; the rerun passes.
- **A full visual run is slow on Windows** (vite dev over the bind mount), and the first
  one builds the image. Don't run `npm test` beside it: the load can time a screenshot
  out.
- **CSS is invisible to the web tests.** `index.css` never loads in jsdom, so layout,
  hover and placement need a browser (Playwright, `npm run test:e2e`, `npm run test:visual`).
- **MSW in the web tests:** a later `server.use()` wins, but inside one call the first
  handler wins; `passthrough()` sends the *real* request (to the dev API on :3000), it
  is not "try the next handler".
- **The MCP Inspector over HTTP:** `mcp-inspector --web --transport http --server-url
  http://localhost:3001/mcp`. Claude's connectors call from Anthropic's servers and
  cannot reach `localhost`: against the local stack, Claude Desktop uses stdio.
- **Better Auth logs an `ERROR` for every rejected API key**, and a "Base URL is not
  set" `WARN` once. Noise, not failures.
