<script lang="ts">
  import Card from '#lib/ui/Card/Card.svelte';
  import CommonHead from '#lib/components/CommonHead/CommonHead.svelte';
  import { createActiveFiresQuery } from '#lib/api/fire.ts';
  import {
    activeRescueRequests,
    createActiveRescuesQuery,
    RESCUE_MARKER_TTL_MS,
  } from '#lib/api/rescue.ts';
  import {
    createFireLeaderboardQuery,
    createRescueLeaderboardQuery,
  } from '#lib/api/leaderboard.ts';
  import { formatDistanceStrict } from '#lib/date.ts';
  import { rtDate } from '#lib/realtimeDate.svelte.ts';
  import { m } from '#messages';

  interface Props {
    fullScreen: boolean;
  }

  const { fullScreen }: Props = $props();

  const activeFiresQuery = createActiveFiresQuery();
  const activeRescuesQuery = createActiveRescuesQuery();
  const rescueLeaderboardQuery = createRescueLeaderboardQuery();
  const fireLeaderboardQuery = createFireLeaderboardQuery();

  const rescueLeaderboard = $derived(rescueLeaderboardQuery.data);
  const rescueLeaderboardLoading = $derived(rescueLeaderboardQuery.isPending);
  const fireLeaderboard = $derived(fireLeaderboardQuery.data);
  const fireLeaderboardLoading = $derived(fireLeaderboardQuery.isPending);

  const fires = $derived(activeFiresQuery.data ?? []);
  const firesLoading = $derived(activeFiresQuery.isPending);

  const now = $derived(rtDate.d.getTime());

  /** A rescue request leaves the list the moment its 10-minute marker TTL runs out. */
  const rescues = $derived(activeRescueRequests(activeRescuesQuery.data ?? [], now));
  const rescuesLoading = $derived(activeRescuesQuery.isPending);

  const timeLeft = (expiresAt: number) =>
    formatDistanceStrict(expiresAt, now, { roundingMethod: 'floor' });

  const gridClass = (minWidth: string) =>
    [
      'grid justify-items-stretch gap-8',
      fullScreen &&
        `sm:grid-cols-[repeat(auto-fill,_minmax(calc(var(--spacing)_*_${minWidth}),_1fr))]`,
    ] as const;
</script>

<div class="flex h-full flex-col">
  <CommonHead class="border-b border-gray-500/20">{m['rescue.title']()}</CommonHead>
  <!-- Scrollable on a small viewport, so it must be reachable from the keyboard. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div class="overflow-y-auto p-8" tabindex="0" role="region" aria-label={m['rescue.title']()}>
    <section class="flex flex-col gap-4">
      <h2
        class="text-lg font-bold tracking-wide text-orange-800 uppercase contrast-more:text-orange-900 dark:text-orange-400 dark:contrast-more:text-orange-300"
      >
        {m['map.poi.fire']()}
      </h2>
      {#if firesLoading}
        <div class={gridClass('70')}>
          {#each Array(3) as _, i (i)}
            <Card loading><div class="h-14 w-full"></div></Card>
          {/each}
        </div>
      {:else if fires.length === 0}
        <div class="text-sm text-text-600 dark:text-text-400">{m['rescue.no_fires']()}</div>
      {:else}
        <div class={gridClass('70')}>
          {#each fires as fire (fire.id)}
            <Card class="flex flex-col gap-1">
              <div class="flex items-baseline justify-between gap-2">
                <span class="text-lg font-semibold">
                  {m['map.fire_label']({ id: fire.id })}
                </span>
                <span class="text-xs text-text-600 dark:text-text-400">
                  {m['map.fire_cells']({ cells: fire.cells })}
                </span>
              </div>
              <div class="text-sm">
                {fire.place || m['rescue.unknown_place']()}
              </div>
              <div class="text-xs text-text-600 dark:text-text-400">
                {m['rescue.burning']({
                  time: timeLeft(Date.parse(fire.first_seen)),
                })}
              </div>
            </Card>
          {/each}
        </div>
      {/if}
    </section>

    <section class="mt-10 flex flex-col gap-4">
      <h2
        class="text-lg font-bold tracking-wide text-blue-700 uppercase contrast-more:text-blue-900 dark:text-blue-400 dark:contrast-more:text-blue-300"
      >
        {m['map.poi.rescue']()}
      </h2>
      {#if rescuesLoading}
        <div class={gridClass('70')}>
          {#each Array(2) as _, i (i)}
            <Card loading><div class="h-14 w-full"></div></Card>
          {/each}
        </div>
      {:else if rescues.length === 0}
        <div class="text-sm text-text-600 dark:text-text-400">{m['rescue.no_rescues']()}</div>
      {:else}
        <div class={gridClass('70')}>
          {#each rescues as request (request.id)}
            <Card class="flex flex-col gap-1">
              <span class="text-lg font-semibold">
                {request.message || m['map.rescue_request']()}
              </span>
              <div class="text-xs text-text-600 dark:text-text-400">
                {m['map.rescue_responders']({ count: request.responder_count })} ·
                {m['rescue.expires_in']({
                  time: timeLeft(Date.parse(request.timestamp) + RESCUE_MARKER_TTL_MS),
                })}
              </div>
            </Card>
          {/each}
        </div>
      {/if}
    </section>

    <div class={['mt-10 grid gap-10', fullScreen && 'sm:grid-cols-2']}>
      <section class="flex flex-col gap-4">
        <h2
          class="text-lg font-bold tracking-wide text-blue-700 uppercase contrast-more:text-blue-900 dark:text-blue-400 dark:contrast-more:text-blue-300"
        >
          {m['leaderboard.rescue_title']()}
        </h2>
        {#if rescueLeaderboardLoading}
          <Card loading><div class="h-24 w-full"></div></Card>
        {:else}
          <Card class="flex flex-col gap-4">
            <div>
              <h3
                class="mb-2 text-xs font-bold tracking-wide text-text-600 uppercase dark:text-text-400"
              >
                {m['leaderboard.this_week']()}
              </h3>
              {#if rescueLeaderboard && rescueLeaderboard.week.length > 0}
                <ol class="flex flex-col gap-1">
                  {#each rescueLeaderboard.week as entry, i (entry.name)}
                    <li class="flex justify-between gap-2 text-sm">
                      <span>
                        <span class="text-text-600 dark:text-text-400">{i + 1}.</span>
                        <span class="font-semibold">{entry.name}</span>
                      </span>
                      <span class="text-text-600 tabular-nums dark:text-text-400">
                        {m['leaderboard.responses']({ count: entry.count })}
                      </span>
                    </li>
                  {/each}
                </ol>
              {:else}
                <div class="text-sm text-text-600 dark:text-text-400">
                  {m['leaderboard.no_rescue_responses_week']()}
                </div>
              {/if}
            </div>
            <div>
              <h3
                class="mb-2 text-xs font-bold tracking-wide text-text-600 uppercase dark:text-text-400"
              >
                {m['leaderboard.all_time']()}
              </h3>
              {#if rescueLeaderboard && rescueLeaderboard.all_time.length > 0}
                <ol class="flex flex-col gap-1">
                  {#each rescueLeaderboard.all_time as entry, i (entry.name)}
                    <li class="flex justify-between gap-2 text-sm">
                      <span>
                        <span class="text-text-600 dark:text-text-400">{i + 1}.</span>
                        <span class="font-semibold">{entry.name}</span>
                      </span>
                      <span class="text-text-600 tabular-nums dark:text-text-400">
                        {m['leaderboard.responses']({ count: entry.count })}
                      </span>
                    </li>
                  {/each}
                </ol>
              {:else}
                <div class="text-sm text-text-600 dark:text-text-400">
                  {m['leaderboard.no_rescue_responses']()}
                </div>
              {/if}
            </div>
          </Card>
        {/if}
      </section>

      <section class="flex flex-col gap-4">
        <h2
          class="text-lg font-bold tracking-wide text-orange-800 uppercase contrast-more:text-orange-900 dark:text-orange-400 dark:contrast-more:text-orange-300"
        >
          {m['leaderboard.fire_title']()}
        </h2>
        {#if fireLeaderboardLoading}
          <Card loading><div class="h-24 w-full"></div></Card>
        {:else}
          <Card class="flex flex-col gap-4">
            <div>
              <h3
                class="mb-2 text-xs font-bold tracking-wide text-text-600 uppercase dark:text-text-400"
              >
                {m['leaderboard.this_week']()}
              </h3>
              {#if fireLeaderboard && fireLeaderboard.week.length > 0}
                <ol class="flex flex-col gap-1">
                  {#each fireLeaderboard.week as entry, i (entry.name)}
                    <li class="flex justify-between gap-2 text-sm">
                      <span>
                        <span class="text-text-600 dark:text-text-400">{i + 1}.</span>
                        <span class="font-semibold">{entry.name}</span>
                        {#if entry.rank}
                          <span
                            class="text-xs font-semibold text-orange-800 contrast-more:text-orange-900 dark:text-orange-400 dark:contrast-more:text-orange-300"
                          >
                            [{entry.rank}]
                          </span>
                        {/if}
                      </span>
                      <span class="text-text-600 tabular-nums dark:text-text-400">
                        {m['leaderboard.fires']({ count: entry.responses })} ·
                        {m['map.fire_cells']({ cells: entry.cells })}
                      </span>
                    </li>
                  {/each}
                </ol>
              {:else}
                <div class="text-sm text-text-600 dark:text-text-400">
                  {m['leaderboard.no_fire_responses_week']()}
                </div>
              {/if}
            </div>
            <div>
              <h3
                class="mb-2 text-xs font-bold tracking-wide text-text-600 uppercase dark:text-text-400"
              >
                {m['leaderboard.all_time']()}
              </h3>
              {#if fireLeaderboard && fireLeaderboard.all_time.length > 0}
                <ol class="flex flex-col gap-1">
                  {#each fireLeaderboard.all_time as entry, i (entry.name)}
                    <li class="flex justify-between gap-2 text-sm">
                      <span>
                        <span class="text-text-600 dark:text-text-400">{i + 1}.</span>
                        <span class="font-semibold">{entry.name}</span>
                        {#if entry.rank}
                          <span
                            class="text-xs font-semibold text-orange-800 contrast-more:text-orange-900 dark:text-orange-400 dark:contrast-more:text-orange-300"
                          >
                            [{entry.rank}]
                          </span>
                        {/if}
                      </span>
                      <span class="text-text-600 tabular-nums dark:text-text-400">
                        {m['leaderboard.fires']({ count: entry.responses })} ·
                        {m['map.fire_cells']({ cells: entry.cells })}
                      </span>
                    </li>
                  {/each}
                </ol>
              {:else}
                <div class="text-sm text-text-600 dark:text-text-400">
                  {m['leaderboard.no_fire_responses']()}
                </div>
              {/if}
            </div>
            {#if fireLeaderboard}
              <div>
                <h3
                  class="mb-2 text-xs font-bold tracking-wide text-text-600 uppercase dark:text-text-400"
                >
                  {m['leaderboard.ladder']()}
                </h3>
                <ul class="flex flex-col gap-1 text-sm">
                  {#each fireLeaderboard.ladder as rung (rung.rank)}
                    <li class="flex flex-wrap gap-x-2">
                      <span class="font-semibold">{rung.rank}</span>
                      <span class="text-text-600 tabular-nums dark:text-text-400">
                        {rung.threshold.toLocaleString()} cells
                      </span>
                      <span>
                        {#if rung.holders.length > 0}
                          {rung.holders.slice(0, 5).join(', ')}
                          {#if rung.holders.length > 5}
                            {m['leaderboard.more']({ count: rung.holders.length - 5 })}
                          {/if}
                        {:else}
                          {m['leaderboard.nobody_yet']()}
                        {/if}
                      </span>
                    </li>
                  {/each}
                </ul>
                {#if fireLeaderboard.next_promotion}
                  <div class="mt-2 text-xs text-text-600 dark:text-text-400">
                    {m['leaderboard.next_promotion']({
                      name: fireLeaderboard.next_promotion.name,
                      cells: fireLeaderboard.next_promotion.cells.toLocaleString(),
                      threshold: fireLeaderboard.next_promotion.threshold.toLocaleString(),
                      rank: fireLeaderboard.next_promotion.rank,
                    })}
                  </div>
                {/if}
              </div>
            {/if}
          </Card>
        {/if}
      </section>
    </div>
  </div>
</div>
