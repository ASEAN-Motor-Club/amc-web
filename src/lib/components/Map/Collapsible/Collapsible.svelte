<script lang="ts">
  import { page } from '$app/state';
  import Housing from '../Housing/Housing.svelte';
  import { slide } from 'svelte/transition';
  import { type SvelteMap, SvelteURLSearchParams } from 'svelte/reactivity';
  import { prefersReducedMotion } from 'svelte/motion';
  import { isSm } from '#lib/utils/media.svelte.ts';
  import { m } from '#messages';
  import { clientSearchParams, clientSearchParamsGet } from '#lib/utils/clientSearchParamsGet.ts';
  import DeliveryDetails from '../Delivery/DeliveryDetails.svelte';
  import type { PlayerData } from '../Map/types.ts';
  import Players from '../Players/Players.svelte';
  import Jobs from '../Jobs/Jobs.svelte';
  import Rescue from '../Rescue/Rescue.svelte';
  import type { DeliveryJob, DepotData, HouseData } from '#lib/api/types.ts';
  import JobDetails from '../Jobs/JobDetails.svelte';

  import CollapsibleContentWrapper from './CollapsibleContentWrapper.svelte';
  import CollapsibleButton from './CollapsibleButton.svelte';
  import CollapsibleActionButton from './CollapsibleActionButton.svelte';
  import type { CollapsibleType, CollapsibleTypeWithId } from '../types.ts';
  import { untrack } from 'svelte';

  interface Props {
    showFull: boolean;
    validOpenCollapsible: boolean;
    openCollapsible: CollapsibleType;
    openCollapsibleId: string;
    playerData: PlayerData[];
    playerDataLoading: boolean;
    houseData: HouseData | undefined;
    houseDataLoading: boolean;
    depotData: DepotData | undefined;
    jobsData: DeliveryJob[];
    jobsDataLoading: boolean;
    jobsCache: SvelteMap<number, DeliveryJob>;
  }

  const {
    showFull,
    validOpenCollapsible,
    openCollapsible,
    openCollapsibleId,
    playerData,
    playerDataLoading,
    houseData,
    houseDataLoading,
    depotData,
    jobsData,
    jobsDataLoading,
    jobsCache,
  }: Props = $props();

  const getCollapsibleHref = (collapsible: CollapsibleType | CollapsibleTypeWithId) => {
    const newParams = new SvelteURLSearchParams(clientSearchParams());
    if (showFull || !isSm.current) {
      newParams.delete('menu');
      const str = newParams.toString();
      return `/${collapsible}${str && `?${str}`}`;
    }
    newParams.set('menu', collapsible);
    return `?${newParams.toString()}`;
  };

  const toggleFullHref = $derived.by(() => {
    const newParams = new SvelteURLSearchParams(clientSearchParams());
    if (showFull) {
      newParams.set('menu', page.url.pathname.slice(1));
      return `/map?${newParams.toString()}`;
    }
    newParams.delete('menu');
    const str = newParams.toString();
    return `/${clientSearchParamsGet('menu') ?? 'map'}${str && `?${str}`}`;
  });

  const closeHref = $derived.by(() => {
    const newParams = new SvelteURLSearchParams(clientSearchParams());
    newParams.delete('menu');
    newParams.delete('hf');
    const str = newParams.toString();
    return `/map${str && `?${str}`}`;
  });

  let previousCollapsibleWindow: CollapsibleType[] = $state([]);
  const previousCollapsible: CollapsibleType = $derived(
    previousCollapsibleWindow[previousCollapsibleWindow.length - 2],
  );

  $effect(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    showFull;
    let window = untrack(() => previousCollapsibleWindow);
    if (window.length === 0) {
      previousCollapsibleWindow = [openCollapsible];
      return;
    }

    window = [...window, openCollapsible];
    if (window.length > 2) {
      window.shift();
    }
    previousCollapsibleWindow = window;
  });

  // This need to be like this to capture initially then animate for subsequent state change.
  // svelte-ignore state_referenced_locally
  let showFullAnimate = $state(showFull);
  $effect(() => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    if (showFull) {
      showFullAnimate = true;
    } else {
      if (prefersReducedMotion.current) {
        showFullAnimate = false;
        return;
      }
      timeout = setTimeout(() => {
        showFullAnimate = false;
      }, 1000);
    }

    return () => {
      clearTimeout(timeout);
    };
  });

  const openCollapsibleClass = 'sm:w-100 lg:w-120 xl:w-140';

  const showMapBtn = $derived(validOpenCollapsible && (!isSm.current || showFull));
</script>

{#if isSm.current && showFullAnimate}
  <div
    class={[
      'h-full',
      validOpenCollapsible && previousCollapsible !== '' ? openCollapsibleClass : 'sm:w-11',
    ]}
  ></div>
{/if}
<div
  class={[
    'absolute bottom-0 z-1 flex w-full  flex-col bg-background-100 sm:static sm:w-auto sm:flex-row dark:bg-background-950',
    isSm.current && showFullAnimate && 'top-0 right-0 sm:absolute!',
  ]}
>
  <div class="z-1 flex w-full flex-row sm:h-full sm:w-11 sm:flex-col">
    {#if validOpenCollapsible && isSm.current && !showFull}
      <CollapsibleActionButton
        color="danger"
        icon="icon-[material-symbols--close-rounded]"
        label={m['action.close']()}
        href={closeHref}
      />
    {/if}
    {#if validOpenCollapsible}
      <CollapsibleActionButton
        color="primary"
        class="hidden sm:flex"
        icon={showFull
          ? 'icon-[material-symbols--collapse-content-rounded]'
          : 'icon-[material-symbols--expand-content-rounded]'}
        label={showFull ? m['a11y.collapse']() : m['a11y.expand']()}
        href={toggleFullHref}
      />
    {/if}
    <div class="flex flex-1 flex-row sm:w-11 sm:flex-col">
      <div
        class={[
          'overflow-hidden transition-[width,height] duration-1000',
          showMapBtn ? 'h-12 w-1/4 sm:h-1/4 sm:w-full ' : 'h-full w-0 sm:h-0 sm:w-full',
        ]}
      >
        <CollapsibleButton
          class="h-full min-h-0 w-full min-w-12 hover:bg-green-700/20 hover:text-green-800 active:bg-green-800/20 sm:min-h-11 sm:min-w-0 hover:dark:text-green-500"
          icon="icon-[material-symbols--map-outline-rounded]"
          text={m['map.side_menu.map']()}
          href={closeHref}
        />
      </div>
      <CollapsibleButton
        class={[
          'h-12 flex-1 hover:bg-emerald-700/20 hover:text-emerald-800 active:bg-emerald-800/20 sm:w-full hover:dark:text-emerald-500',
          openCollapsible === 'players' &&
            'bg-emerald-800/20 text-emerald-800 contrast-more:text-emerald-950 dark:text-emerald-500 dark:contrast-more:text-emerald-300',
        ]}
        icon="icon-[material-symbols--person-outline-rounded]"
        text={m['map.side_menu.players']()}
        href={getCollapsibleHref('players')}
        current={openCollapsible === 'players'}
      />
      <CollapsibleButton
        class={[
          'h-12 flex-1 hover:bg-blue-700/20 hover:text-blue-800 active:bg-blue-800/20 sm:w-full hover:dark:text-blue-500',
          openCollapsible === 'housing' &&
            'bg-blue-800/20 text-blue-800 contrast-more:text-blue-950 dark:text-blue-500 dark:contrast-more:text-blue-300',
        ]}
        icon="icon-[material-symbols--home-outline-rounded]"
        text={m['map.side_menu.housing']()}
        href={getCollapsibleHref('housing')}
        current={openCollapsible === 'housing'}
      />
      <CollapsibleButton
        class={[
          'h-12 flex-1 hover:bg-orange-700/20 hover:text-orange-800 active:bg-orange-800/20 sm:w-full hover:dark:text-orange-500',
          openCollapsible === 'jobs' &&
            'bg-orange-800/20 text-orange-800 contrast-more:text-orange-950 dark:text-orange-500 dark:contrast-more:text-orange-300',
        ]}
        icon="icon-[material-symbols--delivery-truck-speed-outline-rounded]"
        text={m['map.side_menu.jobs']()}
        href={getCollapsibleHref('jobs')}
        current={openCollapsible === 'jobs'}
      />
      <CollapsibleButton
        class={[
          'h-12 flex-1 hover:bg-red-700/20 hover:text-red-800 active:bg-red-800/20 sm:w-full hover:dark:text-red-500',
          openCollapsible === 'rescue' &&
            'bg-red-800/20 text-red-800 contrast-more:text-red-950 dark:text-red-500 dark:contrast-more:text-red-300',
        ]}
        icon="icon-[material-symbols--local-fire-department-rounded]"
        text={m['map.side_menu.rescue']()}
        href={getCollapsibleHref('rescue')}
        current={openCollapsible === 'rescue'}
      />
    </div>
    {#if openCollapsible === 'deliveries' && openCollapsibleId}
      <div
        transition:slide={{
          duration: prefersReducedMotion.current ? 0 : 600,
          axis: isSm.current ? 'y' : 'x',
        }}
      >
        <CollapsibleButton
          class="h-12 w-12 bg-yellow-800/20 text-yellow-800 hover:bg-yellow-700/20 hover:text-yellow-800 active:bg-yellow-800/20 contrast-more:text-yellow-950 sm:h-13 sm:w-11 dark:text-yellow-500 hover:dark:text-yellow-500 dark:contrast-more:text-yellow-300"
          icon="icon-[material-symbols--box-outline-rounded]"
          text={m['map.side_menu.delivery']()}
          href={getCollapsibleHref(`deliveries/${openCollapsibleId}`)}
        />
      </div>
    {/if}
  </div>
  <div
    class={[
      'overflow-hidden duration-1000 motion-safe:transition-[width,height] sm:-ml-11 sm:h-full sm:pl-11',
      validOpenCollapsible
        ? ['h-[calc(100dvh-7rem)] w-screen', !showFull && openCollapsibleClass]
        : 'h-0 sm:w-11',
    ]}
  >
    {#if openCollapsible === 'housing'}
      <CollapsibleContentWrapper>
        <Housing {houseData} {depotData} loading={houseDataLoading} fullScreen={showFull} />
      </CollapsibleContentWrapper>
    {:else if openCollapsible === 'players'}
      <CollapsibleContentWrapper>
        <Players {playerData} {playerDataLoading} fullScreen={showFull} />
      </CollapsibleContentWrapper>
    {:else if openCollapsible === 'jobs'}
      {#if openCollapsibleId}
        {#key openCollapsibleId}
          <CollapsibleContentWrapper>
            <JobDetails
              id={openCollapsibleId}
              {jobsCache}
              loading={jobsDataLoading}
              fullScreen={showFull}
            />
          </CollapsibleContentWrapper>
        {/key}
      {:else}
        <CollapsibleContentWrapper>
          <Jobs {jobsData} loading={jobsDataLoading} fullScreen={showFull} />
        </CollapsibleContentWrapper>
      {/if}
    {:else if openCollapsible === 'rescue'}
      <CollapsibleContentWrapper>
        <Rescue fullScreen={showFull} />
      </CollapsibleContentWrapper>
    {:else if openCollapsible === 'deliveries'}
      {#if openCollapsibleId}
        {#key openCollapsibleId}
          <CollapsibleContentWrapper>
            <DeliveryDetails id={openCollapsibleId} fullScreen={showFull} {jobsData} />
          </CollapsibleContentWrapper>
        {/key}
      {/if}
    {/if}
  </div>
</div>
