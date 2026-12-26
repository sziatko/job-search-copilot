# Contracts

The surfaces other code depends on, inside this repo and outside it. Each section ends
with who breaks if it changes.

The field-level detail lives in one place each, not here:

- **REST** — Swagger UI at `/api/docs`, the OpenAPI document at `/api/docs-json`
  (not in production; requests only; built from the DTOs' `class-validator` decorators and the
  controllers' JSDoc by the `@nestjs/swagger` CLI plugin, so present under `nest build`
  / `nest start`, not under vitest). Source: `apps/api/src/*/dto/`, the controllers.
- **MCP** — each tool's description and `.describe()`d fields, in
  `apps/mcp/src/*/*.tools.ts` and `*.schemas.ts`. `npm run mcp:inspect` shows them as
  a client sees them.
- **Web** — the zod schemas in `apps/web/src/lib/*/types.ts`.

## REST API

Everything is under `/api/v1` except `/health`, Better Auth's `/api/auth/*` and the
OAuth metadata at `/.well-known/oauth-authorization-server/api/auth` ([ADR-0008](decisions/0008-api-prefix-and-versioning.md)).
`ValidationPipe({ whitelist: true, transform: true })` strips unknown fields and
coerces types. JSON bodies up to 5 MB (`/vacancies/text` carries up to ten posting texts); no form bodies.
Free strings are capped by `MAX_LENGTH` (core), the same caps as MCP's inputs. A NUL character
in a body or query string, a body or query nested more than 20 levels deep, and a row id past
Int4, are a `400`. One exception: a `vacancyId` past
Int4 in `POST /vacancies/tags` is a `404`, like any vacancy you do not have.

**Auth** ([ADR-0034](decisions/0034-auth-better-auth-in-core.md)). Every route wants a
session cookie, else `401`; Better Auth serves `/api/auth/*`. `/health` and the
`.well-known` metadata are anonymous.
The domain routes — `/vacancies`, `/applications`, `/stats`, `/tags` — also take
`Authorization: Bearer jsc_…`, an API key from `/settings`
([ADR-0039](decisions/0039-api-keys-per-user.md)); a comment a key writes is `AGENT`,
a session's `USER`. A key over its rate limit (1000 requests an hour) is a `429`, here
and on the HTTP MCP. Swagger is outside Nest's router, so the guard does
not cover it.

**One user per request** ([ADR-0038](decisions/0038-multi-user-shared-schema.md)) — the
session's, or the key's owner. Another user's id answers `404`, as an unknown one.

**Lists** ([ADR-0030](decisions/0030-cursor-paging.md)) take `cursor` (the previous
page's `nextCursor`) and answer `{ items, total, nextCursor }`. `total` is the count
matching the filter, not the page size.

| Route | Does | Success |
| --- | --- | --- |
| `GET /health` | DB ping | `200 { status: 'ok', db: 'up' }`, else `503` |
| `GET /.well-known/oauth-authorization-server/api/auth` | The OAuth server's metadata (RFC 8414), for MCP clients | `200` the metadata |
| `POST /vacancies/intake` | Take postings in, unanalysed (1–100 `{ applyUrl, company, title, source? }`), optional `tags` (names) put on the ones created only | `200 { items }`, one per entry in order: `{ applyUrl, outcome: 'created' \| 'duplicate', id, needsText }` (a duplicate: a vacancy has its url), `applyUrl` as sent; the same posting twice in one call answers its id twice, so dedupe before `/text`; one transaction |
| `POST /vacancies/text` | Posting texts by id (1–10 `{ id, fullText }`, ids unique): never overwrites, moves no status; a text under 200 characters, a row with text, an unknown or another user's id is skipped | `200 { saved: id[], skipped: id[] }`; one transaction |
| `POST /vacancies/analysis` | Analyse vacancies that have none (1–10 `{ id, matchScore, recommendation, estimationComment, tags? }`), `tags` names; a bad name rejects all ([ADR-0046](decisions/0046-reanalysis-is-explicit.md)) | `200` the vacancies, in input order; from `NEW` each status moves by the rule; one analysed already → `409`, none written; one transaction |
| `GET /vacancies` | List: filters `recommendation` and `status` (each one value or several, `A,B`), `tag` (1–20 tag ids, `1,2`, any of them), `minScore` / `maxScore` (0–100, both included), `addedFrom` (included) / `addedTo` (excluded), instants with a zone, `company`, `search` (company, title, or the id for `123` or `#123`), `sameCompanyAs`, `hasText`, `applyUrl` (repeated `?applyUrl=a&applyUrl=b`, 1–100, each normalized as saved; not comma-split — a url holds commas; an item's `applyUrl` is the stored key, not the url sent); `sort`, default `newest` ([the values](decisions/0030-cursor-paging.md#decision)); `limit` 1–100, default 50 | items without `fullText`, with `tags`, `companyMatchCount`, `hasAnalysis`, `hasText`, `application` (`{ salaryInApplication, usedTailoredResume, sentCoverLetter, timedOut }` for a vacancy in the pipeline, else `null`) |
| `GET /vacancies/:id` | One vacancy | with `tags`, `comments`, `estimationComment`, `timeline` |
| `GET /vacancies/batch?ids=1,2` | 1–10 vacancies, each as `GET /:id` | `200` the vacancies in `ids` order, `fullText` included; an unknown id → `404` naming it |
| `PATCH /vacancies/:id/status` | Move to any status, triage or pipeline, an optional comment | `204` |
| `POST /vacancies/:id/comments` | Add a comment (`{ body }`, not blank) to any vacancy, applied or not; no status moves | `204` |
| `POST /vacancies/:id/apply` | The user applied: `APPLIED`, then `status` if given (a pipeline one), with `salaryInApplication`, `usedTailoredResume`, `sentCoverLetter`, `comment` ([ADR-0044](decisions/0044-writes-on-the-vacancy-answer-204.md)) | `204`; already in the pipeline → `409`; one transaction |
| `PATCH /vacancies/:id` | Edit what applying wrote: salary (`null` or blank clears), CV, letter; a non-blank `comment` is added | `204` |
| `POST /vacancies/unavailable` | Closed postings (1–100, `{ id, reason }`): a row still in the queue → `UNAVAILABLE`, `reason` a comment; any other skipped ([ADR-0040](decisions/0040-machine-moves-queue-to-unavailable.md)) | `200 { moved: id[], skipped: id[] }`; one transaction |
| `POST /vacancies/tags` | Add and remove tags by name (1–10, `{ vacancyId, add?, remove? }`): a new name creates the tag, an unknown one in `remove` is ignored ([ADR-0042](decisions/0042-tags-written-by-anyone.md)) | `204`; one transaction |
| `GET /tags` | The user's tags, by name | `200 { id, name, tone, vacancyCount }[]` |
| `POST /tags` | Create a tag: `name`, optional `tone` | `201 { id, name, tone }` |
| `PATCH /tags/:id` | Rename, change the tone | `200 { id, name, tone }` |
| `DELETE /tags/:id` | Delete, off its vacancies too | `204` |
| `GET /applications` | The pipeline, read-only: `status` and `recommendation` (each one value or several), `tag` (1–20 tag ids, `1,2`, any of them), `state` (`active` \| `timedOut`), `minScore` / `maxScore`, `movedFrom` / `movedTo` (the last status move, as `addedFrom` / `addedTo`), `search`, `sameCompanyAs`; `sort`, default `newest` ([the values](decisions/0030-cursor-paging.md#decision)); `limit` 1–100, default 50 | items with `appliedAt`, `timedOut`, `tags`, `comments`, `companyMatchCount` |
| `GET /stats` | The dashboard's counts | the fields: [ADR-0031](decisions/0031-stats-endpoint.md) |

**Errors.** A `DomainError` is `{ statusCode, error: "<ErrorName>", message }`, `422`
unless `STATUS_OF` in `domain-exception.filter.ts` says otherwise:
`AlreadyAnalysedError`, `AlreadyAppliedError` (already in the pipeline) and
`TagNameTakenError` → `409`, `VacancyNotFoundError` and `TagNotFoundError` → `404`,
`RateLimitedError` → `429`. The common `422` ones:
`SameStatusError` (a triage status the vacancy already has), `AnalysedNotNewError`
(`NEW` on an analysed vacancy),
`InvalidTagsError` (a blank or too long name, a vacancy over its limit of tags; more names
in one request than that limit is already a `400`). A
query that finds nothing (`getById`) answers `null` and the controller sends Nest's
`404`; a command, and the batch read (`getMany`), throw `VacancyNotFoundError`
([ADR-0009](decisions/0009-domain-errors-and-configure-app.md)).

**CORS** — one exact origin, `WEB_ORIGIN`, with credentials; it is also Better Auth's
`trustedOrigins`.

> **What this constrains — breaks if you change it**
> - `POST /vacancies/intake`'s, `POST /vacancies/text`'s, `GET /vacancies/batch`'s,
>   `POST /vacancies/analysis`'s or `POST /vacancies/unavailable`'s body or result, or
>   the `Bearer jsc_…` header → the n8n
>   workflows (outside the repo) and `apps/api/test/vacancies.e2e.spec.ts`.
> - `GET /vacancies`'s `applyUrl` filter or the list item's `id`, `applyUrl`, `status`,
>   `matchScore`, `recommendation` → the Chrome extension (a private repo, cloned into the
>   gitignored `extension/`). It sends 25 urls a request: the real ceiling is the query
>   string's length (Node 16 KB, a proxy ~8 KB), not the 100.
> - A path, the prefix or the version → `apps/web/src/lib/api.ts` (`API_BASE`), the
>   features' `api.ts`, the MSW handlers, the api e2e specs.
> - A write under `/vacancies` answering a body again → its web caller would parse it;
>   today they take a toast's title and company from the mutation's variables
>   ([ADR-0044](decisions/0044-writes-on-the-vacancy-answer-204.md)).
> - A status code → the api e2e assertions, [ADR-0046](decisions/0046-reanalysis-is-explicit.md).
> - A list-item field → the core type and select, **and** the web schema, by hand
>   ([ADR-0012](decisions/0012-web-hand-written-contract.md)). The field reaches MCP
>   too. A *derived* field (`companyMatchCount`, `hasAnalysis`, `hasText`,
>   `application`) is derived by the list endpoint only; the MSW fake derives them as core
>   does.
> - `/health`'s path → the `api` healthcheck in `docker-compose.yml`.
> - What `total` means → every table's count and the MCP list tools.
> - A field the DTO does not declare is stripped (`whitelist`): a new query param needs
>   its DTO field, or it is silently ignored.

## MCP tools

The tools are registered in `createServer()` ([ADR-0010](decisions/0010-mcp-server-factory.md));
each feature owns its `*.tools.ts`, and a `*.schemas.ts` where its inputs are shared
(intake's sit in its tools file). Inputs are zod schemas; outputs
are `JSON.stringify(result, null, 2)` in one text block; a `DomainError` is
`{ isError: true }` with its message, except in `save_vacancies_batch`, which answers it
in the rejected item's entry. A vacancy id past Int4 refuses the whole call as
"not found", in `save_vacancy_texts` too, which skips any other unknown id.
The write tools answer with a short confirmation
— `success` and the row's `id`, `company`, `title`; intake's result per entry and
`save_vacancy_texts`' `{ saved, skipped }`, as REST's;
`tag_vacancies`'
`{ success: true }` — never the text just sent. A rejected item of
`save_vacancies_batch` is answered with `company` and `title` as sent, without an `id`.

| Group | Tools |
| --- | --- |
| Save analysed | `save_vacancy`, `save_vacancies_batch` (not transactional), both with optional `tags` (names). In the batch, an item that throws a `DomainError` writes nothing and does not stop the others: its entry is `{ success: false, error, vacancy: { company, title } }`. `success: false` without `error` is a duplicate |
| Intake | `intake_vacancy`, `intake_vacancies_batch`, both with optional `tags` (names), on the created ones only; only an `outcome: 'created'` is analysed, as a duplicate is analysed already or waits in the queue. `save_vacancy_texts` (1–10 `{ id, fullText }`, ids unique): the rules and the answer of `POST /vacancies/text` |
| The analysis queue | `list_vacancies` (`status: ['NEW'], hasText: true`) → `get_vacancies_batch` (1–10) → `submit_analysis` / `submit_analyses_batch` (1–10, one transaction), both with optional `tags` (names; a bad one rejects the analysis) and `fullText`, which only fills an empty text |
| Re-analysis | `reanalyze_vacancies` (1–10, ids unique, one transaction): the items and the answer of `submit_analyses_batch`, for vacancies that have an analysis, only when the user asks ([ADR-0046](decisions/0046-reanalysis-is-explicit.md)). MCP only |
| Read | `get_vacancy`, `list_vacancies`, `list_applications` (`cursor` paging, as REST), each row with `tags` |
| Tags | `list_tags`, `tag_vacancies` (1–10, `{ vacancyId, add?, remove? }`, one transaction). Rename, tone and delete are not in MCP ([ADR-0042](decisions/0042-tags-written-by-anyone.md)) |
| Applications | `record_application`, `record_applications_batch` (one transaction): find the vacancy, never create one — no match is "not found" ([ADR-0045](decisions/0045-record-finds-never-creates.md)); `update_application`, `update_vacancy_status`, `add_comment` |

Rules that span tools go to the client as the server's `instructions`
(`SERVER_INSTRUCTIONS` in [`server.ts`](../apps/mcp/src/server.ts)). Claude Desktop
drops them, so each is said in a tool description too: the descriptions are the copy
every client shows.

`stdout` is the protocol over stdio: logging goes to `stderr`.

**Over HTTP** ([ADR-0035](decisions/0035-mcp-over-http-oauth-resource-server.md)) —
`apps/mcp/src/http.ts` serves the same tools as Streamable HTTP at `MCP_PUBLIC_URL`
(`/mcp`, port 3001). Stdio acts as the owner of `JSC_API_KEY`, checked at boot.

- `GET /.well-known/oauth-protected-resource/mcp` (RFC 9728) names the API as the
  authorization server (`${BETTER_AUTH_URL}/api/auth`).
- `POST /mcp` wants `Authorization: Bearer …`: an API key (`jsc_…`, checked in the DB),
  or a JWT from the API's `oauthProvider` (`typ: at+jwt`, checked against the API's
  JWKS for `iss`, `aud` ∋ `MCP_PUBLIC_URL`, `exp`). A client gets a JWT only when it
  sends `resource=<MCP_PUBLIC_URL>` (RFC 8707). A bad or missing token → `401` with
  `WWW-Authenticate … resource_metadata`; the API unreachable → `500`.
- Stateless: a server per `POST`, no session id; `GET` / `DELETE /mcp` → `405`. Bodies
  up to 5 MB, read only once the token or key checks out. The `Host` header must be
  `MCP_PUBLIC_URL`'s host, else `403`.

> **What this constrains — breaks if you change it**
> - A tool's name, input or output → the owner's skills (a plugin in a private repo,
>   pushed after the server deploys) and `apps/mcp/src/server.spec.ts`.
> - Anything written to `stdout` by the stdio process → the protocol stream breaks and
>   the client disconnects.
> - `MCP_PUBLIC_URL` without the API seeing the same value → every token's `aud` misses,
>   every call is a `401`. The API seeds an `OauthResource` row per value, insert-only.

## Web ↔ API contract

`apps/web/src/lib/*/types.ts` hold zod schemas of the API's JSON; the types are
`z.infer`red from them, and every response goes through `parseResponse()`
(`apps/web/src/lib/api.ts`). A mismatch throws a short "unexpected format" message,
logged in full to the console. Dates cross as strings.
`API_BASE = ${VITE_API_URL ?? 'http://localhost:3000'}/api/v1`. The production image
builds with it empty (`apps/web/Dockerfile`): a relative `/api/v1`, the web and the API
on one origin.

The schemas are written by hand, never imported from `core`
([ADR-0012](decisions/0012-web-hand-written-contract.md)).
`apps/api/test/contract.e2e.spec.ts` parses the real API's responses with them, so a
drift fails a test.

> **Breaks if you change it:** the API changes shape and the schema does not → the
> contract test fails, and in the app `parseResponse` shows "unexpected format"
> instead of rendering `undefined`. Fix the schema.
