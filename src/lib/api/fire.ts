import { PUBLIC_API_BASE } from '$app/env/public';
import { createQuery, queryOptions } from '@tanstack/svelte-query';
import { apiClient, type QueryOverrides, type QueryParam } from './_api.ts';

/** One fire burning on the server, as the map's live fire layer draws it. */
export interface ActiveFire {
  id: number;
  /** Game UE coordinates (x/y flat, z altitude) in cm. */
  x: number;
  y: number;
  z: number;
  /** Announced place name, or '' when nothing was announced near it. */
  place: string;
  /** Peak cells the fire has grown to. */
  cells: number;
  /** ISO timestamp of the first poll that saw it. */
  first_seen: string;
}

/**
 * The backend's fire poller ticks about every 30 s, so a poll cadence and
 * freshness window of the same length keeps the layer at most one tick behind.
 */
export const FIRE_POLL_INTERVAL_MS = 30_000;

export interface ActiveFiresQueryInput {
  /** Overrides spread over the endpoint's defaults. */
  options?: QueryOverrides<ActiveFire[]>;
}

export const activeFiresQueryOptions = (input?: QueryParam<ActiveFiresQueryInput>) => () =>
  queryOptions({
    queryKey: ['fire', 'active'],
    queryFn: ({ signal }) =>
      apiClient<ActiveFire[]>(`${PUBLIC_API_BASE}/api/v1/fire/active/`, signal),
    refetchInterval: FIRE_POLL_INTERVAL_MS,
    staleTime: FIRE_POLL_INTERVAL_MS,
    ...input?.().options,
  });

export const createActiveFiresQuery = (input?: QueryParam<ActiveFiresQueryInput>) =>
  createQuery(activeFiresQueryOptions(input));
