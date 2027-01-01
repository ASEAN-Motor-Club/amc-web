import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { QueryClient } from '@tanstack/svelte-query';
import {
  activeRescueRequests,
  activeRescuesQueryOptions,
  RESCUE_MARKER_TTL_MS,
  RESCUE_POLL_INTERVAL_MS,
  type ActiveRescue,
} from './rescue.ts';

const jsonResponse = (data: unknown) => ({
  ok: true,
  json: () => Promise.resolve(data),
});

const T0 = Date.parse('2027-01-01T12:00:00Z');

const rescue = (overrides: Partial<ActiveRescue> = {}): ActiveRescue => ({
  id: 1,
  timestamp: new Date(T0).toISOString(),
  message: 'Stuck on the hill',
  location: { x: 100, y: 200, z: 30 },
  responder_count: 0,
  ...overrides,
});

describe('active rescue requests', () => {
  it('keeps a request while it is younger than the 10-minute TTL', () => {
    const now = T0 + RESCUE_MARKER_TTL_MS - 1;
    expect(activeRescueRequests([rescue()], now).map((r) => r.id)).toEqual([1]);
  });

  it('drops a request the moment the TTL expires', () => {
    const now = T0 + RESCUE_MARKER_TTL_MS;
    expect(activeRescueRequests([rescue()], now)).toEqual([]);
  });

  it('drops requests that carry no location', () => {
    const request = rescue({ location: null });
    expect(activeRescueRequests([request], T0 + 1_000)).toEqual([]);
  });

  it('keeps a request whose timestamp is slightly in the future (clock skew)', () => {
    const request = rescue({ timestamp: new Date(T0 + 5_000).toISOString() });
    expect(activeRescueRequests([request], T0).map((r) => r.id)).toEqual([1]);
  });

  it('keeps only the live requests out of a mixed feed', () => {
    const now = T0 + 5 * 60 * 1000;
    const fresh = rescue({ id: 1 });
    const stale = rescue({
      id: 2,
      timestamp: new Date(T0 - RESCUE_MARKER_TTL_MS).toISOString(),
    });
    const unlocated = rescue({ id: 3, location: null });
    expect(activeRescueRequests([fresh, stale, unlocated], now).map((r) => r.id)).toEqual([1]);
  });
});

describe('active rescues query options', () => {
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

  it('requests the active rescues endpoint', async () => {
    mockFetch.mockResolvedValue(jsonResponse([]));

    await queryClient.fetchQuery(activeRescuesQueryOptions()());

    const url = mockFetch.mock.calls[0][0] as string;
    expect(url).toContain('/api/v1/rescue/active/');
  });

  it('polls the endpoint so new requests land on the map', () => {
    const options = activeRescuesQueryOptions()();

    expect(options.refetchInterval).toBe(RESCUE_POLL_INTERVAL_MS);
    expect(options.staleTime).toBe(RESCUE_POLL_INTERVAL_MS);
  });
});
