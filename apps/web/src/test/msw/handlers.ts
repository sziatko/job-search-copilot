import { HttpResponse, http } from 'msw';
import { TIMEOUT_DAYS } from '@/lib/applications/constants';
import {
  type ApplicationListItem,
  applicationSortSchema,
  isPipelineStatus,
  type UpdateApplicationInput,
} from '@/lib/applications/types';
import type { Stats } from '@/lib/stats/types';
import { type TagRef, type TagTone, tagKey } from '@/lib/tags/types';
import {
  recommendationSchema,
  type VacancyDetail,
  type VacancyListItem,
  type VacancySort,
  type VacancyStatus,
  vacancySortSchema,
  vacancyStatusSchema,
} from '@/lib/vacancies/types';

export const API_URL = 'http://localhost:3000/api/v1';

/** What the list endpoint derives per row, so the fake does too (`vacanciesResolver`),
 * never a fixture. */
type DerivedField = 'companyMatchCount' | 'hasAnalysis' | 'hasText' | 'application';

/**
 * One row of the fake's single table, like the real `Vacancy`: what /vacancies lists
 * and what /applications lists are two views of the same rows, so applying on one
 * page is what the other page reads.
 */
export type FakeVacancy = Omit<VacancyListItem, DerivedField> &
  Pick<
    ApplicationListItem,
    | 'statusChangedAt'
    | 'appliedAt'
    | 'comments'
    | 'salaryInApplication'
    | 'usedTailoredResume'
    | 'sentCoverLetter'
  > &
  // Only GET /vacancies/:id reads these; `asDetail` fills them when a test does not.
  Partial<Pick<VacancyDetail, 'fullText' | 'timeline'>>;

/** A row with every field filled — tests override what they are about. */
export function fakeVacancy(overrides: Partial<FakeVacancy> = {}): FakeVacancy {
  return {
    id: 1,
    createdAt: '2026-09-01T00:00:00.000Z',
    company: 'Acme',
    title: 'Backend Engineer',
    applyUrl: 'https://example.com/1',
    matchScore: 80,
    recommendation: 'APPLY',
    estimationComment: 'Strong match.',
    status: 'NOT_REVIEWED',
    tags: [],
    statusChangedAt: '2026-09-01T00:00:00.000Z',
    appliedAt: null,
    comments: [],
    salaryInApplication: null,
    usedTailoredResume: false,
    sentCoverLetter: false,
    ...overrides,
  };
}

/** The server's orders (ADR-0030): each ends on `id`, and an empty score or recommendation
 * goes last both ways. `date` is what `newest` goes by. */
function sortRows(
  rows: FakeVacancy[],
  sort: VacancySort,
  date: 'createdAt' | 'statusChangedAt',
): FakeVacancy[] {
  type Key = (row: FakeVacancy) => number | null;
  const order = (key: Key, sign: 1 | -1) => (a: FakeVacancy, b: FakeVacancy) => {
    const [x, y] = [key(a), key(b)];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return sign * (x - y);
  };
  const at: Key = (row) => Date.parse(row[date]);
  const id: Key = (row) => row.id;
  const score: Key = (row) => row.matchScore;
  // Both by the enum's order, as Postgres sorts them.
  const status: Key = (row) => vacancyStatusSchema.options.indexOf(row.status);
  const recommendation: Key = (row) =>
    row.recommendation && recommendationSchema.options.indexOf(row.recommendation);
  const orders = {
    newest: [order(at, -1), order(id, -1)],
    oldest: [order(at, 1), order(id, 1)],
    recommended: [order(recommendation, 1), order(score, -1), order(id, -1)],
    leastRecommended: [order(recommendation, -1), order(score, -1), order(id, -1)],
    highestScore: [order(score, -1), order(id, -1)],
    lowestScore: [order(score, 1), order(id, -1)],
    statusAsc: [order(status, 1), order(id, -1)],
    statusDesc: [order(status, -1), order(id, -1)],
  } satisfies Record<VacancySort, unknown>;
  return [...rows].sort((a, b) =>
    orders[sort].reduce((result, compare) => result || compare(a, b), 0),
  );
}

/** The filters both lists take: statuses, recommendations, tags, a score range and a date range. */
function filterMatcher(
  query: URLSearchParams,
  date: { at: 'createdAt' | 'statusChangedAt'; from: string | null; to: string | null },
) {
  const statuses = query.get('status')?.split(',');
  const recommendations = query.get('recommendation')?.split(',');
  const tags = query.get('tag')?.split(',').map(Number);
  const [minScore, maxScore] = [query.get('minScore'), query.get('maxScore')];
  return (row: FakeVacancy) =>
    (!statuses || statuses.includes(row.status)) &&
    (!tags || row.tags.some(({ id }) => tags.includes(id))) &&
    (!recommendations ||
      (row.recommendation !== null && recommendations.includes(row.recommendation))) &&
    (minScore === null || (row.matchScore !== null && row.matchScore >= Number(minScore))) &&
    (maxScore === null || (row.matchScore !== null && row.matchScore <= Number(maxScore))) &&
    (date.from === null || Date.parse(row[date.at]) >= Date.parse(date.from)) &&
    (date.to === null || Date.parse(row[date.at]) < Date.parse(date.to));
}

/** Core's timeout rule (ADR-0031), which the real endpoint sends as `timedOut`:
 * open, and not moved for TIMEOUT_DAYS days. */
function isTimedOut(row: FakeVacancy) {
  return (
    isPipelineStatus(row.status) &&
    row.status !== 'REJECTED' &&
    row.status !== 'OFFER' &&
    Date.parse(row.statusChangedAt) < Date.now() - TIMEOUT_DAYS * 86_400_000
  );
}

/** Core's `companyGroupKey` equality (ADR-0032), cut down to case: core's tests own the
 * rule, these only need one company to be one company. */
function sameCompany(a: string, b: string) {
  return a.toLowerCase() === b.toLowerCase();
}

/** Core's `companyMatchCount`: this row, plus every other row of the same company but
 * FILTERED_OUT — so `count − 1` is exactly the others `sameCompanyAs` lists. */
function companyMatchCount(rows: FakeVacancy[], row: FakeVacancy) {
  return rows.filter(
    (candidate) =>
      (candidate === row || candidate.status !== 'FILTERED_OUT') &&
      sameCompany(candidate.company, row.company),
  ).length;
}

/** Core's `application`: what applying wrote, only for a pipeline row. */
function applicationOf(row: FakeVacancy): VacancyListItem['application'] {
  if (!isPipelineStatus(row.status)) return null;
  const { salaryInApplication, usedTailoredResume, sentCoverLetter } = row;
  return { salaryInApplication, usedTailoredResume, sentCoverLetter, timedOut: isTimedOut(row) };
}

/** Both lists' page size: 50 without a `limit`, null for one over 100 — a 400, as the API's. */
function pageLimit(query: URLSearchParams): number | null {
  const limit = Number(query.get('limit') ?? 50);
  return limit > 100 ? null : limit;
}

const tooBigLimit = () =>
  HttpResponse.json({ message: ['limit must not be greater than 100'] }, { status: 400 });

/** A row as GET /vacancies/:id — the journal starts at NEW on `createdAt`, as
 * `firstStatus` writes it, then NOT_REVIEWED as `save` does. */
function asDetail(row: FakeVacancy): VacancyDetail {
  return {
    ...row,
    updatedAt: row.statusChangedAt,
    // `undefined` = the test does not care; `null` = no posting text.
    fullText: row.fullText === undefined ? 'Full vacancy text.' : row.fullText,
    timeline: row.timeline ?? [
      { status: 'NEW', createdAt: row.createdAt },
      { status: 'NOT_REVIEWED', createdAt: row.createdAt },
    ],
  };
}

/** writeStatus: every write is an event, journaled; applying stamps the applied date. */
function moveTo(row: FakeVacancy, status: VacancyStatus) {
  const now = new Date().toISOString();
  row.timeline = [...asDetail(row).timeline, { status, createdAt: now }];
  row.status = status;
  row.statusChangedAt = now;
  if (status === 'APPLIED') row.appliedAt = now;
}

function addComment(row: FakeVacancy, body: string | null | undefined) {
  const note = body?.trim();
  if (!note) return;
  const ids = row.comments.map((c) => c.id);
  row.comments = [
    ...row.comments,
    {
      id: Math.max(0, ...ids) + 1,
      createdAt: new Date().toISOString(),
      body: note,
      source: 'USER',
    },
  ];
}

/**
 * The list endpoint's behaviour, as a resolver — exported so a test can *wrap* it
 * (holding one filter's request open) instead of re-implementing
 * the filter, which is how a fake starts disagreeing with the thing it fakes.
 */
export function vacanciesResolver(rows: FakeVacancy[]) {
  return ({ request }: { request: Request }) => {
    // Filter server-side, like the real endpoint, and report `total` as the
    // number of matches rather than the size of the page — the tables' footers read it.
    const query = new URL(request.url).searchParams;
    const filtered = filterMatcher(query, {
      at: 'createdAt',
      from: query.get('addedFrom'),
      to: query.get('addedTo'),
    });
    const search = query.get('search');
    const sameCompanyAs = query.get('sameCompanyAs');
    const hasText = query.get('hasText');
    const cursor = query.get('cursor');
    const sort = vacancySortSchema.parse(query.get('sort') ?? 'newest');
    const matches = (row: FakeVacancy) =>
      filtered(row) &&
      (!sameCompanyAs ||
        (row.status !== 'FILTERED_OUT' && sameCompany(row.company, sameCompanyAs))) &&
      // `fullText` undefined = the test does not care, and counts as text — as below.
      (hasText === null || (row.fullText !== null) === (hasText === 'true')) &&
      // The search modal sends its term here rather than filtering client-side, so
      // without this the modal's tests would pass while doing nothing.
      (!search ||
        row.company.toLowerCase().includes(search.toLowerCase()) ||
        row.title.toLowerCase().includes(search.toLowerCase()) ||
        row.id === Number(search.replace(/^#/, '')));
    // The cursor is a place in the whole order, not in the filtered rows: a cursor row
    // that has since left the filter still marks where the next page starts, as it
    // does on the server.
    const sorted = sortRows(rows, sort, 'createdAt');
    const after = cursor
      ? sorted.slice(sorted.findIndex((row) => row.id === Number(cursor)) + 1)
      : sorted;
    const matching = after.filter(matches);
    const limit = pageLimit(query);
    if (limit === null) return tooBigLimit();
    // `companyMatchCount` is derived by the real endpoint (ADR-0025), counted
    // over every vacancy, not just the page — so the fake derives it too, and
    // the UI's button is exercised against the semantics the API actually has.
    const more = matching.length > limit;
    const page = matching.slice(0, limit).map((row) => ({
      ...row,
      companyMatchCount: companyMatchCount(rows, row),
      // Derived the same way the endpoint derives it rather than
      // hand-set per fixture: a fixture is unanalysed by having no recommendation,
      // as a vacancy applied to before its analysis has.
      hasAnalysis: row.recommendation !== null,
      // `fullText` undefined = the test does not care, as in `asDetail`.
      hasText: row.fullText !== null,
      application: applicationOf(row),
    }));
    return HttpResponse.json({
      items: page,
      total: sorted.filter(matches).length,
      nextCursor: more ? (page.at(-1)?.id ?? null) : null,
    });
  };
}

/**
 * Holds each GET to `path` that `when` picks until the test calls `release()` — a
 * page caught mid-load, with no timer to race. The resolver then returns nothing,
 * which in MSW 2 falls through to the next matching handler (unlike `passthrough()`,
 * which makes the real request), so it must be registered in front of that one.
 */
export function holdGet(path: string, when: (url: URL) => boolean = () => true) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const handler = http.get(`${API_URL}${path}`, async ({ request }) => {
    if (when(new URL(request.url))) await held;
  });
  return { handler, release: () => release() };
}

/** Builds handlers backed by one mutable in-memory table, mirroring what the real API
 * does closely enough for the pages' own logic to be tested against — a fake server,
 * not a fake fetch. Both pages' endpoints read and write the same `rows`. The tag table is
 * `tags` plus what the rows carry. */
export function buildHandlers(rows: FakeVacancy[], tags: TagRef[] = []) {
  const find = (id: unknown) => rows.find((row) => row.id === Number(id));
  const tagTable = new Map([...tags, ...rows.flatMap((row) => row.tags)].map((t) => [t.id, t]));
  const findTag = (name: string) =>
    [...tagTable.values()].find((tag) => tagKey(tag.name) === tagKey(name));
  const addTag = (name: string, tone: TagTone) => {
    const tag = { id: Math.max(1000, ...tagTable.keys()) + 1, name: name.trim(), tone };
    tagTable.set(tag.id, tag);
    return tag;
  };
  return [
    http.get(`${API_URL}/tags`, () =>
      HttpResponse.json(
        [...tagTable.values()]
          .sort((a, b) => tagKey(a.name).localeCompare(tagKey(b.name)))
          .map((tag) => ({
            ...tag,
            vacancyCount: rows.filter((row) => row.tags.some(({ id }) => id === tag.id)).length,
          })),
      ),
    ),
    http.post(`${API_URL}/tags`, async ({ request }) => {
      const { name, tone } = (await request.json()) as { name: string; tone: TagTone };
      if (findTag(name)) {
        return HttpResponse.json({ message: `A tag "${name}" already exists` }, { status: 409 });
      }
      return HttpResponse.json(addTag(name, tone), { status: 201 });
    }),
    http.patch(`${API_URL}/tags/:id`, async ({ params, request }) => {
      const id = Number(params.id);
      if (!tagTable.has(id)) {
        return HttpResponse.json({ message: `Tag ${id} not found` }, { status: 404 });
      }
      const { name, tone } = (await request.json()) as { name: string; tone: TagTone };
      const taken = findTag(name);
      if (taken && taken.id !== id) {
        return HttpResponse.json({ message: `Tag "${name}" already exists` }, { status: 409 });
      }
      const updated = { id, name: name.trim(), tone };
      tagTable.set(id, updated);
      for (const row of rows) {
        row.tags = row.tags.map((tag) => (tag.id === id ? updated : tag));
      }
      return HttpResponse.json(updated);
    }),
    http.delete(`${API_URL}/tags/:id`, ({ params }) => {
      const id = Number(params.id);
      if (!tagTable.delete(id)) {
        return HttpResponse.json({ message: `Tag ${id} not found` }, { status: 404 });
      }
      for (const row of rows) {
        row.tags = row.tags.filter((tag) => tag.id !== id);
      }
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API_URL}/vacancies/tags`, async ({ request }) => {
      const { items } = (await request.json()) as {
        items: { vacancyId: number; add?: string[]; remove?: string[] }[];
      };
      for (const { vacancyId, add = [], remove = [] } of items) {
        const row = find(vacancyId);
        if (!row) return HttpResponse.json({ message: 'Vacancy not found' }, { status: 404 });
        const gone = remove.map(tagKey);
        const kept = row.tags.filter((tag) => !gone.includes(tagKey(tag.name)));
        const added = add
          .map((name) => findTag(name) ?? addTag(name, 'GREY'))
          .filter((tag) => !kept.some(({ id }) => id === tag.id));
        row.tags = [...kept, ...added].sort((a, b) => tagKey(a.name).localeCompare(tagKey(b.name)));
      }
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API_URL}/vacancies`, vacanciesResolver(rows)),
    http.get(`${API_URL}/vacancies/:id`, ({ params }) => {
      const row = find(params.id);
      return row ? HttpResponse.json(asDetail(row)) : new HttpResponse(null, { status: 404 });
    }),
    http.post(`${API_URL}/vacancies/:id/comments`, async ({ params, request }) => {
      const row = find(params.id);
      if (!row) {
        return new HttpResponse(null, { status: 404 });
      }
      addComment(row, ((await request.json()) as { body: string }).body);
      return new HttpResponse(null, { status: 204 });
    }),
    http.patch(`${API_URL}/vacancies/:id/status`, async ({ params, request }) => {
      const row = find(params.id);
      if (!row) {
        return new HttpResponse(null, { status: 404 });
      }
      const body = (await request.json()) as { status: VacancyStatus; comment?: string };
      moveTo(row, body.status);
      addComment(row, body.comment);
      return new HttpResponse(null, { status: 204 });
    }),
    // Applying: moves the row to APPLIED and sets what the dialog wrote, like the real
    // server does in one transaction.
    http.post(`${API_URL}/vacancies/:id/apply`, async ({ params, request }) => {
      const body = (await request.json()) as {
        salaryInApplication?: string;
        usedTailoredResume?: boolean;
        sentCoverLetter?: boolean;
        comment?: string;
      };
      const row = find(params.id);
      if (!row) {
        return HttpResponse.json({ message: 'Vacancy not found' }, { status: 404 });
      }
      if (isPipelineStatus(row.status)) {
        return HttpResponse.json(
          { message: `Vacancy ${row.id} is already ${row.status}` },
          { status: 409 },
        );
      }
      moveTo(row, 'APPLIED');
      row.salaryInApplication = body.salaryInApplication?.trim() || null;
      row.usedTailoredResume = body.usedTailoredResume ?? false;
      row.sentCoverLetter = body.sentCoverLetter ?? false;
      addComment(row, body.comment);
      return new HttpResponse(null, { status: 204 });
    }),
    // Same rule as ApplicationService.update: absent is untouched, blank clears, and a
    // non-blank comment is appended as a USER one.
    http.patch(`${API_URL}/vacancies/:id`, async ({ params, request }) => {
      const row = find(params.id);
      if (!row) {
        return new HttpResponse(null, { status: 404 });
      }
      const body = (await request.json()) as UpdateApplicationInput;
      const text = (value: string | null | undefined, current: string | null) =>
        value === undefined ? current : value?.trim() || null;
      row.salaryInApplication = text(body.salaryInApplication, row.salaryInApplication);
      row.usedTailoredResume = body.usedTailoredResume ?? row.usedTailoredResume;
      row.sentCoverLetter = body.sentCoverLetter ?? row.sentCoverLetter;
      addComment(row, body.comment);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API_URL}/applications`, ({ request }) => {
      // The pipeline rows, filtered, sorted and cursor-paged like the real endpoint, so a
      // page that filtered client-side, or ignored `nextCursor`, would fail rather than pass.
      const query = new URL(request.url).searchParams;
      const limit = pageLimit(query);
      if (limit === null) return tooBigLimit();
      const cursor = query.get('cursor');
      const filtered = filterMatcher(query, {
        at: 'statusChangedAt',
        from: query.get('movedFrom'),
        to: query.get('movedTo'),
      });
      const state = query.get('state');
      const search = query.get('search')?.toLowerCase();
      const matches = (row: FakeVacancy) =>
        isPipelineStatus(row.status) &&
        filtered(row) &&
        (!state ||
          (state === 'timedOut'
            ? isTimedOut(row)
            : row.status !== 'REJECTED' && row.status !== 'OFFER' && !isTimedOut(row))) &&
        (!search ||
          row.company.toLowerCase().includes(search) ||
          row.title.toLowerCase().includes(search) ||
          row.id === Number(search.replace(/^#/, '')));
      const sort = applicationSortSchema.parse(query.get('sort') ?? 'newest');
      const sorted = sortRows(rows, sort, 'statusChangedAt');
      const after = cursor
        ? sorted.slice(sorted.findIndex((row) => row.id === Number(cursor)) + 1)
        : sorted;
      const matching = after.filter(matches);
      const page = matching.slice(0, limit).map((row) => ({
        ...row,
        timedOut: isTimedOut(row),
        companyMatchCount: companyMatchCount(rows, row),
      }));
      return HttpResponse.json({
        items: page,
        total: sorted.filter(matches).length,
        nextCursor: matching.length > limit ? (page.at(-1)?.id ?? null) : null,
      });
    }),
  ];
}

/** A `/stats` body, all zeros — tests set what they are about. Not derived from a
 * `buildHandlers` table: the funnel counts the journal, which the fake does not keep. */
export function fakeStats(overrides: Partial<Stats> = {}): Stats {
  return {
    logged: 0,
    awaitingAnalysis: 0,
    awaitingTriage: 0,
    recommended: 0,
    notRecommended: 0,
    applied: 0,
    declined: 0,
    unavailable: 0,
    responded: 0,
    interview: 0,
    actionNeeded: 0,
    pipeline: {
      byStatus: {
        APPLIED: 0,
        ACTION_NEEDED: 0,
        INTERVIEW: 0,
        AWAITING: 0,
        OFFER: 0,
        REJECTED: 0,
      },
      active: 0,
      timedOut: 0,
      total: 0,
    },
    recent: [],
    ...overrides,
  };
}

export function statsHandler(stats: Stats = fakeStats()) {
  return http.get(`${API_URL}/stats`, () => HttpResponse.json(stats));
}

export const AUTH_URL = 'http://localhost:3000/api/auth';

/** GET /api/auth/get-session: a signed-in user, or Better Auth's `null` for none. The
 * shell's guard asks it on every navigation, so `server.ts` installs the signed-in one
 * for every test; a test about signing in overrides it. */
export function sessionHandler(signedIn = true) {
  return http.get(`${AUTH_URL}/get-session`, () =>
    HttpResponse.json(
      signedIn
        ? {
            session: { id: 's1', userId: 'u1', token: 't', expiresAt: '2099-01-01T00:00:00.000Z' },
            user: { id: 'u1', email: 'me@example.com', name: 'Me', emailVerified: true },
          }
        : null,
    ),
  );
}
