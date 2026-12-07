import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { focusManager } from '@tanstack/svelte-query';
import { create, toBinary } from '@bufbuild/protobuf';
import {
  PlayerPositionSchema,
  PlayerPositionsSchema,
  type PlayerPosition,
  type PlayerPositions,
} from './proto/generated/player_positions_pb.ts';
import { prefersReducedMotion } from 'svelte/motion';
import {
  createPlayerInterpolator,
  createInterpolatedPlayerPositionsStream,
  type InterpolatedPlayerPositions,
} from './playerInterpolation.svelte.ts';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  onmessage: ((event: MessageEvent<ArrayBuffer>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  binaryType = '';
  closed = false;

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeWebSocket.instances.push(this);
  }

  close() {
    this.closed = true;
  }

  static get live() {
    return FakeWebSocket.instances.filter((instance) => !instance.closed);
  }
}

const msg = (t: bigint, players: PlayerPosition[]): PlayerPositions =>
  create(PlayerPositionsSchema, { timestampMs: t, players });

const position = (id: string, x: number, hidden = false): PlayerPosition =>
  create(PlayerPositionSchema, {
    uniqueId: id,
    playerName: id,
    x,
    y: 0,
    z: 0,
    hidden,
  });

const frame = (t: bigint, players: PlayerPosition[]): ArrayBuffer =>
  toBinary(PlayerPositionsSchema, create(PlayerPositionsSchema, { timestampMs: t, players }))
    .buffer as ArrayBuffer;

/** Server cadence: snapshots arrive every 1000ms. */
const ARRIVAL_MS = 1000;

describe('playerInterpolation', () => {
  const originalWebSocket = window.WebSocket;
  /** Faked wall clock shared by performance.now(); rAF frames use the same values. */
  let clock = 0;
  /** Faked rAF: captured callbacks fire with chosen timestamps, in registration order. */
  let rafCallbacks: ((now: number) => void)[];
  let dispose: (() => void) | undefined;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    rafCallbacks = [];
    clock = 0;
    window.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    vi.stubGlobal('performance', { now: () => clock });
    vi.stubGlobal('requestAnimationFrame', (cb: (now: number) => void) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
  });

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    window.WebSocket = originalWebSocket;
    focusManager.setFocused(undefined);
    vi.unstubAllGlobals();
    // Restore a possible test override of the media query.
    delete (Object.getOwnPropertyDescriptor(prefersReducedMotion, 'current') as PropertyDescriptor)
      ?.get;
  });

  /** Fires all pending rAF callbacks at `now` and drains callbacks they scheduled. */
  const runFrame = (now: number) => {
    clock = now;
    const queued = rafCallbacks;
    rafCallbacks = [];
    for (const cb of queued) cb(now);
  };

  /** Runs the stream inside an effect root, mirroring component initialization. */
  const mount = async (enabled = true) => {
    let stream!: InterpolatedPlayerPositions;
    dispose = $effect.root(() => {
      stream = createInterpolatedPlayerPositionsStream(() => ({ enabled }));
    });
    await tick();
    return stream;
  };

  const push = async (payload: ArrayBuffer) => {
    FakeWebSocket.live[0]?.onmessage?.(new MessageEvent('message', { data: payload }));
    await tick();
  };

  /** Ticks at 60fps from `from` to `to`, collecting every rendered x. */
  const play = (interp: ReturnType<typeof createPlayerInterpolator>, from: number, to: number) => {
    const xs: number[] = [];
    for (let now = from; now <= to; now += ARRIVAL_MS / 60) {
      const out = interp.tick(now);
      if (out) xs.push(out.players[0].x);
    }
    return xs;
  };

  describe('createPlayerInterpolator', () => {
    it('returns undefined with no frames', () => {
      const interp = createPlayerInterpolator();
      expect(interp.tick(0)).toBeUndefined();
    });

    it('holds a lone frame as an uninterpolated passthrough', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(1000n, [position('a', 1)]));
      expect(interp.tick(500)?.players).toHaveLength(1);
      expect(interp.tick(500)?.players[0].x).toBe(1);
    });

    it('starts its render clock behind the newest snapshot', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(1000n, [position('a', 0)]));
      interp.push(msg(2000n, [position('a', 10)]));
      interp.push(msg(3000n, [position('a', 20)]));

      // 1.2 snapshot intervals of delay: the newest frame is still 1200ms away, so the
      // render sits inside the first segment rather than on the newest snapshot.
      const out = interp.tick(0);
      expect(out?.players[0].x).toBeGreaterThan(0);
      expect(out?.players[0].x).toBeLessThan(10);
      expect(out?.timestampMs).toBe(1800n);
    });

    it('plays a stream whose timestamp deltas jitter against its arrivals without a handover hop', () => {
      const interp = createPlayerInterpolator();
      // Prod shape from the live feed: a 1000ms arrival cadence carrying ~974ms
      // timestamp deltas with an occasional dropped sampler tick (1216ms), all at a
      // steady 10 m/s. Chaining the render clock by the data delta let that jitter
      // accumulate, so each handover snapped the marker forward by the un-played
      // remainder of the segment -- one step per snapshot.
      const DELTAS_MS = [974, 974, 974, 974, 974, 974, 974, 1216];
      const SPEED_CM_PER_MS = 1; // 10 m/s in Unreal cm
      let dataT = 1000;
      let x = 0;
      interp.push(msg(BigInt(dataT), [position('a', x)]));
      const moves: number[] = [];
      let prev: number | undefined;
      for (let snap = 1; snap <= 40; snap++) {
        const delta = DELTAS_MS[(snap - 1) % DELTAS_MS.length];
        dataT += delta;
        x += delta * SPEED_CM_PER_MS;
        interp.push(msg(BigInt(dataT), [position('a', x)]));
        for (const rendered of play(interp, (snap - 1) * ARRIVAL_MS, snap * ARRIVAL_MS)) {
          if (prev !== undefined) moves.push(rendered - prev);
          prev = rendered;
        }
      }

      const sorted = [...moves].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      // Steady playback: a frame carries one 60th of a snapshot's worth of data time.
      expect(median).toBeCloseTo(16.3, 0);
      // No frame outruns the rest: a truncated handover shows up as a single step of
      // many frames' worth of travel.
      expect(Math.max(...moves)).toBeLessThan(median * 2);
      expect(Math.min(...moves)).toBeGreaterThan(0);
      // The render margin keeps the marker behind the newest snapshot - the clock
      // absorbs the jitter instead of running past the data or drifting away from it.
      const lagSnapshots = (x - (prev ?? 0)) / median / 60;
      expect(lagSnapshots).toBeGreaterThan(0.3);
      expect(lagSnapshots).toBeLessThan(2.5);
    });

    it('holds the newest snapshot while the next one is late, never extrapolating', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(1000n, [position('a', 0)]));
      interp.push(msg(2000n, [position('a', 10)]));

      const xs = play(interp, 0, 20_000);
      expect(Math.max(...xs)).toBe(10);
      expect(interp.tick(20_000)?.timestampMs).toBe(2000n);
    });

    it('linearly interpolates between the two frames bracketing the render time', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(1000n, [position('a', 0)]));
      interp.push(msg(2000n, [position('a', 10)]));

      // The delay reaches past the oldest frame, so the clock holds its start.
      const first = interp.tick(0);
      expect(first?.timestampMs).toBe(1000n);
      expect(first?.players[0].x).toBe(0);
      // Then it advances with the wall clock, strictly inside the segment.
      const xs = play(interp, ARRIVAL_MS / 60, 500);
      expect(xs[0]).toBeGreaterThan(0);
      expect(xs.at(-1)).toBeLessThan(10);
      expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    });

    it('snaps teleports instead of sweeping across the map', () => {
      const interp = createPlayerInterpolator();
      // Coordinates are Unreal cm: 100 m in 1 s = 36 000 cm = 360 km/h, above any
      // vehicle, so the move snaps to the newest snapshot instead of gliding.
      interp.push(msg(1000n, [position('a', 0)]));
      interp.push(msg(2000n, [position('a', 36_000)]));
      interp.push(msg(3000n, [position('a', 36_100)]));

      expect(play(interp, 0, 1000).every((x) => x >= 36_000)).toBe(true);
    });

    it('interpolates at the threshold boundary', () => {
      const interp = createPlayerInterpolator();
      // 300 km/h ≈ 8333.3 cm over 1 s: exactly at the limit, still interpolated.
      interp.push(msg(1000n, [position('a', 0)]));
      interp.push(msg(2000n, [position('a', 8333.3)]));
      interp.push(msg(3000n, [position('a', 16_666.6)]));

      // 80% into the 1000→2000 segment: interpolated, not snapped to either endpoint.
      const out = interp.tick(0);
      expect(out?.players[0].x).toBeCloseTo(6666.64);
      expect(out?.players[0].x).toBeLessThan(8333.3);
    });

    it('snaps joins, leaves and hidden toggles instead of interpolating them', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(1000n, [position('a', 0), position('gone', 5), position('hider', 7, true)]));
      interp.push(msg(2000n, [position('a', 10), position('new', 3), position('hider', 7, true)]));
      // A third frame puts the render clock inside the 1000→2000 segment.
      interp.push(msg(3000n, [position('a', 20), position('new', 3), position('hider', 7, true)]));

      const out = interp.tick(0);
      const byId = new Map((out?.players ?? []).map((p) => [p.uniqueId, p]));
      // Present in both: mid-segment, so strictly between the endpoints.
      expect(byId.get('a')?.x).toBeGreaterThan(0);
      expect(byId.get('a')?.x).toBeLessThan(10);
      // Joined after the segment start: newest snapshot value, no glide from nowhere.
      expect(byId.get('new')?.x).toBe(3);
      // Left before the segment end: gone immediately, no fade toward stale coords.
      expect(byId.has('gone')).toBe(false);
      // Hidden both sides: rendered, but raw (its coords are withheld data).
      expect(byId.get('hider')?.x).toBe(7);
    });

    it('returns the identical object while the render clock is unchanged', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(1000n, [position('a', 0)]));
      interp.push(msg(2000n, [position('a', 10)]));
      const first = interp.tick(100);
      expect(interp.tick(100)).toBe(first);
      // A later frame moves the clock, so the rendered snapshot is rebuilt.
      expect(interp.tick(200)).not.toBe(first);
    });

    it('drops duplicate and reordered frames', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(1000n, [position('a', 0)]));
      interp.push(msg(2000n, [position('a', 10)]));
      interp.push(msg(2000n, [position('a', 99)]));
      interp.push(msg(1500n, [position('a', 99)]));

      const xs = play(interp, 0, 1000);
      // The poisoned frames never entered the buffer.
      expect(xs.every((x) => x <= 10)).toBe(true);
      expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    });

    it('flushes stale frames when the server clock jumps backwards', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(10_000n, [position('a', 1)]));
      interp.push(msg(11_000n, [position('a', 2)]));
      interp.push(msg(500n, [position('a', 3)]));
      // The stale buffer is discarded wholesale; the fresh timeline renders immediately.
      expect(interp.tick(1)?.players[0].x).toBe(3);
    });

    it('ignores frames without a usable snapshot timestamp', () => {
      const interp = createPlayerInterpolator();
      interp.push(create(PlayerPositionsSchema, { players: [position('a', 1)] }));
      interp.push(msg(0n, [position('a', 2)]));
      interp.push(msg(-5n, [position('a', 3)]));
      expect(interp.tick(0)).toBeUndefined();
    });

    it('reset clears the buffer', () => {
      const interp = createPlayerInterpolator();
      interp.push(msg(1000n, [position('a', 0)]));
      interp.reset();
      expect(interp.tick(0)).toBeUndefined();
    });
  });

  describe('createInterpolatedPlayerPositionsStream', () => {
    it('renders behind the newest snapshot: the newest frame is not drawn on arrival', async () => {
      const stream = await mount();
      await push(frame(1000n, [position('1', 0)]));
      runFrame(0);
      await push(frame(2000n, [position('1', 10)]));
      runFrame(ARRIVAL_MS);
      await push(frame(3000n, [position('1', 20)]));
      runFrame(2 * ARRIVAL_MS);

      expect(stream.status).toBe('success');
      expect(stream.data?.players[0].x).toBeGreaterThan(0);
      expect(stream.data?.players[0].x).toBeLessThan(20);
      expect(stream.snapshot?.timestampMs).toBe(3000n);
    });

    it('advances the interpolation on subsequent rAF frames', async () => {
      const stream = await mount();
      await push(frame(1000n, [position('1', 0)]));
      runFrame(0);
      await push(frame(2000n, [position('1', 10)]));
      runFrame(ARRIVAL_MS / 2);
      await push(frame(3000n, [position('1', 20)]));
      runFrame(ARRIVAL_MS);

      runFrame(ARRIVAL_MS + 100);
      const before = stream.data?.players[0].x ?? Number.NaN;
      runFrame(ARRIVAL_MS + 200);
      expect(stream.data?.players[0].x ?? Number.NaN).toBeGreaterThan(before);
    });

    it('clears rendered data when the stream is disabled', async () => {
      const stream = await mount(true);
      await push(frame(1000n, [position('1', 0)]));
      await push(frame(2000n, [position('1', 10)]));
      runFrame(500);
      expect(stream.data?.players).toHaveLength(1);

      dispose?.();
      dispose = undefined;
      let next!: InterpolatedPlayerPositions;
      dispose = $effect.root(() => {
        next = createInterpolatedPlayerPositionsStream(() => ({ enabled: false }));
      });
      await tick();

      expect(next.status).toBe('pending');
      expect(next.data).toBeUndefined();
    });

    it('renders raw snapshots without a clock under reduced motion', async () => {
      Object.defineProperty(prefersReducedMotion, 'current', {
        configurable: true,
        get: () => true,
      });
      const stream = await mount();
      await push(frame(1000n, [position('1', 7)]));

      expect(stream.data?.players[0].x).toBe(7);
      expect(rafCallbacks).toHaveLength(0);
    });

    it('renders raw snapshots when the backend sends no timestamp', async () => {
      const stream = await mount();
      // Zero timestampMs: the interpolator bypass, not the interpolation path.
      await push(frame(0n, [position('1', 7)]));

      expect(stream.data?.players[0].x).toBe(7);
    });
  });
});
