import { render } from 'vitest-browser-svelte';
import { describe, expect, it } from 'vitest';
import { m } from '#messages';
import PlayerCard from './PlayerCard.svelte';
import PlayerVehicleInfo from '../Map/PlayerVehicleInfo.svelte';
import { PointType, type PlayerData } from '../Map/types.ts';

const makePlayer = (vehicleKey: string): PlayerData => ({
  geometry: [0, 0],
  name: 'Tester',
  pointType: PointType.Player,
  coord: { x: 0, y: 0, z: 0 },
  vehicleKey,
  guid: 'guid-1',
  hidden: false,
});

const ON_FOOT = () => m['map.player_info.on_foot']();
const UNKNOWN = () => m['map.player_info.unknown_vehicle']();

describe('PlayerCard vehicle label', () => {
  it('labels the None sentinel as on foot', async () => {
    const output = await render(PlayerCard, { player: makePlayer('None'), highlight: '' });

    expect(output.baseElement.textContent).toContain(ON_FOOT());
    expect(output.baseElement.textContent).not.toContain(UNKNOWN());
  });

  it('labels a blank key as on foot, not as an unknown vehicle', async () => {
    // The C++ telemetry feed marks a player with no vehicle with "".
    const output = await render(PlayerCard, { player: makePlayer(''), highlight: '' });

    expect(output.baseElement.textContent).toContain(ON_FOOT());
    expect(output.baseElement.textContent).not.toContain(UNKNOWN());
  });

  it('still reports a key it cannot resolve as an unknown vehicle', async () => {
    const output = await render(PlayerCard, {
      player: makePlayer('NOT_A_VANILLA_KEY'),
      highlight: '',
    });

    expect(output.baseElement.textContent).toContain(UNKNOWN());
  });

  it('keeps hiding vehicle and location for a hidden player', async () => {
    const output = await render(PlayerCard, {
      player: { ...makePlayer(''), hidden: true },
      highlight: '',
    });

    expect(output.baseElement.textContent).toContain(m['map.player_info.hidden']());
    expect(output.baseElement.textContent).not.toContain(ON_FOOT());
  });
});

describe('PlayerVehicleInfo', () => {
  it('reports on foot for a blank key', async () => {
    const output = await render(PlayerVehicleInfo, { vehicleKey: '' });

    expect(output.baseElement.textContent).toContain(ON_FOOT());
    expect(output.baseElement.textContent).not.toContain(UNKNOWN());
  });
});
