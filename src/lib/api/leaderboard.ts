import { PUBLIC_API_BASE } from '$app/env/public';
import { createQuery, queryOptions } from '@tanstack/svelte-query';
import { apiClient, type QueryOverrides, type QueryParam } from './_api.ts';

export interface RescueLeaderboardEntry {
  /** Newest character name of the responding player. */
  name: string;
  /** Rescue responses credited to the player. */
  count: number;
}

export interface RescueLeaderboard {
  /** ISO date (Monday) of the current game-local week. */
  week_start: string;
  week: RescueLeaderboardEntry[];
  all_time: RescueLeaderboardEntry[];
}

export interface FireLeaderboardEntry {
  name: string;
  responses: number;
  /** Cells credited this week (or lifetime, on the all-time board). */
  cells: number;
  /** FD rank earned on lifetime cells, or null below the first rung. */
  rank: string | null;
}

export interface FireLadderRung {
  rank: string;
  threshold: number;
  holders: string[];
}

export interface FireNextPromotion {
  name: string;
  cells: number;
  rank: string;
  threshold: number;
}

export interface FireLeaderboard {
  week_start: string;
  week: FireLeaderboardEntry[];
  all_time: FireLeaderboardEntry[];
  ladder: FireLadderRung[];
  next_promotion: FireNextPromotion | null;
}

/** The boards move slowly (weekly buckets), so a five-minute poll is plenty. */
export const LEADERBOARD_POLL_INTERVAL_MS = 5 * 60 * 1000;

export interface RescueLeaderboardQueryInput {
  /** Overrides spread over the endpoint's defaults. */
  options?: QueryOverrides<RescueLeaderboard>;
}

export const rescueLeaderboardQueryOptions =
  (input?: QueryParam<RescueLeaderboardQueryInput>) => () =>
    queryOptions({
      queryKey: ['rescue', 'leaderboard'],
      queryFn: ({ signal }) =>
        apiClient<RescueLeaderboard>(`${PUBLIC_API_BASE}/api/v1/rescue/leaderboard/`, signal),
      refetchInterval: LEADERBOARD_POLL_INTERVAL_MS,
      staleTime: LEADERBOARD_POLL_INTERVAL_MS,
      ...input?.().options,
    });

export const createRescueLeaderboardQuery = (input?: QueryParam<RescueLeaderboardQueryInput>) =>
  createQuery(rescueLeaderboardQueryOptions(input));

export interface FireLeaderboardQueryInput {
  /** Overrides spread over the endpoint's defaults. */
  options?: QueryOverrides<FireLeaderboard>;
}

export const fireLeaderboardQueryOptions = (input?: QueryParam<FireLeaderboardQueryInput>) => () =>
  queryOptions({
    queryKey: ['fire', 'leaderboard'],
    queryFn: ({ signal }) =>
      apiClient<FireLeaderboard>(`${PUBLIC_API_BASE}/api/v1/fire/leaderboard/`, signal),
    refetchInterval: LEADERBOARD_POLL_INTERVAL_MS,
    staleTime: LEADERBOARD_POLL_INTERVAL_MS,
    ...input?.().options,
  });

export const createFireLeaderboardQuery = (input?: QueryParam<FireLeaderboardQueryInput>) =>
  createQuery(fireLeaderboardQueryOptions(input));
