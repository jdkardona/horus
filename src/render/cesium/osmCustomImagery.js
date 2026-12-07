import * as Cesium from 'cesium';
import { getOsmCustomStyle } from '../../maps/osmCustomStyle.js';
import { paintOsmCustomTile } from '../../maps/osmCustomTilePainter.js';
import {
  OSM_CUSTOM_SOURCE_MAXZOOM,
  osmCustomTileSource,
} from '../../sources/openFreeMapCustom.js';

/**
 * @module render/cesium/osmCustomImagery
 * @description Cesium ImageryProvider for OSM 2: fetches OpenFreeMap vector
 * tiles through the shared decoded cache and renders each Web Mercator tile
 * onto a 512×512 canvas using the user's live palette and detail settings.
 */

const LOGICAL_TILE_SIZE = 256;
const RENDER_TILE_SIZE = 512;
const MAX_LEVEL = 19;
const DUMMY_BOUNDS = Object.freeze({
  west: -180,
  south: -85,
  east: 180,
  north: 85,
});

const OSM_CUSTOM_CREDIT =
  '© OpenStreetMap contributors · Vector tiles: OpenFreeMap © OpenMapTiles';

function currentDocumentLocale() {
  return globalThis.document?.documentElement?.lang || 'es';
}

export function createOsmCustomImagery({
  style = getOsmCustomStyle(),
  source = osmCustomTileSource(),
  locale = currentDocumentLocale(),
} = {}) {
  const tilingScheme = new Cesium.WebMercatorTilingScheme();
  const errorEvent = new Cesium.Event();
  const credit = new Cesium.Credit(OSM_CUSTOM_CREDIT, false);
  const frozenStyle = style;
  const activeLocale = locale;
  let destroyed = false;

  return {
    tilingScheme,
    tileWidth: LOGICAL_TILE_SIZE,
    tileHeight: LOGICAL_TILE_SIZE,
    minimumLevel: 0,
    maximumLevel: MAX_LEVEL,
    rectangle: tilingScheme.rectangle,
    credit,
    errorEvent,
    hasAlphaChannel: false,
    tileDiscardPolicy: undefined,
    proxy: undefined,
    getTileCredits: () => undefined,
    pickFeatures: () => undefined,
    isDestroyed: () => destroyed,
    destroy() {
      destroyed = true;
    },
    requestImage(x, y, level) {
      if (destroyed) return undefined;
      const srcZ = Math.min(level, OSM_CUSTOM_SOURCE_MAXZOOM);
      const shift = Math.max(0, level - srcZ);
      const srcX = x >> shift;
      const srcY = y >> shift;

      return source
        .fetchBounds(DUMMY_BOUNDS, {
          zoom: srcZ,
          tiles: [{ z: srcZ, x: srcX, y: srcY }],
        })
        .then(({ tiles }) => {
          const canvas = document.createElement('canvas');
          canvas.width = RENDER_TILE_SIZE;
          canvas.height = RENDER_TILE_SIZE;
          return paintOsmCustomTile(
            canvas,
            tiles?.[0] ?? null,
            { x, y, level, sourceZoom: srcZ },
            frozenStyle,
            activeLocale,
          );
        })
        .catch((error) => {
          errorEvent.raiseEvent(error);
          throw error;
        });
    },
  };
}
