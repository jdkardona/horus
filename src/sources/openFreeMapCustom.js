import { LOCALES } from '../i18n/shippedLocales.js';
import { nameKeys } from '../maps/labelNames.js';
import {
  createOpenFreeMapSource,
  registerOpenFreeMapProjection,
} from './openFreeMap.js';

/**
 * OpenFreeMap vector tile projection for the customizable OSM 2 basemap.
 * Shares OpenFreeMap's decoded tile cache and TileJSON discovery, adding
 * administrative boundaries alongside landcover, parks, water, waterways,
 * roads, buildings, and localized place/road/water labels.
 */
export const OSM_CUSTOM_EXTENT = 1024;
export const OSM_CUSTOM_SOURCE_MAXZOOM = 14;

const NAME_KEYS = [...new Set(LOCALES.flatMap(nameKeys))];

const OSM_CUSTOM_TILE_LAYERS = Object.freeze({
  water: ['class'],
  landcover: ['class'],
  landuse: ['class'],
  park: ['class'],
  waterway: ['class'],
  boundary: ['admin_level', 'maritime'],
  aeroway: ['class'],
  transportation: ['class', 'brunnel'],
  place: ['class', 'rank', ...NAME_KEYS],
  poi: ['class', 'subclass', 'rank', ...NAME_KEYS],
  transportation_name: ['class', ...NAME_KEYS],
  water_name: ['class', ...NAME_KEYS],
  // Last so dense urban tiles drop building footprints before roads or water.
  building: [],
});

const TILE_VERTEX_LIMIT = 180_000;
const FEATURE_VERTEX_LIMIT = 16_384;
const LAYER_FEATURE_LIMIT = 40_000;
const MAX_NAME_LENGTH = 128;

function fitsGeometryBudget(feature, budget) {
  const reader = feature._pbf;
  if (feature._geometry < 0) return false;
  reader.pos = feature._geometry;
  const end = reader.readVarint() + reader.pos;
  if (end > reader.length) return false;
  let remaining = FEATURE_VERTEX_LIMIT;
  while (reader.pos < end) {
    const command = reader.readVarint();
    const id = command & 7;
    const count = Math.floor(command / 8);
    if (!count || count > remaining || count > budget.remaining) return false;
    remaining -= count;
    budget.remaining -= count;
    if (id === 7 && count === 1) continue;
    if (id !== 1 && id !== 2) return false;
    if (count * 2 > end - reader.pos) return false;
    for (let i = 0; i < count * 2; i++) reader.readVarint();
  }
  return reader.pos === end;
}

export function projectOsmCustomTile(_bytes, _z, _x, _y, tile) {
  const layers = {};
  const budget = { remaining: TILE_VERTEX_LIMIT };
  for (const [name, keys] of Object.entries(OSM_CUSTOM_TILE_LAYERS)) {
    const layer = tile?.layers?.[name];
    if (!layer || layer.length > LAYER_FEATURE_LIMIT) continue;
    const k = OSM_CUSTOM_EXTENT / layer.extent;
    const features = [];
    for (let i = 0; i < layer.length && budget.remaining > 0; i++) {
      const feature = layer.feature(i);
      if (
        feature.type < 1 ||
        feature.type > 3 ||
        !fitsGeometryBudget(feature, budget)
      )
        continue;
      const minimum = feature.type === 3 ? 4 : feature.type === 2 ? 2 : 1;
      const parts = [];
      for (const ring of feature.loadGeometry()) {
        const flat = [];
        let px = NaN;
        let py = NaN;
        for (const point of ring) {
          const x = Math.round(point.x * k);
          const y = Math.round(point.y * k);
          if (x === px && y === py && feature.type !== 1) continue;
          flat.push(x, y);
          px = x;
          py = y;
        }
        if (flat.length / 2 >= minimum) parts.push(flat);
      }
      if (!parts.length) continue;
      const properties = {};
      for (const key of keys) {
        const value = feature.properties[key];
        if (value == null) continue;
        properties[key] =
          key.startsWith('name') &&
          typeof value === 'string' &&
          value.length > MAX_NAME_LENGTH
            ? value.slice(0, MAX_NAME_LENGTH).replace(/[\uD800-\uDBFF]$/, '')
            : value;
      }
      features.push({ type: feature.type, properties, parts });
    }
    if (features.length) layers[name] = features;
  }
  return { extent: OSM_CUSTOM_EXTENT, layers };
}

registerOpenFreeMapProjection('osmCustom', projectOsmCustomTile);

let sharedSource = null;

/** Shared OpenFreeMap tile source for the customizable OSM 2 globe basemap. */
export function osmCustomTileSource() {
  return (sharedSource ??= createOpenFreeMapSource({
    projection: 'osmCustom',
    maxEntries: 128,
    maxCacheBytes: 24 * 1024 * 1024,
    concurrency: 6,
    maxTiles: 64,
  }));
}
