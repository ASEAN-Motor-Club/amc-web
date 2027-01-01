import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/svelte-query';
import {
  fireLeaderboardQueryOptions,
  rescueLeaderboardQueryOptions,
  LEADERBOARD_POLL_INTERVAL_MS,
} from './leaderboard.ts';

const jsonResponse = (data: unknown) => ({
  ok: true,
  json: () => Promise.resolve(data),
});

describe('leaderboard query options', () => {
  const mockFetch = vi.fn();
  const originalFetch = global.fetch;
  let queryClient: QueryClient;

  beforeEach(() => {
    global.fetch = mockFetch;
    queryClient = new QueryClient();
  });

  afterEach(() => {
    queryClient.clear();
    global.fetch = originalFetch;
    vi.clearAllMocks();
  });

  it('requests the rescue leaderboard endpoint', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ week_start: '2027-01-04', week: [], all_time: [] }));

    await queryClient.fetchQuery(rescueLeaderboardQueryOptions()());

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain('/api/v1/rescue/leaderboard/');
  });

  it('requests the fire leaderboard endpoint', async () => {
    mockFetch.mockResolvedValue(
      jsonResponse({
        week_start: '2027-01-04',
        week: [],
        all_time: [],
        ladder: [],
        next_promotion: null,
      }),
    );

    await queryClient.fetchQuery(fireLeaderboardQueryOptions()());

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain('/api/v1/fire/leaderboard/');
  });

  it('polls the boards on the slow leaderboard cadence', () => {
    const options = rescueLeaderboardQueryOptions()();

    expect(options.refetchInterval).toBe(LEADERBOARD_POLL_INTERVAL_MS);
    expect(options.staleTime).toBe(LEADERBOARD_POLL_INTERVAL_MS);
    expect(fireLeaderboardQueryOptions()().refetchInterval).toBe(LEADERBOARD_POLL_INTERVAL_MS);
  });
});
