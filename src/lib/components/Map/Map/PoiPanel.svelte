<script lang="ts">
  import { fade } from 'svelte/transition';
  import Icon from '#lib/ui/Icon/Icon.svelte';
  import Card from '#lib/ui/Card/Card.svelte';
  import ClickAwayBlock from '#lib/ui/ClickAwayBlock/ClickAwayBlock.svelte';
  import Button from '#lib/ui/Button/Button.svelte';
  import { defaultTransitionDurationMs } from '#lib/tw-var.ts';
  import { DEPOT_SEVERE_STORAGE } from '#lib/api/depot.ts';
  import { dev } from '$app/env';
  import { m } from '#messages';
  import PoiItem from './PoiItem.svelte';
  import { PoiType, type MapState } from './types.ts';
  import type { Snippet } from 'svelte';

  interface Props {
    mapState: MapState;
    havePins: boolean;
    haveTeleports: boolean;
    haveShortcutZones: boolean;
    /** The 3D view is active: the debug terrain toggles only exist there. */
    threeDMode?: boolean;
    onToggle: (poi: PoiType) => void;
    /** Controls stacked under the trigger button, e.g. the coordinate picker readout */
    footer?: Snippet;
  }

  const {
    mapState,
    havePins,
    haveTeleports,
    haveShortcutZones,
    threeDMode = false,
    onToggle,
    footer,
  }: Props = $props();

  let poiOpen = $state(false);
</script>

<!-- POI trigger + floating card (bottom-left) -->
<div class="pointer-events-none absolute bottom-0 left-0 h-full w-full p-4 pt-18">
  <ClickAwayBlock active={poiOpen} onClickAway={() => (poiOpen = false)}>
    <div class="flex h-full w-full flex-col items-start justify-end gap-2">
      {#if poiOpen}
        <div
          class="flex min-h-0 shrink"
          transition:fade={{ duration: defaultTransitionDurationMs }}
        >
          <Card
            class="pointer-events-auto min-h-0 flex-1 overflow-y-auto !bg-gray-900/50 !p-0 !shadow-white/3 !ring-white/5 backdrop-blur-sm contrast-more:bg-gray-950! contrast-more:ring-white/60!"
          >
            <div class="flex flex-col">
              <!-- Delivery -->
              <PoiItem
                dotClass="border-yellow-950 bg-yellow-500"
                label={m['map.poi.delivery']()}
                desc={m['map.poi.delivery_desc']()}
                enabled={mapState.delivery}
                onclick={() => onToggle(PoiType.Delivery)}
              />
              <PoiItem
                dotClass="border-orange-950 bg-orange-400"
                label={m['map.poi.jobs_only']()}
                desc={m['map.poi.jobs_only_desc']()}
                enabled={mapState.jobOnly}
                onclick={() => onToggle(PoiType.JobsOnly)}
                parentEnabled={mapState.delivery}
                filter
                sub
              />

              <div class="border-t border-gray-100/10"></div>

              <!-- House -->
              <PoiItem
                dotClass="border-cyan-950 bg-cyan-500"
                label={m['map.poi.house']()}
                desc={m['map.poi.house_desc']()}
                enabled={mapState.house}
                onclick={() => onToggle(PoiType.House)}
              />
              <PoiItem
                dotClass="border-gray-950 bg-white"
                label={m['map.poi.house_labels']()}
                desc={m['map.poi.house_labels_desc']()}
                enabled={mapState.houseLabels}
                onclick={() => onToggle(PoiType.HouseLabels)}
                parentEnabled={mapState.house}
                sub
              />
              <PoiItem
                dotClass="border-cyan-950 bg-cyan-300"
                label={m['map.poi.house_vacant_only']()}
                desc={m['map.poi.house_vacant_only_desc']()}
                enabled={mapState.houseVacantOnly}
                onclick={() => onToggle(PoiType.HouseVacantOnly)}
                parentEnabled={mapState.house}
                filter
                sub
              />
              <PoiItem
                dotClass="border-red-500 bg-cyan-500"
                label={m['map.poi.house_severe_only']()}
                desc={m['map.poi.house_severe_only_desc']({ percent: DEPOT_SEVERE_STORAGE * 100 })}
                enabled={mapState.houseSevereOnly}
                onclick={() => onToggle(PoiType.HouseSevereOnly)}
                parentEnabled={mapState.house}
                filter
                sub
              />

              <div class="border-t border-gray-100/10"></div>

              <!-- Player -->
              <PoiItem
                dotClass="border-emerald-950 bg-emerald-400"
                label={m['map.poi.player']()}
                desc={m['map.poi.player_desc']()}
                enabled={mapState.player}
                onclick={() => onToggle(PoiType.Player)}
              />
              <PoiItem
                dotClass="border-gray-950 bg-white"
                label={m['map.poi.player_names']()}
                desc={m['map.poi.player_names_desc']()}
                enabled={mapState.playerName}
                onclick={() => onToggle(PoiType.PlayerName)}
                parentEnabled={mapState.player}
                sub
              />
              <!-- <PoiItem
                dotClass="border-blue-950 bg-blue-500"
                label={m['map.poi.player_police']()}
                desc={m['map.poi.player_police_desc']()}
                enabled={mapState.playerCopsOnly}
                onclick={() => onToggle(PoiType.PlayerCopsOnly)}
                parentEnabled={mapState.player}
                sub
              />
              <PoiItem
                dotClass="border-red-950 bg-red-500"
                label={m['map.poi.player_criminal']()}
                desc={m['map.poi.player_criminal_desc']()}
                enabled={mapState.playerCriminalOnly}
                onclick={() => onToggle(PoiType.PlayerCriminalOnly)}
                parentEnabled={mapState.player}
                sub
              /> -->

              <!-- Live: burning fires and recent rescue requests -->
              <div class="border-t border-gray-100/10"></div>

              <PoiItem
                dotClass="border-red-950 bg-orange-500"
                label={m['map.poi.fire']()}
                desc={m['map.poi.fire_desc']()}
                enabled={mapState.fire}
                onclick={() => onToggle(PoiType.Fire)}
              />
              <PoiItem
                dotClass="border-blue-950 bg-blue-500"
                label={m['map.poi.rescue']()}
                desc={m['map.poi.rescue_desc']()}
                enabled={mapState.rescue}
                onclick={() => onToggle(PoiType.Rescue)}
              />

              {#if havePins}
                <div class="border-t border-gray-100/10"></div>

                <!-- Pin -->
                <PoiItem
                  dotClass="border-red-950 bg-red-400"
                  label={m['map.poi.pins']()}
                  desc={m['map.poi.pin_desc']()}
                  enabled={mapState.pins}
                  onclick={() => onToggle(PoiType.Pins)}
                />
                <PoiItem
                  dotClass="border-red-950 bg-red-200"
                  label={m['map.poi.pin_labels']()}
                  desc={m['map.poi.pin_labels_desc']()}
                  enabled={mapState.pinLabels}
                  onclick={() => onToggle(PoiType.PinLabels)}
                  parentEnabled={mapState.pins}
                  sub
                />
              {/if}

              {#if haveTeleports}
                <div class="border-t border-gray-100/10"></div>

                <!-- Teleport -->
                <PoiItem
                  dotClass="border-violet-950 bg-violet-400"
                  label={m['map.poi.teleport']()}
                  desc={m['map.poi.teleport_desc']()}
                  enabled={mapState.teleport}
                  onclick={() => onToggle(PoiType.Teleport)}
                />
                <PoiItem
                  dotClass="border-gray-950 bg-white"
                  label={m['map.poi.teleport_labels']()}
                  desc={m['map.poi.teleport_labels_desc']()}
                  enabled={mapState.teleportLabels}
                  onclick={() => onToggle(PoiType.TeleportLabels)}
                  parentEnabled={mapState.teleport}
                  sub
                />
              {/if}

              {#if haveShortcutZones}
                <div class="border-t border-gray-100/10"></div>

                <!-- Shortcut Zones -->
                <PoiItem
                  dotClass="border-red-500 bg-red-500/12 border-dashed border-2"
                  label={m['map.poi.shortcut_zone']()}
                  desc={m['map.poi.shortcut_zone_desc']()}
                  enabled={mapState.shortcutZone}
                  onclick={() => onToggle(PoiType.ShortcutZone)}
                />
                <PoiItem
                  dotClass="border-gray-950 bg-white"
                  label={m['map.poi.shortcut_zone_labels']()}
                  desc={m['map.poi.shortcut_zone_labels_desc']()}
                  enabled={mapState.shortcutZoneLabels}
                  onclick={() => onToggle(PoiType.ShortcutZoneLabels)}
                  parentEnabled={mapState.shortcutZone}
                  sub
                />
              {/if}

              <div class="border-t border-gray-100/10"></div>

              <!-- Roads -->
              <PoiItem
                dotClass="border-gray-500 bg-gray-300"
                label={m['map.poi.road']()}
                desc={m['map.poi.road_desc']()}
                enabled={mapState.road}
                onclick={() => onToggle(PoiType.Road)}
              />
              {#if dev}
                <PoiItem
                  dotClass="border-fuchsia-500 bg-fuchsia-500"
                  label={m['map.poi.debug_sdf_roads']()}
                  desc={m['map.poi.debug_sdf_roads_desc']()}
                  enabled={mapState.debugSdfRoads}
                  onclick={() => onToggle(PoiType.DebugSdfRoads)}
                  parentEnabled={mapState.road}
                  sub
                />
              {/if}

              <div class="border-t border-gray-100/10"></div>

              <!-- Area names -->
              <PoiItem
                dotClass="border-gray-600 bg-gray-300"
                label={m['map.poi.area']()}
                desc={m['map.poi.area_desc']()}
                enabled={mapState.areaName}
                onclick={() => onToggle(PoiType.AreaName)}
              />
              {#if dev}
                <PoiItem
                  dotClass="border-yellow-500 bg-yellow-500"
                  label={m['map.poi.area_bound']()}
                  desc={m['map.poi.area_bound_desc']()}
                  enabled={mapState.areaBound}
                  onclick={() => onToggle(PoiType.AreaBound)}
                  parentEnabled={mapState.areaName}
                  sub
                />
              {/if}
              {#if dev && threeDMode}
                <div class="border-t border-gray-100/10"></div>
                <PoiItem
                  dotClass="border-fuchsia-500 bg-fuchsia-500"
                  label={m['map.poi.debug_wireframe']()}
                  desc={m['map.poi.debug_wireframe_desc']()}
                  enabled={mapState.debugWireframe}
                  onclick={() => onToggle(PoiType.DebugWireframe)}
                />
                <PoiItem
                  dotClass="border-fuchsia-500 bg-fuchsia-500"
                  label={m['map.poi.debug_tile_level']()}
                  desc={m['map.poi.debug_tile_level_desc']()}
                  enabled={mapState.debugTileLevel}
                  onclick={() => onToggle(PoiType.DebugTileLevel)}
                />
                <PoiItem
                  dotClass="border-fuchsia-500 bg-fuchsia-500"
                  label={m['map.poi.debug_stats']()}
                  desc={m['map.poi.debug_stats_desc']()}
                  enabled={mapState.debugStats}
                  onclick={() => onToggle(PoiType.DebugStats)}
                />
              {/if}
            </div>
          </Card>
        </div>
      {/if}
      {#if footer}
        {@render footer()}
      {/if}
      <Button
        class="pointer-events-auto !bg-gray-900/50 text-text-dark shadow ring !shadow-white/3 !ring-white/5 backdrop-blur-sm hover:!bg-gray-900/40 focus-visible:!bg-gray-900/60 contrast-more:bg-gray-950! contrast-more:ring-white/60! contrast-more:hover:bg-gray-800! contrast-more:focus-visible:bg-gray-800!"
        color="custom"
        onClick={() => (poiOpen = !poiOpen)}
        size="sm"
      >
        {#snippet prependIcon()}
          <Icon class="icon-[material-symbols--location-on-rounded]" />
        {/snippet}
        {m['map.point_of_interests']()}
      </Button>
    </div>
  </ClickAwayBlock>
</div>
