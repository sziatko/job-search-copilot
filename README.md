# Job Search Copilot

A personal tool for running a job search. Vacancies come in from job boards and
recommendation emails, or straight from a chat with Claude. Claude scores each one
against my profile (a match score, a recommendation and a short review), and this app
keeps them: one place to triage what is worth applying to, and to follow each
application from *applied* to an offer or a rejection.

**In daily use since October 2026, and still growing.** It covers what my own job
search needs: keeping vacancies, triaging them and tracking applications. The analysis
happens in Claude; the app organises, tracks and lets me review fast.
New parts come as I need them — see the [roadmap](#roadmap).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dark.png">
  <img alt="The dashboard: counters, the pipeline funnel, and the vacancies that need a review" src="docs/screenshots/dashboard-light.png">
</picture>

<details>
<summary>More screens</summary>

**Analyzed vacancies** — score, recommendation and the review, tags, and one-click triage.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/vacancies-dark.png">
  <img alt="The vacancies table" src="docs/screenshots/vacancies-light.png">
</picture>

**One vacancy** — the status history, the posting, tags, comments from me and from Claude.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/vacancy-dark.png">
  <img alt="A vacancy page" src="docs/screenshots/vacancy-light.png">
</picture>

**Application tracker** — every application by pipeline stage, with the salary, whether a
tailored CV and a cover letter went out, and the ones gone quiet for 30 days.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/applications-dark.png">
  <img alt="The application tracker" src="docs/screenshots/applications-light.png">
</picture>

**Inbox** — new vacancies waiting for Claude to score them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.png">
  <img alt="The inbox" src="docs/screenshots/inbox-light.png">
</picture>

</details>

All the data in the screenshots is made up.

## How it works

Vacancies get in two ways:

```
 1. Collected                              2. From a chat with Claude
 job boards, recommendation emails         a link, a posting or a whole list
          │ n8n workflows                           │ Claude scores it right in the chat
          ▼                                         ▼
 POST /api/v1/vacancies/intake             MCP: save_vacancy / save_vacancies_batch
 with an API key; lands unscored (NEW)     lands already scored
          │                                         │
          ▼                                         │
 Claude, over MCP: picks up the NEW ones,           │
 scores them, submits the analyses                  │
          │                                         │
          └────────────────────┬────────────────────┘
                               ▼
              PostgreSQL, through packages/core only
                               ▼
              Web app: triage — apply, decline, save for later
                               ▼
              Application pipeline: applied → action needed ⇄ awaiting → interview → offer
              (Claude can move a status when a reply email comes in)
```

A vacancy has two independent fields: the **recommendation** is Claude's opinion and
changes only when I ask for a re-analysis; the **status** is mine.
More in [`docs/domain-model.md`](docs/domain-model.md); the words the docs use are in its
[glossary](docs/domain-model.md#glossary).

Two parts live outside this repo, because they hold personal data and are set up by
hand: the n8n workflows that collect vacancies, and the Claude skills that score them
against my profile. Anything that can call the REST API with a key, or talk MCP, can
feed the app instead.

## Features

- **Dashboard** — counters, a funnel from logged to interview, where the rest dropped
  out, the top recommended vacancies not yet reviewed, and the status changes of the last
  48 hours. A row in these two lists opens its vacancy.
- **Search** — on every page, from the top bar: by company, title or `#id`. On a list page
  it can stay within that page's statuses.
- **Vacancy tables** — infinite scroll, sorting and filters by date, score, recommendation
  and status, one-click triage, and a company's other vacancies, with their salaries, in a
  modal.
- **Tags** — in ten colours, added by hand on any row or vacancy page, or by Claude
  with its analysis.
- **Overruling the analyzer** — a vacancy Claude filtered out can still be applied to or
  saved, from the inbox or its page.
- **Application tracker** — pipeline stages, salary, tailored-CV and cover-letter
  flags, comments that keep their line breaks, and a 30-day timeout for applications
  nobody answered.
- **MCP server** — tools so Claude can save vacancies scored in a chat, read the
  queue, submit analyses, record applications and move statuses. Over stdio, or Streamable HTTP with OAuth 2.1.
- **REST API** — documented with Swagger UI; every route closed unless marked
  otherwise.
- **Sign-in** — Google, LinkedIn or a passkey; sign-up limited to an allowlist.
- **Several users** — each sees only their own vacancies; per-user API keys for n8n and
  MCP. Passkeys, API keys and the apps connected over MCP are managed on a Settings page.
- Light and dark theme; works on a phone.

## Architecture

An npm-workspaces monorepo:

| Package | What it is |
| --- | --- |
| [`packages/core`](packages/core/README.md) | The domain layer and the only database client: Prisma schema and migrations, the services, the status rules, auth (Better Auth) and API keys. |
| `apps/api` | NestJS REST API (`/api/v1`) for the web app and n8n. |
| `apps/mcp` | The MCP server: the same services as tools, over stdio and Streamable HTTP. |
| `apps/web` | React SPA: dashboard, tables, the vacancy page, the inbox, settings. |

Stack: TypeScript, Node 26, PostgreSQL 17, Prisma 7, NestJS 12, React 19, Vite,
Tailwind, TanStack Router and Query, zod, Better Auth, the MCP TypeScript SDK; Vitest
and Playwright for tests; Biome; Docker Compose; GitHub Actions.

The system map is in [`docs/architecture.md`](docs/architecture.md).

## Quick start

```bash
cp .env.example .env            # then fill in the auth values
npm install && npm run generate
docker compose up -d
npm run migrate:dev
```

Then open http://localhost:5173. Signing in needs a Google or LinkedIn OAuth client and
your email in `AUTH_ALLOWED_EMAILS`. The full guide — test databases, the MCP server,
API keys, every script — is in [`docs/development.md`](docs/development.md).

## How it's built

I build this with [Claude Code](https://claude.com/claude-code) as a pair programmer.
The repo is set up so an AI agent can work on it for weeks without losing the thread:

- **Phases and steps.** Each phase is planned as steps that can be finished and checked
  one at a time. One step per session; the step brings its own tests and is ticked only
  after the full test suite passes in that session. Several steps can run in a row: a
  heavy one in a fresh subagent, a light one in the main session, which checks and
  commits each.
- **A software factory for small tasks.** A task with clear acceptance criteria goes
  through my own pipeline: an agent builds it in a separate worktree, the checks and a
  panel of review agents judge the result, acceptance tests the builder never saw decide,
  and I review the pull request. The factory lives in private repos.
- **Decisions on record.** Every decision that other code depends on is an ADR in
  [`docs/decisions/`](docs/decisions/), ending with *what breaks if you change it*.
- **Invariants that break silently** are listed in
  [`docs/architecture.md`](docs/architecture.md#system-invariants), with tests where a
  test can guard one — for example, a test that fails if any vacancy query skips the
  owner filter.
- **Real tests.** Integration tests against a real PostgreSQL, no Prisma mocks; a
  contract test between the web and the API; Playwright over every screen.
- **No personal data.** Tests, the seed and these screenshots use made-up companies, and
  a hook in my Claude Code setup blocks a commit or a push that carries my real data.

## Known limits

- **Private.** There is no public instance; a demo is on the
  [roadmap](#roadmap).
- **One real user: me.** Several users are supported and tested — a test runs every
  core method as a second user — but nobody else has used it day to day.
- **Owner scoping lives in the app, not in Postgres.** Every query in `packages/core`
  goes through `forUser`, which adds the owner filter. Row-level security would also
  catch raw SQL; `forUser` does not, so a raw query must filter by user itself
  ([ADR-0038](docs/decisions/0038-multi-user-shared-schema.md)).
- **Sized for one person's search.** The "same company" counts read every company name
  on each list call, and paging a list sorted by recommendation or score reads every row
  after the cursor. Fine at a few hundred companies and a few thousand vacancies per user,
  not past that; each spot has a `Limit:` comment.

## Roadmap

- **A public demo** on the made-up seed, reset every night.
- **A real profile page** — the candidate profile and master resumes in the app, then
  tailoring a resume from a vacancy page.
- **Collectors inside the app**, instead of hand-built n8n workflows.
- **A company exclusion list** and company aliases.
- **A score per criterion**, not only the total.
- A UI for the status journal, a filter by tag, the full history of status changes.

## License

MIT — see [LICENSE](LICENSE).
