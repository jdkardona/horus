import { provideOsmCustomImagerySpec } from './globeEngine.js';
import { getOsmCustomStyle } from './osmCustomStyle.js';
import { paintOsmCustomTile } from './osmCustomTilePainter.js';
import {
  OSM_CUSTOM_SOURCE_MAXZOOM,
  osmCustomTileSource,
} from '../sources/openFreeMapCustom.js';

/**
 * @module maps/osmCustomGlobeSpec
 * @description Registers the live OpenFreeMap vector-canvas imagery spec for
 * `globeMapEngine.imagery.osmCustom()` so OSM 2 renders through the globe
 * port with the user's selected preset, colors, and detail toggles.
 */

// Logical 256px tiles keep Cesium at full detail LOD (same zoom level as
// standard OSM/OpenAQ), while painting onto a 512px Retina canvas for crispness.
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

export function createOsmCustomGlobeSpec({
  style = getOsmCustomStyle(),
  source = osmCustomTileSource(),
  locale = currentDocumentLocale(),
} = {}) {
  return Object.freeze({
    kind: 'canvas',
    tiling: 'webMercator',
    tileSize: LOGICAL_TILE_SIZE,
    minLevel: 0,
    maxLevel: MAX_LEVEL,
    credit: { text: OSM_CUSTOM_CREDIT },
    drawTile({ x, y, level }, canvas) {
      canvas.width = RENDER_TILE_SIZE;
      canvas.height = RENDER_TILE_SIZE;
      const srcZ = Math.min(level, OSM_CUSTOM_SOURCE_MAXZOOM);
      const shift = Math.max(0, level - srcZ);
      const srcX = x >> shift;
      const srcY = y >> shift;
      return source
        .fetchBounds(DUMMY_BOUNDS, {
          zoom: srcZ,
          tiles: [{ z: srcZ, x: srcX, y: srcY }],
        })
        .then(({ tiles }) =>
          paintOsmCustomTile(
            canvas,
            tiles?.[0] ?? null,
            { x, y, level, sourceZoom: srcZ },
            style,
            locale,
          ),
        );
    },
  });
}

provideOsmCustomImagerySpec(createOsmCustomGlobeSpec);
