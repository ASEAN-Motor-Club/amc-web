<script lang="ts">
  import Card from '#lib/ui/Card/Card.svelte';
  import CommonHead from '#lib/components/CommonHead/CommonHead.svelte';
  import { createActiveFiresQuery } from '#lib/api/fire.ts';
  import {
    activeRescueRequests,
    createActiveRescuesQuery,
    RESCUE_MARKER_TTL_MS,
  } from '#lib/api/rescue.ts';
  import { formatDistanceStrict } from '#lib/date.ts';
  import { rtDate } from '#lib/realtimeDate.svelte.ts';
  import { m } from '#messages';

  interface Props {
    fullScreen: boolean;
  }

  const { fullScreen }: Props = $props();

  const activeFiresQuery = createActiveFiresQuery();
  const activeRescuesQuery = createActiveRescuesQuery();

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
  <div class="overflow-y-auto p-8">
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
  </div>
</div>
