import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import { z } from 'zod';
import { applicationSortSchema, applicationStatusFilterSchema } from '@/lib/applications/types';
import { filterSearchSchema, oneOrMore } from '@/lib/filters';
import { STATUS_CONTEXT, STATUS_FILTER_ALL, vacancySortSchema } from '@/lib/vacancies/types';
import { Glow } from './components/Glow';
import { RootLayout } from './components/RootLayout';
import { authClient } from './lib/auth';
import type { RouteMeta } from './lib/routeMeta';
import { ApplicationsPage } from './pages/applications/ApplicationsPage';
import { ConsentPage } from './pages/consent/ConsentPage';
import { DashboardPage } from './pages/dashboard/DashboardPage';
import { InboxPage, inboxTabSchema } from './pages/inbox/InboxPage';
import { LoginPage } from './pages/login/LoginPage';
import { NotFoundPage } from './pages/not-found/NotFoundPage';
import { ProfilePage } from './pages/profile/ProfilePage';
import { SettingsPage } from './pages/settings/SettingsPage';
import { VacanciesPage } from './pages/vacancies/VacanciesPage';
import { VacancyPage } from './pages/vacancy/VacancyPage';

// The root renders only its <Outlet />: /login and an unknown address have no shell
// around them.
const rootRoute = createRootRoute({
  component: () => (
    <>
      <Glow />
      <Outlet />
    </>
  ),
  notFoundComponent: NotFoundPage,
});

/**
 * Every page but /login: the shell, behind a session. A pathless layout route, so the
 * guard sits on one node and /login, its sibling, is outside it. No session (or no
 * answer from the API) → /login; the API refuses every route without one anyway
 * (invariant 9), this only spares the user a page of 401s.
 */
// One GET /api/auth/get-session per navigation; cache it if that ever shows.
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_app',
  component: RootLayout,
  beforeLoad: async () => {
    const { data } = await authClient.getSession();
    if (!data) throw redirect({ to: '/login' });
    return { user: data.user };
  },
});

// `error` is what Better Auth appends to `errorCallbackURL` when a social sign-in
// fails — an email outside AUTH_ALLOWED_EMAILS, a cancelled consent. The keys it drops
// stay in the URL (the router's `search.strict` is off): an MCP client's authorization
// request arrives here as a signed query that sign-in must post back (lib/auth.ts).
const loginSearchSchema = z.object({ error: z.string().optional().catch(undefined) });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  component: LoginPage,
  validateSearch: (search): z.infer<typeof loginSearchSchema> => loginSearchSchema.parse(search),
});

// An MCP client asking for access (ADR-0035). Outside the shell, like /login; the API
// sends only a signed-in user here. Its query is the signed request, read raw.
const consentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/consent',
  component: ConsentPage,
});

/**
 * Chrome metadata, read by RootLayout through `useMatches()`. Typed as
 * RouteMeta rather than inlined so a route can't ship without a title.
 *
 * `rail`: table-heavy views start with the sidebar collapsed to an icon rail so the
 * tables get the width; the dashboard keeps it open. A manual toggle overrides it
 * until the next navigation.
 */
const DASHBOARD_META: RouteMeta = {
  title: 'Dashboard',
  rail: false,
  searchContext: null,
};
const VACANCIES_META: RouteMeta = {
  title: 'Analyzed vacancies',
  rail: true,
  searchContext: STATUS_CONTEXT.vacancies.options,
};
const APPLICATIONS_META: RouteMeta = {
  title: 'Application tracker',
  rail: true,
  searchContext: STATUS_CONTEXT.applications.options,
};
const INBOX_META: RouteMeta = {
  title: 'Inbox',
  rail: true,
  searchContext: STATUS_CONTEXT.inbox.options,
};
const VACANCY_META: RouteMeta = {
  title: 'Vacancy details',
  rail: false,
  searchContext: null,
  namesItsTab: true,
};
const PROFILE_META: RouteMeta = {
  title: 'Profile & forms',
  rail: false,
  searchContext: null,
};

const SETTINGS_META: RouteMeta = {
  title: 'Settings',
  rail: false,
  searchContext: null,
};

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/',
  component: DashboardPage,
  staticData: DASHBOARD_META,
});

// Filters and the order in the URL, so a view is shareable and the back button works. Values arrive
// **JSON-parsed** by the router, and a value `validateSearch` throws on replaces the
// whole page with "Something went wrong!" (there is no `errorComponent` anywhere in the
// tree) — for a URL a user can trivially type. So junk falls back to "no filter" or the
// page's default order, the same state an absent value means. An unknown key (a stale `?q=`) is dropped by
// `z.object`.

// /vacancies: the filters go to the API (ADR-0030). An absent `status` is the NOT_REVIEWED
// default — and so is a status outside the page's context (`?status=APPLIED`).
const vacanciesSearchSchema = filterSearchSchema.extend({
  status: z
    .union([z.literal(STATUS_FILTER_ALL), oneOrMore(STATUS_CONTEXT.vacancies)])
    .optional()
    .catch(undefined),
  sort: vacancySortSchema.optional().catch(undefined),
});

const vacanciesRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/vacancies',
  component: VacanciesPage,
  staticData: VACANCIES_META,
  validateSearch: (search): z.infer<typeof vacanciesSearchSchema> =>
    vacanciesSearchSchema.parse(search),
});

// One vacancy. A sibling of /vacancies, not its child: /vacancies renders no <Outlet />.
const vacancyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/vacancies/$id',
  component: VacancyPage,
  staticData: VACANCY_META,
});

// /inbox's tab; junk falls back to the Queue, as an absent value does. The page ignores an
// order or a filter its tab does not offer.
const inboxSearchSchema = filterSearchSchema.extend({
  tab: inboxTabSchema.optional().catch(undefined),
  sort: vacancySortSchema.optional().catch(undefined),
});

const inboxRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/inbox',
  component: InboxPage,
  staticData: INBOX_META,
  validateSearch: (search): z.infer<typeof inboxSearchSchema> => inboxSearchSchema.parse(search),
});

const profileRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/profile',
  component: ProfilePage,
  staticData: PROFILE_META,
});

const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/settings',
  component: SettingsPage,
  staticData: SETTINGS_META,
});

// /applications: an absent `status` is no filter, and so is an old link's `ALL`.
const applicationsSearchSchema = filterSearchSchema.extend({
  status: z
    .union([z.literal(STATUS_FILTER_ALL), oneOrMore(applicationStatusFilterSchema)])
    .optional()
    .catch(undefined),
  sort: applicationSortSchema.optional().catch(undefined),
});

const applicationsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/applications',
  component: ApplicationsPage,
  staticData: APPLICATIONS_META,
  validateSearch: (search): z.infer<typeof applicationsSearchSchema> =>
    applicationsSearchSchema.parse(search),
});

export const routeTree = rootRoute.addChildren([
  appRoute.addChildren([
    indexRoute,
    vacanciesRoute,
    vacancyRoute,
    applicationsRoute,
    inboxRoute,
    profileRoute,
    settingsRoute,
  ]),
  loginRoute,
  consentRoute,
]);

export const router = createRouter({ routeTree });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
