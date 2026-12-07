import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OSM_CUSTOM_STYLE_STORAGE_KEY,
  applyOsmCustomPreset,
  defaultOsmCustomStyle,
  isDefaultOsmCustomStyle,
  loadOsmCustomStyle,
  normalizeOsmCustomStyle,
  patchOsmCustomStyle,
  resetOsmCustomStyle,
  saveOsmCustomStyle,
} from './osmCustomStyle.js';
import { paintOsmCustomTile } from './osmCustomTilePainter.js';
import { createDefaultMapSources } from './defaultSources.js';
import { MapSourceController } from './controller.js';
import { globeMapEngine } from './globeEngine.js';
import { createOsmCustomGlobeSpec } from './osmCustomGlobeSpec.js';
import { mapStackChipModels } from '../mapStackChips.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function createFakeCanvas(size = 512) {
  const ops = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    setLineDash() {},
    beginPath() {},
    arc() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fillRect(x, y, w, h) {
      ops.push({ op: 'fillRect', fill: this.fillStyle, x, y, w, h });
    },
    fill() {
      ops.push({ op: 'fill', fill: this.fillStyle });
    },
    stroke() {
      ops.push({
        op: 'stroke',
        stroke: this.strokeStyle,
        width: this.lineWidth,
      });
    },
    measureText(text) {
      return { width: String(text).length * 7 };
    },
    strokeText(text) {
      ops.push({ op: 'strokeText', text });
    },
    fillText(text) {
      ops.push({ op: 'fillText', text, fill: this.fillStyle });
    },
  };
  return {
    width: size,
    height: size,
    getContext: () => ctx,
    ops,
  };
}

test('osmCustomStyle defaults to OpenAQ, persists presets and custom colors, and resets cleanly', () => {
  const storage = createMemoryStorage();
  const initial = loadOsmCustomStyle(storage);
  assert.equal(initial.preset, 'openaq');
  assert.equal(initial.colors.land, '#f4f4f2');
  assert.equal(isDefaultOsmCustomStyle(initial), true);

  const dark = applyOsmCustomPreset('tactical', { storage });
  assert.equal(dark.preset, 'tactical');
  assert.equal(loadOsmCustomStyle(storage).preset, 'tactical');

  const custom = patchOsmCustomStyle(
    { colors: { water: '#112233' }, showBuildings: false },
    { storage },
  );
  assert.equal(custom.preset, 'custom');
  assert.equal(custom.colors.water, '#112233');
  assert.equal(custom.showBuildings, false);

  const reset = resetOsmCustomStyle({ storage });
  assert.equal(isDefaultOsmCustomStyle(reset), true);
  assert.equal(storage.getItem(OSM_CUSTOM_STYLE_STORAGE_KEY), null);

  storage.setItem(OSM_CUSTOM_STYLE_STORAGE_KEY, '{broken');
  assert.deepEqual(
    loadOsmCustomStyle(storage),
    defaultOsmCustomStyle('openaq'),
  );
  assert.equal(
    normalizeOsmCustomStyle({ colors: { land: 'not-a-hex' } }).colors.land,
    '#f4f4f2',
  );
  saveOsmCustomStyle(custom, storage);
  assert.equal(loadOsmCustomStyle(storage).colors.water, '#112233');
});

test('paintOsmCustomTile respects colors, parks, buildings, road detail, and localized labels', () => {
  const tileData = {
    extent: 1024,
    layers: {
      park: [
        {
          type: 3,
          properties: { class: 'park' },
          parts: [[100, 100, 300, 100, 300, 300, 100, 300]],
        },
      ],
      water: [
        {
          type: 3,
          properties: { class: 'river' },
          parts: [[10, 10, 50, 10, 50, 50, 10, 50]],
        },
      ],
      building: [
        {
          type: 3,
          properties: {},
          parts: [[400, 400, 500, 400, 500, 500, 400, 500]],
        },
      ],
      transportation: [
        {
          type: 2,
          properties: { class: 'primary' },
          parts: [[100, 500, 900, 500]],
        },
        {
          type: 2,
          properties: { class: 'minor' },
          parts: [[100, 600, 900, 600]],
        },
      ],
      place: [
        {
          type: 1,
          properties: {
            class: 'suburb',
            rank: 1,
            name: 'Nueva Tequendama',
            'name:es': 'Nueva Tequendama',
          },
          parts: [[256, 256]],
        },
      ],
      poi: [
        {
          type: 1,
          properties: {
            class: 'stadium',
            rank: 2,
            name: 'Estadio Pascual Guerrero',
            'name:es': 'Estadio Pascual Guerrero',
          },
          parts: [[180, 360]],
        },
      ],
    },
  };

  const fullCanvas = createFakeCanvas(512);
  paintOsmCustomTile(
    fullCanvas,
    tileData,
    { x: 0, y: 0, level: 15, sourceZoom: 14 },
    defaultOsmCustomStyle('openaq'),
    'es',
  );
  assert.equal(fullCanvas.ops[0].fill, '#f4f4f2');
  assert.ok(
    fullCanvas.ops.some((op) => op.op === 'fill' && op.fill === '#e5f3e7'),
  );
  assert.ok(
    fullCanvas.ops.some((op) => op.op === 'fill' && op.fill === '#e4e5e3'),
  );
  assert.ok(
    fullCanvas.ops.some(
      (op) => op.op === 'fillText' && op.text === 'TEQUENDAMA',
    ),
  );
  // POIs are shown by default.
  assert.ok(
    fullCanvas.ops.some(
      (op) => op.op === 'fillText' && op.text === 'Estadio Pascual',
    ),
  );

  // Turning showPois off hides POI names.
  const noPoiCanvas = createFakeCanvas(512);
  paintOsmCustomTile(
    noPoiCanvas,
    tileData,
    { x: 0, y: 0, level: 15, sourceZoom: 14 },
    { ...defaultOsmCustomStyle('openaq'), showPois: false },
    'es',
  );
  assert.equal(
    noPoiCanvas.ops.some(
      (op) => op.op === 'fillText' && op.text === 'Estadio Pascual',
    ),
    false,
  );

  const minimalCanvas = createFakeCanvas(512);
  paintOsmCustomTile(
    minimalCanvas,
    tileData,
    { x: 0, y: 0, level: 15, sourceZoom: 14 },
    {
      ...defaultOsmCustomStyle('openaq'),
      colors: {
        ...defaultOsmCustomStyle('openaq').colors,
        majorRoad: '#11aa55',
        localRoad: '#fefefe',
      },
      showParks: false,
      showBuildings: false,
      showLabels: false,
      showPois: false,
      roadDetail: 'minimal',
    },
    'es',
  );
  assert.equal(
    minimalCanvas.ops.some((op) => op.op === 'fill' && op.fill === '#e5f3e7'),
    false,
  );
  assert.equal(
    minimalCanvas.ops.some((op) => op.op === 'fill' && op.fill === '#e4e5e3'),
    false,
  );
  assert.equal(
    minimalCanvas.ops.some((op) => op.op === 'fillText'),
    false,
  );
  assert.equal(
    minimalCanvas.ops.some(
      (op) => op.op === 'stroke' && op.stroke === '#fefefe',
    ),
    false,
  );
});

test('OSM 2 is registered as a presented map source and refreshImagery rebuilds its active layer', async () => {
  let created = 0;
  const fakeEngine = {
    imagery: {
      osm: () => ({ id: 'osm' }),
      osmCustom: () => ({ id: `osm-custom-${++created}` }),
      esri: () => ({ id: 'esri' }),
      ion: () => ({ id: 'ion' }),
    },
    terrain: {
      keyless: async () => ({ spec: { kind: 'ellipsoid' } }),
      world: async () => ({ spec: { kind: 'world' } }),
    },
    createImageryLayer: (provider) => ({ provider }),
    requestRender() {},
    globeShown: () => true,
    setGlobeShown() {},
    addTileset() {},
    removeTileset() {},
    tilesetShown: () => false,
    showTileset() {},
    addImageryLayer(_host, layer) {
      added.push(layer.provider.id);
    },
    removeImageryLayer() {},
    applyTerrain() {},
    onTileError: () => null,
    isDestroyed: () => false,
    release() {},
  };
  const added = [];
  const registry = createDefaultMapSources({ engine: fakeEngine });
  const osm2 = registry.sources.find((s) => s.descriptor.id === 'osm-custom');
  assert.ok(osm2);
  assert.equal(osm2.descriptor.label, 'OSM 2');
  assert.equal(osm2.descriptor.presented, true);

  const controller = new MapSourceController(
    {},
    { registry, engine: fakeEngine, initialStack: 'osm-custom' },
  );
  const chips = mapStackChipModels(controller.getStacks(), 'osm-custom');
  assert.equal(chips.at(-1)?.id, 'osm-custom');
  assert.equal(chips.at(-1)?.label, 'OSM 2');

  await controller.setStack('osm-custom');
  assert.deepEqual(added, ['osm-custom-1']);

  await controller.refreshImagery('osm-custom');
  assert.deepEqual(added, ['osm-custom-1', 'osm-custom-2']);
  controller.destroy();
});

test('globeMapEngine uses the live canvas spec for OSM 2 and reflects preset changes', async () => {
  const storage = createMemoryStorage();
  resetOsmCustomStyle({ storage });
  const spec = globeMapEngine.imagery.osmCustom();
  assert.equal(spec.kind, 'canvas');
  assert.equal(spec.tiling, 'webMercator');
  assert.equal(spec.tileSize, 256);

  const fakeSource = {
    async fetchBounds() {
      return { tiles: [{ extent: 1024, layers: {} }] };
    },
  };
  const lightCanvas = createFakeCanvas(512);
  await createOsmCustomGlobeSpec({ source: fakeSource }).drawTile(
    { x: 0, y: 0, level: 4 },
    lightCanvas,
  );
  assert.equal(lightCanvas.ops[0].fill, '#f4f4f2');

  applyOsmCustomPreset('tactical', { storage });
  const darkCanvas = createFakeCanvas(512);
  await createOsmCustomGlobeSpec({ source: fakeSource }).drawTile(
    { x: 0, y: 0, level: 4 },
    darkCanvas,
  );
  assert.equal(darkCanvas.ops[0].fill, '#171a16');
  resetOsmCustomStyle({ storage });
});
