import { ROAD_RENDERER } from './constants.ts';

/** The two road renderers: `sdf` (`sdfRoads.ts`) and `mesh` (`roads.ts` + `worldLines.ts`). */
export type RoadRenderer = 'sdf' | 'mesh';

/**
 * Which renderer draws the roads by default: `?roads=` on the page URL, else `ROAD_RENDERER` -
 * where `auto` is the mesh on phones and tablets (the SDF pass costs them several times the mesh's
 * GPU time) and the SDF elsewhere. Kept apart from `roads.ts` so UI code can ask without loading
 * three.js; `sdf` where there is no browser to ask (prerendering).
 */
export function roadRenderer(): RoadRenderer {
  if (typeof window === 'undefined') return ROAD_RENDERER === 'mesh' ? 'mesh' : 'sdf';
  const override = window.location.search
    ? new URLSearchParams(window.location.search).get('roads')
    : null;
  if (override === 'mesh' || override === 'sdf') return override;
  if (ROAD_RENDERER !== 'auto') return ROAD_RENDERER;
  return isMobileDevice() ? 'mesh' : 'sdf';
}

/**
 * A phone or tablet: the browser says it is mobile, or the main pointer is a finger (Chromium
 * calls tablets not mobile, and other browsers do not say).
 */
function isMobileDevice(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  return nav.userAgentData?.mobile === true || matchMedia('(pointer: coarse)').matches;
}
