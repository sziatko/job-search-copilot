# 0020 — Web router: `@tanstack/react-router`; TanStack Form deferred

- Status: Accepted · Date: 2026-09

## Context
The web has several pages, and their filters, tabs and statuses should be shareable
and back-button-correct — in the URL, typed and validated.

## Decision
**`@tanstack/react-router`**, code-based routes in `apps/web/src/router.tsx`: `/login`
and `/consent` outside the sign-in guard; under it (`/_app`) `/`, `/vacancies`,
`/vacancies/$id`, `/applications`, `/inbox`, `/profile`, `/settings`. A page's search params
are parsed by its route's `validateSearch` with a zod schema. A page reads its route through
`getRouteApi('<route id>')`, declared once at module level — `route.useSearch()`,
`route.useParams()`, `route.useNavigate()` — never `useSearch` / `useParams` imported from the
router (Biome's `noRestrictedImports` in `biome.json` bans them under `apps/web`): the hook
style names the route twice, the id for `useSearch({ from })` and the path for
`useNavigate({ from })`, and nothing checks the two agree, while `getRouteApi` derives the
path from the id. It also spares a page importing its route object from `router.tsx`, an
import cycle. A bare `useNavigate()` stays for a component that belongs to no route (the
shell) and goes to an absolute `to`. `QueryClientProvider` wraps the `RouterProvider` in
`main.tsx`.

**TanStack Form is deferred**: the forms are a few fields on `useState`. Adopt it at
the first genuinely complex form.

## Why this and not the alternatives
- **React Router** — its data layer (loaders, revalidation) competes with TanStack
  Query, and its search params are weakly typed.
- **wouter or a hand-rolled switch** — no typed, validated search params.
- **File-based routes** (the router plugin and a generated tree) — build machinery not
  worth it for this many routes.

## Consequences
- A page's view state is its URL: the hooks derive from `route.useSearch()` and
  navigate on change.
- A search schema `.catch()`es junk to the default, so a stale bookmark does not break
  the page. The router hands `validateSearch` JSON-parsed values (a number, not a
  string), so the schemas coerce.
- `router.tsx` imports every page eagerly; no lazy boundaries.
- Tests build a router from the exported `routeTree` over `createMemoryHistory`.

## What this constrains — breaks if you change it
- A route path → the `<Link to>`s, every `getRouteApi('/_app/…')`, the
  memory-history paths in the tests.
- A page's search schema → the route's `validateSearch` and the page's own schema in
  its `types.ts`.
- A new `noRestrictedImports` override under `apps/web` in `biome.json` → it repeats the
  `@tanstack/react-router` `paths` ban, since a later override replaces the rule's options
  rather than adding to them.
- A route not added to `routeTree` → it 404s, and the tests do not see it.

## Related
[ADR-0011](0011-web-tanstack-query.md).
