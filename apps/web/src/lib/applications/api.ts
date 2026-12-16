import { API_BASE, apiFetch, type CursorPage, parseResponse } from '@/lib/api';
import { STATUS_FILTER_ALL } from '@/lib/vacancies/types';
import {
  type ApplicationListItem,
  type ApplicationSort,
  type ApplicationStatusFilter,
  applicationPageSchema,
  STATUS_FILTER_ACTIVE,
  STATUS_FILTER_TIMEOUT,
} from './types';

export type ApplicationPage = CursorPage<ApplicationListItem>;

/**
 * One page of the pipeline, filtered, sorted and counted by the server (ADR-0030). The dropdown's filter goes out as `status` for a stored
 * status and as `state` for the derived Active / Timeout (ADR-0031); All sends neither.
 */
export async function listApplicationsPage(
  params: {
    filter?: ApplicationStatusFilter;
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
  const { filter = STATUS_FILTER_ALL } = params;
  if (filter === STATUS_FILTER_ACTIVE) query.set('state', 'active');
  else if (filter === STATUS_FILTER_TIMEOUT) query.set('state', 'timedOut');
  else if (filter !== STATUS_FILTER_ALL) query.set('status', filter);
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
