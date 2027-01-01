import type { VacancyStatus } from '@/lib/vacancies/types';

/**
 * Per-route chrome metadata, read by RootLayout via `useMatches().at(-1)`. `title` is the
 * top bar's and the browser tab's.
 *
 * This lives on the route rather than in a pathname lookup table: the title
 * stays next to the route it describes, and adding a route can't leave a stale
 * entry behind in a second file.
 *
 * `rail`: table-heavy views start with the sidebar collapsed to an icon rail so the
 * tables get the width, while the dashboard keeps it open. A manual toggle overrides
 * it until the next navigation.
 *
 * `searchContext`: the statuses the top bar's search can be limited to on this page (its
 * `STATUS_CONTEXT`), or null where the page has no context.
 */
export interface RouteMeta {
  title: string;
  rail: boolean;
  searchContext: readonly VacancyStatus[] | null;
  /**
   * The page names the browser tab itself, so the shell must not. React runs a child's
   * effect before its parent's: the shell would write over the name of a page whose data
   * is already in the cache.
   */
  namesItsTab?: true;
}

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption extends Partial<RouteMeta> {}
}
