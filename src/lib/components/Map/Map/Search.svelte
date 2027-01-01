<script lang="ts">
  import Card from '#lib/ui/Card/Card.svelte';
  import TextInput from '#lib/ui/TextInput/TextInput.svelte';
  import type { FormEventHandler } from 'svelte/elements';
  import { deliveryPoints as unmappedDeliveryPoints } from '#lib/data/deliveryPoint.ts';
  import { houses as unmappedHouse } from '#lib/data/house.ts';
  import { PointType, type PlayerData } from './types.ts';
  import { cargoName } from '#lib/data/cargo.ts';
  import HighlightText from '#lib/ui/HighlightText/HighlightText.svelte';
  import { goto } from '$app/navigation';
  import type { Vector2 } from '#lib/types/index.ts';
  import { defaultTransitionDurationMs } from '#lib/tw-var.ts';
  import { fade } from 'svelte/transition';
  import type { HouseData } from '#lib/api/types.ts';
  import { m } from '#messages';
  import ClickAwayBlock from '#lib/ui/ClickAwayBlock/ClickAwayBlock.svelte';
  import PlayerVehicleInfo from './PlayerVehicleInfo.svelte';
  import type { Pins } from '#lib/schema/pin.ts';
  import { getMtLocale } from '#lib/utils/getMtLocale.ts';
  import { formatLocationAtPoint, getSelectionClearedParams } from '../utils.ts';

  export type SearchPoint = {
    guid?: string;
    name: string;
    coord: Vector2;
  } & (
    | {
        pointType: PointType.Delivery;
        supplyText?: string;
        demandText?: string;
      }
    | {
        pointType:
          | PointType.House
          | PointType.Player
          | PointType.Pin
          | PointType.Teleport
          | PointType.ShortcutZone;
      }
  );

  export interface SearchProps {
    playerData: PlayerData[];
    houseData: HouseData | undefined;
    pinsData: Pins;
  }

  const { playerData, houseData, pinsData: pinsDataProps }: SearchProps = $props();

  const deliveryPoints = $derived(
    unmappedDeliveryPoints
      .filter((point) => point.type !== 'Resident_C')
      .map((point) => ({
        ...point,
        pointType: PointType.Delivery as const,
        supplyText: point.allSupply.map((i) => getMtLocale(cargoName[i])).join(', '),
        demandText: point.allDemand.map((i) => getMtLocale(cargoName[i])).join(', '),
      })),
  );

  const house = $derived(
    unmappedHouse.map((point) => ({
      ...point,
      name: houseData?.[point.name]?.ownerName ?? '',
      guid: point.name,
      pointType: PointType.House as const,
    })),
  );

  const pinsData = $derived.by(() => {
    return pinsDataProps.map((pin, i) => ({
      ...pin,
      pointType: PointType.Pin as const,
      name: pin.label,
      guid: i.toString(),
      coord: {
        x: pin.x,
        y: pin.y,
      },
    }));
  });

  let searchValue = $state('');
  let focus = $state(false);

  const handleInput: FormEventHandler<HTMLInputElement> = (event) => {
    searchValue = event.currentTarget.value;
  };

  const playerVehicleMap = $derived.by(() => {
    return new Map(playerData.map((player) => [player.guid, player.vehicleKey]));
  });

  const foundValues: SearchPoint[] = $derived.by(() => {
    if (!focus) return [];
    if (!searchValue) return [...pinsData];
    const search = searchValue.trim().toLowerCase();

    const pins = pinsData.filter((pin) => pin.label.toLowerCase().includes(search));

    const player = playerData.filter((player) => player.name.toLowerCase().includes(search));

    const delivery = deliveryPoints
      .filter(
        (point) =>
          getMtLocale(point.name).toLowerCase().includes(search) ||
          point.supplyText.toLowerCase().includes(search) ||
          point.demandText.toLowerCase().includes(search),
      )
      .map((point) => ({
        ...point,
        name: getMtLocale(point.name),
      }));

    const housePoints = house.filter(
      (point) =>
        (point.name || m['housing.vacant']()).toLowerCase().includes(search) ||
        point.guid.toLowerCase().includes(search),
    );

    return [...pins, ...player, ...housePoints, ...delivery];
  });

  const getHref = (point: SearchPoint) => {
    const newParams = getSelectionClearedParams();
    switch (point.pointType) {
      case PointType.Delivery:
        newParams.set('delivery', point.guid ?? '');
        break;
      case PointType.House:
        newParams.set('house', point.guid ?? '');
        break;
      case PointType.Player:
        newParams.set('player', point.guid ?? '');
        break;
      case PointType.Pin:
        newParams.set('focus_index', point.guid ?? '');
        break;
    }
    return `/map?${newParams.toString()}`;
  };

  const handleLinkClick = (event: Event, point: SearchPoint) => {
    focus = false;
    event.preventDefault();
    goto(getHref(point), { reset: false });
  };

  const maxShow = 50;

  const foundValuesSliced = $derived(searchValue ? foundValues.slice(0, maxShow) : foundValues);

  let inputElement: HTMLDivElement | undefined = $state();
</script>

<div class="flex min-h-0 w-full max-w-sm flex-col gap-2">
  <div class="contents" bind:this={inputElement}>
    <TextInput
      value={searchValue}
      name="search"
      type="search"
      placeholder={m['map.search_placeholder']()}
      class="pointer-events-auto w-full !border-none !bg-gray-900/50 text-text-dark shadow ring !shadow-white/3 !ring-white/5 backdrop-blur-sm hover:!bg-gray-900/40 focus:!bg-gray-900/60 contrast-more:bg-gray-950! contrast-more:ring-white/60! contrast-more:hover:bg-gray-800! contrast-more:focus:bg-gray-800!"
      onInput={handleInput}
      additionalAttributes={{
        onclick: () => (focus = true),
      }}
      onClear={() => (searchValue = '')}
      clearBtnClass="pointer-events-auto"
    />
  </div>

  {#if foundValues.length}
    <ClickAwayBlock
      onClickAway={() => (focus = false)}
      active={focus}
      additionalElements={[inputElement]}
    >
      <div
        class="flex min-h-0 w-full shrink"
        transition:fade={{
          duration: defaultTransitionDurationMs,
        }}
      >
        <Card
          class="pointer-events-auto min-h-0 min-w-full flex-1 overflow-y-auto !bg-gray-900/50 p-0 !shadow-white/3 !ring-white/5 backdrop-blur-sm not-pointer-fine:mr-17 contrast-more:bg-gray-950! contrast-more:ring-white/60!"
        >
          {#each foundValuesSliced as point, i (`${point.name}${point.guid}`)}
            {#if i > 0}
              <div class="w-full border-t border-gray-100/20"></div>
            {/if}
            <a
              class="flex p-2 pl-0 hover:bg-gray-100/5"
              href={getHref(point)}
              onclick={(e) => handleLinkClick(e, point)}
            >
              <div
                class={[
                  'mx-3 my-1.5 size-3 shrink-0 rounded-full border-1',
                  {
                    'border-yellow-950 bg-yellow-500': point.pointType === PointType.Delivery,
                    'border-cyan-950 bg-cyan-500': point.pointType === PointType.House,
                    'border-emerald-950 bg-emerald-400': point.pointType === PointType.Player,
                    'border-red-950 bg-red-400': point.pointType === PointType.Pin,
                  },
                ]}
              ></div>
              <div class="flex flex-col gap-0.5">
                <div class="font-semibold text-text-dark">
                  <HighlightText
                    text={point.pointType === PointType.House
                      ? point.name
                        ? m['housing.owned_house']({
                            owner: point.name,
                          })
                        : m['housing.vacant_house']()
                      : point.name}
                    highlight={searchValue}
                    caseInSensitive
                    tag="span"
                    highlightClass="inline-block bg-white/20"
                  />
                </div>
                {#if point.pointType === PointType.Delivery}
                  <div class="flex flex-col text-text-300">
                    {#if point.supplyText}
                      <div class="text-xs">
                        {m['delivery.supply']()}: <HighlightText
                          text={point.supplyText}
                          highlight={searchValue}
                          caseInSensitive
                          tag="span"
                          highlightClass="inline-block bg-white/20"
                        />
                      </div>
                    {/if}
                    {#if point.demandText}
                      <div class="text-xs">
                        {m['delivery.demand']()}: <HighlightText
                          text={point.demandText}
                          highlight={searchValue}
                          caseInSensitive
                          tag="span"
                          highlightClass="inline-block bg-white/20"
                        />
                      </div>
                    {/if}
                  </div>
                {:else if point.pointType === PointType.House}
                  <div class="text-xs text-text-300">
                    {m['housing.id']()}: <HighlightText
                      text={point.guid || m.unknown()}
                      highlight={searchValue}
                      caseInSensitive
                      tag="span"
                      highlightClass="inline-block bg-white/20"
                    />
                  </div>
                {:else if point.pointType === PointType.Player}
                  <div class="text-xs text-text-300">
                    <PlayerVehicleInfo vehicleKey={playerVehicleMap.get(point.guid ?? '') ?? ''} />
                  </div>
                {/if}
                <div class="text-xs font-semibold text-text-400">
                  {formatLocationAtPoint(point.coord)}
                </div>
              </div>
            </a>
          {/each}
          {#if searchValue && foundValues.length > maxShow}
            <div class="px-3 py-2 text-text-300 italic">
              {m['map.more_results']({
                count: foundValues.length - maxShow,
              })}
            </div>
          {/if}
        </Card>
      </div>
    </ClickAwayBlock>
  {:else if focus}
    <ClickAwayBlock
      onClickAway={() => (focus = false)}
      active={focus}
      additionalElements={[inputElement]}
    >
      <div
        class="flex min-h-0 w-full shrink"
        transition:fade={{
          duration: defaultTransitionDurationMs,
        }}
      >
        <Card
          class="pointer-events-auto min-h-0 min-w-full flex-1 overflow-y-auto !bg-gray-900/50 p-0 !shadow-white/3 !ring-white/5 backdrop-blur-sm not-pointer-fine:mr-17 contrast-more:bg-gray-950! contrast-more:ring-white/60!"
        >
          <div class="px-3 py-2 text-text-300 italic">
            {searchValue ? m['map.no_results']() : m['map.start_search']()}
          </div>
        </Card>
      </div>
    </ClickAwayBlock>
  {/if}
</div>
