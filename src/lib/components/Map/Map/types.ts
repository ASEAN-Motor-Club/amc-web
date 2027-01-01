import type { DeliveryPoint } from '#lib/data/deliveryPoint.ts';
import type { House } from '#lib/data/house.ts';
import type { Vector2, Vector3 } from '#lib/types/index.ts';

export const enum PointType {
  Delivery,
  House,
  Player,
  Pin,
  Teleport,
  ShortcutZone,
  Fire,
  Rescue,
}

/** A burning fire on the live fire layer: where it is, how big, and what it is called. */
export interface FireData {
  id: number;
  coord: Vector3;
  /** Announced place name, or '' when the game has not named one near it. */
  place: string;
  /** Peak cells the fire has grown to. */
  cells: number;
}

/** A live rescue request marker: where help was asked for and when it drops off. */
export interface RescueData {
  id: number;
  coord: Vector3;
  message: string;
  /** Epoch ms the marker leaves the map at (request time + the TTL). */
  expiresAt: number;
  responderCount: number;
}

export interface TeleportPoint {
  name: string;
  /** Names of other teleport points sharing the exact same coordinate */
  aliases?: string[];
  coord: Vector3;
}

/** What the map reports for the dot under the pointer: its kind and the data behind it. Only
 * these four kinds are hoverable/clickable - pins, zones, lines and bounds are never hit-tested. */
export type MapFeature =
  | { pointType: PointType.Delivery; info: DeliveryPoint }
  | { pointType: PointType.House; info: House }
  | { pointType: PointType.Player; info: PlayerData }
  | { pointType: PointType.Teleport; info: TeleportPoint }
  | { pointType: PointType.Fire; info: FireData }
  | { pointType: PointType.Rescue; info: RescueData };

/** Point the map locks onto, driven by the URL: "view on map", search, or a map click */
export interface MapSelection {
  pointType: PointType.House | PointType.Delivery | PointType.Player | PointType.Pin;
  /** House name, delivery point guid, player guid, or pin index */
  id: string;
}

export interface PlayerData {
  geometry: [x: number, y: number];
  name: string;
  pointType: PointType.Player;
  /** Game UE coords. z is the altitude (the 3D map floats players at it). */
  coord: Vector2 & { z?: number };
  vehicleKey: string | 'None';
  guid: string;
  /**
   * Backend withheld this player's location/vehicle (wanted or costume
   * criminal; police while someone is wanted). Hidden players carry 0,0
   * coords and must not be rendered on the map.
   */
  hidden: boolean;
}

export const enum PlayerRoles {
  Police,
  Criminal,
}

export interface MapState {
  delivery: boolean;
  house: boolean;
  player: boolean;
  playerName: boolean;
  pins: boolean;
  pinLabels: boolean;
  teleport: boolean;
  teleportLabels: boolean;
  shortcutZone: boolean;
  shortcutZoneLabels: boolean;
  /** The game's road network drawn over the map */
  road: boolean;
  areaName: boolean;
  /** Debug-only: draw area boundary outlines, only toggleable in dev builds */
  areaBound: boolean;
  /** Debug-only (3D, dev builds): draw terrain patches as wireframe */
  debugWireframe: boolean;
  /** Debug-only (3D, dev builds): tint terrain patches by the zoom of the data they draw */
  debugTileLevel: boolean;
  /** Debug-only (dev builds): camera pose and triangle counts overlay */
  debugStats: boolean;
  /** Debug-only (dev builds): draw roads with the SDF pass, else the mesh. Defaults to
   * `roadRenderer()` - the mesh on phones and tablets. */
  debugSdfRoads: boolean;
  /** Live: fires currently burning */
  fire: boolean;
  /** Live: recent rescue requests, dropped 10 minutes after the request */
  rescue: boolean;
  jobOnly: boolean;
  houseVacantOnly: boolean;
  /** Houses whose depot is nearly out of stock - mutually exclusive with vacantOnly. */
  houseSevereOnly: boolean;
  houseLabels: boolean;
  // playerCopsOnly: boolean;
  // playerCriminalOnly: boolean;
}

export const enum PoiType {
  Delivery,
  JobsOnly,
  House,
  HouseLabels,
  HouseVacantOnly,
  HouseSevereOnly,
  Player,
  PlayerName,
  PlayerCopsOnly,
  PlayerCriminalOnly,
  Pins,
  PinLabels,
  Teleport,
  TeleportLabels,
  ShortcutZone,
  ShortcutZoneLabels,
  Road,
  AreaName,
  AreaBound,
  DebugWireframe,
  DebugTileLevel,
  DebugStats,
  DebugSdfRoads,
  Fire,
  Rescue,
}
