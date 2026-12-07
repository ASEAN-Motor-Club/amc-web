import { prefersReducedMotion } from 'svelte/motion';
import { create } from '@bufbuild/protobuf';
import {
  PlayerPositionSchema,
  PlayerPositionsSchema,
  type PlayerPosition,
  type PlayerPositions,
} from './proto/generated/player_positions_pb.ts';
import { createPlayerPositionsV2Stream, type PlayerStreamInput } from './player.ts';
import { dist2DSq } from '#lib/utils/math/vectors.ts';
import type { QueryParam } from './_api.ts';
import type { StreamResult } from './_stream.svelte.ts';

/**
 * Smooth player rendering: positions play back on a render clock that trails the
 * newest received snapshot by a fixed margin, interpolating between the two snapshots
 * that bracket the render time.
 *
 * The clock advances with the rAF wall clock and is eased toward
 * `newest.timestampMs - delay` by a first-order correction, so the playback rate
 * self-tunes to the stream's real cadence. A snapshot only ever EXTENDS the buffer,
 * and a handover never moves the clock, so a segment can never be truncated.
 * (Chaining the clock by snapshot deltas instead snapped the marker forward by the
 * un-played remainder of the segment once per snapshot, whenever the arrival cadence
 * and the `timestampMs` deltas disagreed.)
 *
 * Everything else (roster, vehicle, hidden flag) is the newer snapshot's value.
 */

interface Frame {
  /** Snapshot epoch ms (protobuf timestampMs). */
  t: number;
  players: PlayerPosition[];
}

/** No game vehicle reaches this; a faster implied displacement is a teleport/respawn. */
const MAX_INTERPOLATED_SPEED_KMH = 300;
/** Game coordinates are Unreal centimeters. */
const CM_PER_M = 100;
/** Snapshot interval assumed until two timestamps have been seen. */
const DEFAULT_INTERVAL_MS = 1000;
/** Render this many snapshot intervals behind the newest frame: enough buffer that a
 * snapshot arriving a little late never starves the clock, plus headroom over the
 * interval itself. Costs exactly this much render delay. */
const DELAY_FACTOR = 1.2;
/** Smoothing for the observed snapshot interval: a sampler stall must not move the
 * delay much, or the render delay itself would breathe. */
const INTERVAL_SMOOTHING = 0.2;
/** Lag the clock's rate controller tries to close per second: a 1s lag asks for 2x
 * speed, 0.5s for 1.5x, and the result is smoothed by `RATE_TAU_MS` so drift shows up
 * as a change of playback rate instead of a step. */
const CLOCK_TAU_MS = 1000;
/** Smoothing for the playback rate itself - the clock never jumps. */
const RATE_TAU_MS = 500;
/** Playback rate bounds: catch up / fall back without ever looking like a teleport. */
const MIN_RATE = 0.8;
const MAX_RATE = 1.25;
/** A wall-clock gap this long is a stopped clock (backgrounded tab, rAF paused), not
 * playback: re-anchor instead of easing forward through it. */
const MAX_FRAME_GAP_MS = 1000;
/** Frames buffered; the delay needs two, the rest absorb bursts and reordering. */
const MAX_BUFFERED_FRAMES = 8;

export interface PlayerInterpolator {
  /** Feeds one decoded snapshot; duplicates and reordered frames are dropped. */
  push: (msg: PlayerPositions) => void;
  /** Drops buffered frames and the render clock (stream disabled or reset). */
  reset: () => void;
  /**
   * Advances the render clock to `nowMs` (a rAF timestamp) and returns the interpolated
   * snapshot. Returns the same object while the render clock is unchanged, so consumers
   * can skip no-op frames.
   */
  tick: (nowMs: number) => PlayerPositions | undefined;
}

export const createPlayerInterpolator = (): PlayerInterpolator => {
  /** Ascending snapshot buffer; the newest frame is always the last entry. */
  let frames: Frame[] = [];
  /** Smoothed snapshot interval, in ms of data time. */
  let interval = 0;
  /** Data timestamp currently being rendered. `undefined` until the first tick. */
  let renderT: number | undefined;
  /** Playback rate of the render clock, in data-ms per wall-ms. */
  let rate = 1;
  /** Smoothed distance between the render clock and its target. The target steps by a
   * whole snapshot interval once per arrival, so the raw gap sawtooths; steering on the
   * smoothed gap keeps the rate steady instead of pulsing with every push. */
  let lag = 0;
  /** rAF timestamp of the previous tick, for the wall-clock delta. */
  let lastTick: number | undefined;
  let lastEmit: { renderT: number; out: PlayerPositions } | undefined;

  /** Render delay: the buffer a late snapshot needs, in data time. */
  const delay = () => Math.max(interval === 0 ? DEFAULT_INTERVAL_MS : interval, 1) * DELAY_FACTOR;

  const interpolate = (a: Frame, b: Frame, alpha: number): PlayerPositions => {
    if (a === b) {
      return create(PlayerPositionsSchema, {
        players: b.players,
        timestampMs: BigInt(Math.round(b.t)),
      });
    }
    const players = b.players.map((p) => {
      // Joins, leaves and hidden toggles snap to the newest snapshot; only real
      // movement (present and visible in both) interpolates. Hidden coordinates are
      // withheld (0,0) and must never be interpolated from or to.
      const prev = a.players.find((q) => q.uniqueId === p.uniqueId);
      if (!prev || prev.hidden || p.hidden) return p;
      // Coordinates are Unreal cm; convert the m/s threshold to cm/s. Compare squared
      // distances so no sqrt is needed.
      const dtS = (b.t - a.t) / 1000;
      const maxD = MAX_INTERPOLATED_SPEED_KMH * (1000 / 3600) * Math.max(dtS, 0.001) * CM_PER_M;
      if (dist2DSq(prev, p) > maxD * maxD) {
        return p;
      }
      return create(PlayerPositionSchema, {
        ...p,
        x: prev.x + (p.x - prev.x) * alpha,
        y: prev.y + (p.y - prev.y) * alpha,
        z: prev.z + (p.z - prev.z) * alpha,
      });
    });
    return create(PlayerPositionsSchema, {
      players,
      timestampMs: BigInt(Math.round(a.t + (b.t - a.t) * alpha)),
    });
  };

  const restart = () => {
    frames = [];
    interval = 0;
    renderT = undefined;
    rate = 1;
    lag = 0;
    lastTick = undefined;
    lastEmit = undefined;
  };

  return {
    push(msg) {
      const t = Number(msg.timestampMs);
      // Without a snapshot timestamp the frame has no place on the render timeline.
      if (!Number.isFinite(t) || t <= 0) return;
      const newest = frames.at(-1);
      if (newest && t <= newest.t) {
        // A duplicate or reordered frame adds nothing to the timeline.
        if (t >= frames[0].t) return;
        // A backward clock (server restart) would otherwise freeze the buffer forever.
        restart();
      }
      if (frames.length > 0) {
        const delta = t - frames[frames.length - 1].t;
        interval = interval === 0 ? delta : interval + (delta - interval) * INTERVAL_SMOOTHING;
      }
      frames.push({ t, players: msg.players });
      if (frames.length > MAX_BUFFERED_FRAMES) frames.shift();
    },

    reset: restart,

    tick(nowMs) {
      if (frames.length === 0) return undefined;
      const newest = frames[frames.length - 1];
      const target = newest.t - delay();
      const dt = lastTick === undefined ? 0 : nowMs - lastTick;
      lastTick = nowMs;

      if (renderT === undefined || dt > MAX_FRAME_GAP_MS) {
        // First tick, or the clock stopped: start where the data says.
        renderT = target;
        rate = 1;
      } else if (dt > 0) {
        renderT += dt * rate;
        // The clock tracks the wall clock at `rate`, and the rate is steered by the lag,
        // so drift is paid back as a change of playback speed, never as a step. A rate
        // (rather than a position) correction leaves no steady-state lag behind.
        lag += (target - renderT - lag) * (1 - Math.exp(-dt / CLOCK_TAU_MS));
        const wanted = Math.min(Math.max(1 + lag / CLOCK_TAU_MS, MIN_RATE), MAX_RATE);
        rate += (wanted - rate) * (1 - Math.exp(-dt / RATE_TAU_MS));
      }
      // Never render outside the buffered data: hold the oldest frame while the buffer
      // is starved, hold the newest while the next snapshot is late.
      renderT = Math.min(Math.max(renderT, frames[0].t), newest.t);

      if (lastEmit?.renderT === renderT) return lastEmit.out;

      let i = 0;
      while (i + 1 < frames.length && frames[i + 1].t <= renderT) i++;
      const start = frames[i];
      const end = frames[i + 1] ?? start;
      const span = end.t - start.t;
      const alpha = span > 0 ? Math.min(Math.max((renderT - start.t) / span, 0), 1) : 1;

      const out = interpolate(start, end, alpha);
      lastEmit = { renderT, out };
      return out;
    },
  };
};

export interface InterpolatedPlayerPositions extends StreamResult<PlayerPositions> {
  /** Newest decoded snapshot, uninterpolated - exact data for text readouts. */
  readonly snapshot: PlayerPositions | undefined;
}

export const createInterpolatedPlayerPositionsStream = (
  input?: QueryParam<PlayerStreamInput>,
): InterpolatedPlayerPositions => {
  const stream = createPlayerPositionsV2Stream(input);
  const interp = createPlayerInterpolator();

  let data = $state.raw<PlayerPositions | undefined>(undefined);

  // Per message: buffer the snapshot; reduced motion renders it raw, without a clock.
  $effect(() => {
    const msg = stream.data;
    if (msg && msg.timestampMs > 0n) {
      interp.push(msg);
    } else if (msg) {
      // A backend without snapshot timestamps: render raw rather than showing nothing.
      data = msg;
    } else {
      // A stream has no cache to fall back on - disabled or reset clears the buffer.
      interp.reset();
      data = undefined;
    }
    if (prefersReducedMotion.current) data = msg;
  });

  // Per stream lifecycle: the rAF render clock, only while there is something to play.
  $effect(() => {
    if (prefersReducedMotion.current || stream.status === 'pending') return;
    let raf = 0;
    const loop = (nowMs: number) => {
      data = interp.tick(nowMs) ?? data;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  });

  return {
    get data() {
      return data;
    },
    get error() {
      return stream.error;
    },
    get status() {
      return stream.status;
    },
    get isPending() {
      return stream.isPending;
    },
    get isSuccess() {
      return stream.isSuccess;
    },
    get isError() {
      return stream.isError;
    },
    get snapshot() {
      return stream.data;
    },
  };
};
