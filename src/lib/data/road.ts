import roadUrl from '#lib/assets/data/out_road.json?url';

/**
 * How the in-game map draws a road, from its `RoadType` and `RoadFlags` (mt-map-extract's
 * `RoadExtractor`): a race track course, the AI racing line, or a road by surface.
 */
export type RoadKind = 'paved' | 'dirt' | 'gravel' | 'mud' | 'offroad' | 'track' | 'raceline';

export interface Road {
  /** Actor label, for debugging only - not localized, never shown. */
  name: string;
  kind: RoadKind;
  /** Raw `EMTRoadFlags` bits. */
  flags: number;
  /** Drawn width, cm. */
  width: number;
  speedLimit?: number;
  /** Race course key for `track` roads. */
  course?: string;
  /** The polyline closes back onto its first point (a circuit). */
  closed?: boolean;
  /** Flat game coordinates, cm: x0, y0, z0, x1, y1, z1, ... */
  points: number[];
}

let roads: Promise<Road[]> | undefined;

/** The road network, fetched once (about 600 kB, so not bundled into the map chunk). */
export function loadRoads(): Promise<Road[]> {
  roads ??= fetch(roadUrl).then((response) => {
    if (!response.ok) throw new Error(`roads: ${response.status}`);
    return response.json() as Promise<Road[]>;
  });
  roads.catch(() => (roads = undefined));
  return roads;
}
