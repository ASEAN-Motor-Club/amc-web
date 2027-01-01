import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/svelte-query';
import { activeFiresQueryOptions, FIRE_POLL_INTERVAL_MS } from './fire.ts';

const jsonResponse = (data: unknown) => ({
  ok: true,
  json: () => Promise.resolve(data),
});

describe('active fires query options', () => {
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

  it('requests the active fires endpoint', async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));

    await queryClient.fetchQuery(activeFiresQueryOptions()());

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain('/api/v1/fire/active/');
  });

  it('polls the endpoint on the fire poller cadence', () => {
    const options = activeFiresQueryOptions()();

    expect(options.refetchInterval).toBe(FIRE_POLL_INTERVAL_MS);
    expect(options.staleTime).toBe(FIRE_POLL_INTERVAL_MS);
  });
});
