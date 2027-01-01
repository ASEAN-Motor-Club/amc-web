import { PUBLIC_API_BASE } from '$app/env/public';
import { createQuery, queryOptions } from '@tanstack/svelte-query';
import { apiClient, type QueryOverrides, type QueryParam } from './_api.ts';

export interface RescueLocation {
  x: number;
  y: number;
  z: number;
}

/** One recent rescue request, anonymized like `/rescue/recent/` (no player names). */
export interface ActiveRescue {
  id: number;
  /** ISO timestamp of the request. */
  timestamp: string;
  message: string;
  /** null when the request carried no location. */
  location: RescueLocation | null;
  responder_count: number;
}

/** A rescue request that carries a location, so a marker can be drawn for it. */
export interface LocatedActiveRescue extends ActiveRescue {
  location: RescueLocation;
}

/**
 * A rescue marker leaves the map this long after the request was made — the
 * backend returns requests from the same 10-minute window.
 */
export const RESCUE_MARKER_TTL_MS = 10 * 60 * 1000;

/** The rescue feed is tiny (requests expire in minutes), one poll a minute is plenty. */
export const RESCUE_POLL_INTERVAL_MS = 30_000;

/**
 * The requests whose markers belong on the map at `nowMs`: they have a location
 * to draw and were requested within the TTL.
 */
export const activeRescueRequests = (
  requests: ActiveRescue[],
  nowMs: number,
): LocatedActiveRescue[] =>
  requests.filter(
    (request): request is LocatedActiveRescue =>
      request.location !== null && nowMs < Date.parse(request.timestamp) + RESCUE_MARKER_TTL_MS,
  );

export interface ActiveRescuesQueryInput {
  /** Overrides spread over the endpoint's defaults. */
  options?: QueryOverrides<ActiveRescue[]>;
}

export const activeRescuesQueryOptions = (input?: QueryParam<ActiveRescuesQueryInput>) => () =>
  queryOptions({
    queryKey: ['rescue', 'active'],
    queryFn: ({ signal }) =>
      apiClient<ActiveRescue[]>(`${PUBLIC_API_BASE}/api/v1/rescue/active/`, signal),
    refetchInterval: RESCUE_POLL_INTERVAL_MS,
    staleTime: RESCUE_POLL_INTERVAL_MS,
    ...input?.().options,
  });

export const createActiveRescuesQuery = (input?: QueryParam<ActiveRescuesQueryInput>) =>
  createQuery(activeRescuesQueryOptions(input));
