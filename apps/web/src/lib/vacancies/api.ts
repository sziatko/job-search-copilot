import { API_BASE, apiFetch, type CursorPage, errorMessage, parseResponse } from '@/lib/api';
import type { ApplyDetails, UpdateApplicationInput } from '@/lib/applications/types';
import {
  type Recommendation,
  type VacancyDetail,
  type VacancyListItem,
  type VacancySort,
  type VacancyStatus,
  vacancyDetailSchema,
  vacancyPageSchema,
} from './types';

/** `total` is the rows matching the filter, NOT the size of this page. */
export type VacancyPage = CursorPage<VacancyListItem>;

export async function listVacanciesPage(
  params: {
    limit?: number;
    /** Any of these. */
    status?: readonly VacancyStatus[];
    /** Any of these. */
    recommendation?: readonly Recommendation[];
    /** Tag ids, any of them. */
    tag?: readonly number[];
    /** Both ends included; a vacancy without a score is in no range. */
    minScore?: number;
    maxScore?: number;
    /** `addedFrom` included, `addedTo` excluded. */
    addedFrom?: Date;
    addedTo?: Date;
    /** Free text over company OR title, or an id (`123`, `#123`), filtered server-side (ADR-0025). */
    search?: string;
    /** With (`true`) or without (`false`) posting text; both when absent. */
    hasText?: boolean;
    /** Every vacancy of this name's company, whatever its spelling (ADR-0032) — the
     * company modal and the vacancy page's other vacancies. */
    sameCompanyAs?: string;
    /** The server's order (ADR-0030); it defaults to `newest`. */
    sort?: VacancySort;
    /** The `id` of the last row loaded; the page starts after it. */
    cursor?: number;
  } = {},
): Promise<VacancyPage> {
  const query = new URLSearchParams({ limit: String(params.limit ?? 100) });
  if (params.status?.length) query.set('status', params.status.join(','));
  if (params.recommendation?.length) query.set('recommendation', params.recommendation.join(','));
  if (params.tag?.length) query.set('tag', params.tag.join(','));
  if (params.minScore !== undefined) query.set('minScore', String(params.minScore));
  if (params.maxScore !== undefined) query.set('maxScore', String(params.maxScore));
  if (params.addedFrom) query.set('addedFrom', params.addedFrom.toISOString());
  if (params.addedTo) query.set('addedTo', params.addedTo.toISOString());
  if (params.search) query.set('search', params.search);
  if (params.sameCompanyAs) query.set('sameCompanyAs', params.sameCompanyAs);
  if (params.hasText !== undefined) query.set('hasText', String(params.hasText));
  if (params.sort) query.set('sort', params.sort);
  if (params.cursor !== undefined) query.set('cursor', String(params.cursor));

  const res = await apiFetch(`${API_BASE}/vacancies?${query}`);
  if (!res.ok) {
    throw new Error(`Failed to load vacancies: HTTP ${res.status}`);
  }
  return parseResponse(vacancyPageSchema, await res.json(), 'Load vacancies');
}

/** Any status, triage or pipeline. `comment`, when given, lands as a USER comment with
 * the move; 204, the caller refetches. */
export async function updateVacancyStatus(
  id: number,
  status: VacancyStatus,
  comment?: string,
): Promise<void> {
  const res = await apiFetch(`${API_BASE}/vacancies/${id}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, comment }),
  });
  if (!res.ok) {
    throw new Error(`Failed to update vacancy ${id}: HTTP ${res.status}`);
  }
}

/** One vacancy, whole; null for an id the server does not know. */
export async function getVacancy(id: number): Promise<VacancyDetail | null> {
  const res = await apiFetch(`${API_BASE}/vacancies/${id}`);
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Failed to load vacancy ${id}: HTTP ${res.status}`);
  }
  return parseResponse(vacancyDetailSchema, await res.json(), 'Load vacancy');
}

/** Adds a USER comment to any vacancy, applied or not; 204, the caller refetches. */
export async function addComment(id: number, body: string): Promise<void> {
  const res = await apiFetch(`${API_BASE}/vacancies/${id}/comments`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) {
    throw await errorMessage(res, `Failed to add the comment: HTTP ${res.status}`);
  }
}

/** The user applied: APPLIED with the dialog's fields, a blank one left out; 204, the
 * caller refetches. */
export async function recordApplication(id: number, details: ApplyDetails): Promise<void> {
  const res = await apiFetch(`${API_BASE}/vacancies/${id}/apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      salaryInApplication: details.salary || undefined,
      usedTailoredResume: details.usedTailoredResume,
      sentCoverLetter: details.sentCoverLetter,
      comment: details.comment || undefined,
    }),
  });
  if (!res.ok) {
    // The server's own words where it has them: a refusal like "already has an
    // application" is the whole answer, and the row shows this line.
    throw await errorMessage(res, `Failed to record application: HTTP ${res.status}`);
  }
}

/** The apply dialog's fields, edited; 204, the caller refetches. */
export async function updateApplication(id: number, input: UpdateApplicationInput): Promise<void> {
  const res = await apiFetch(`${API_BASE}/vacancies/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw await errorMessage(res, `Edit application failed: HTTP ${res.status}`);
  }
}
