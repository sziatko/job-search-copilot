import { API_BASE, apiFetch, type CursorPage, parseResponse } from '@/lib/api';
import type { Recommendation } from '@/lib/vacancies/types';
import {
  APPLICATION_STATE,
  type ApplicationListItem,
  type ApplicationSort,
  type ApplicationStatusFilter,
  applicationPageSchema,
} from './types';

export type ApplicationPage = CursorPage<ApplicationListItem>;

/** One page of the pipeline, filtered, sorted and counted by the server (ADR-0030). */
export async function listApplicationsPage(
  params: {
    /** Any of these; a derived Active / Timeout goes alone, and goes out as `state` (ADR-0031). */
    status?: readonly ApplicationStatusFilter[];
    /** Any of these. */
    recommendation?: readonly Recommendation[];
    /** Tag ids, any of them. */
    tag?: readonly number[];
    /** Both ends included; a vacancy without a score is in no range. */
    minScore?: number;
    maxScore?: number;
    /** The last status move: `movedFrom` included, `movedTo` excluded. */
    movedFrom?: Date;
    movedTo?: Date;
    /** Free text over company OR title, or an id (`123`, `#123`). */
    search?: string;
    /** This name's company, whatever its spelling (ADR-0032) — the company modal. */
    sameCompanyAs?: string;
    /** The server's order; it defaults to `newest`. */
    sort?: ApplicationSort;
    /** The `id` of the last row loaded; the page starts after it. */
    cursor?: number;
    limit?: number;
  } = {},
): Promise<ApplicationPage> {
  const query = new URLSearchParams({ limit: String(params.limit ?? 100) });
  const { status = [] } = params;
  if (status.includes(APPLICATION_STATE.ACTIVE)) query.set('state', 'active');
  else if (status.includes(APPLICATION_STATE.TIMEOUT)) query.set('state', 'timedOut');
  else if (status.length > 0) query.set('status', status.join(','));
  if (params.recommendation?.length) query.set('recommendation', params.recommendation.join(','));
  if (params.tag?.length) query.set('tag', params.tag.join(','));
  if (params.minScore !== undefined) query.set('minScore', String(params.minScore));
  if (params.maxScore !== undefined) query.set('maxScore', String(params.maxScore));
  if (params.movedFrom) query.set('movedFrom', params.movedFrom.toISOString());
  if (params.movedTo) query.set('movedTo', params.movedTo.toISOString());
  if (params.search) query.set('search', params.search);
  if (params.sameCompanyAs) query.set('sameCompanyAs', params.sameCompanyAs);
  if (params.sort) query.set('sort', params.sort);
  if (params.cursor !== undefined) query.set('cursor', String(params.cursor));

  const res = await apiFetch(`${API_BASE}/applications?${query}`);
  if (!res.ok) {
    throw new Error(`Failed to load applications: HTTP ${res.status}`);
  }
  return parseResponse(applicationPageSchema, await res.json(), 'Load applications');
}
