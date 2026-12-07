<script lang="ts">
  import vehiclesName from '#lib/assets/data/out_vehicles_name.json';
  import { m } from '#messages';
  import { getMtLocale } from '#lib/utils/getMtLocale.ts';
  import type { MtNameRecord } from '#lib/types/index.ts';

  export interface playerVehicleInfoProps {
    vehicleKey: keyof typeof vehiclesName | 'None' | string;
  }

  const { vehicleKey }: playerVehicleInfoProps = $props();

  const vehicleName = $derived(
    (vehiclesName as Record<string, MtNameRecord | undefined>)[vehicleKey],
  );
</script>

{vehicleKey && vehicleKey !== 'None'
  ? m['map.player_info.driving']({
      vehicle: vehicleName ? getMtLocale(vehicleName) : m['map.player_info.unknown_vehicle'](),
    })
  : m['map.player_info.on_foot']()}
