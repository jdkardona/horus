import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../../render/rendererOf.js';
import {
  UCDP_CLUSTER_PICK_PREFIX,
  UCDP_EVENT_PICK_PREFIX,
  createUcdpColombiaLayer,
} from './index.js';
import { UCDP_COLOMBIA_HOVER_SOURCE_ID } from './model.js';
import { normalizeUcdpColombiaCsv } from './records.js';

const TEST_CSV = [
  'id,relid,year,type_of_violence,conflict_name,dyad_name,side_a,side_b,number_of_sources,source_article,source_office,source_date,source_headline,source_original,where_prec,where_coordinates,where_description,adm_1,adm_2,latitude,longitude,country,event_clarity,date_prec,date_start,date_end,deaths_a,deaths_b,deaths_civilians,deaths_unknown,best,high,low',
  '1,R1,2003,1,C1,D1,Gov,FARC,1,Art1,Of1,2003-05-01,H1,O1,1,Medellín,Medellín,Antioquia,Medellín,6.2442,-75.5812,Colombia,1,1,2003-05-01,2003-05-01,1,2,0,0,3,3,3',
  '2,R2,2003,3,C2,D2,AUC,Civ,1,Art2,Of2,2003-05-04,H2,O2,1,Medellín,Medellín,Antioquia,Medellín,6.2442,-75.5812,Colombia,1,1,2003-05-04,2003-05-04,0,0,5,0,5,5,5',
  '3,R3,2003,2,C3,D3,ELN,AUC,1,Art3,Of3,2003-05-12,H3,O3,1,Cali,Cali,Valle del Cauca,Cali,3.4516,-76.5320,Colombia,1,1,2003-05-12,2003-05-12,2,1,0,0,3,4,2',
  '4,R4,2004,1,C4,D4,Gov,ELN,1,Art4,Of4,2004-02-10,H4,O4,1,Bogotá,Bogotá,Bogotá,Bogotá,4.7110,-74.0721,Colombia,1,1,2004-02-10,2004-02-10,1,0,0,0,1,1,1',
].join('\n');

function makeStubViewer() {
  const sets = new Map();
  const moveStartListeners = new Set();
  const moveEndListeners = new Set();
  let eyeHeight = 2_000_000;
  let pxPerDeg = 4;
  let nextPickHit = null;

  const makeSet = (id) => {
    const record = { id, show: false, items: [], disposed: false };
    sets.set(id, record);
    return {
      id,
      get show() {
        return record.show;
      },
      set show(v) {
        record.show = v;
      },
      set(items) {
        record.items = [...items];
      },
      dispose() {
        record.disposed = true;
      },
    };
  };

  const viewer = {
    canvas: { clientWidth: 1200, clientHeight: 800 },
  };
  const renderer = {
    draw: {
      icons: ({ id }) => makeSet(id),
      points: ({ id }) => makeSet(id),
    },
    camera: {
      pose: () => ({
        position: { x: 2_000_000, y: -6_500_000, z: 600_000 },
        height: eyeHeight,
      }),
      on(event, fn) {
        if (event === 'moveStart') {
          moveStartListeners.add(fn);
          return () => moveStartListeners.delete(fn);
        }
        if (event === 'moveEnd') {
          moveEndListeners.add(fn);
          return () => moveEndListeners.delete(fn);
        }
        return () => {};
      },
    },
    query: {
      pick: () => nextPickHit,
      project(pos) {
        const lon = Math.atan2(pos.y, pos.x) * (180 / Math.PI);
        const r = Math.hypot(pos.x, pos.y);
        const lat = Math.atan2(pos.z, r) * (180 / Math.PI);
        return {
          x: 600 + (lon + 75) * pxPerDeg,
          y: 400 - (lat - 5) * pxPerDeg,
        };
      },
    },
    frame: {
      requestRender() {},
    },
    globe: {
      imagery: {
        add: () => ({ show: true, alpha: 1, remove() {} }),
      },
    },
  };

  bindRenderer(viewer, renderer);
  return {
    viewer,
    sets,
    setNextPick(hit) {
      nextPickHit = hit;
    },
    triggerMoveStart() {
      for (const fn of moveStartListeners) fn();
    },
    setZoom(nextHeight, nextPxPerDeg) {
      eyeHeight = nextHeight;
      pxPerDeg = nextPxPerDeg;
      for (const fn of moveEndListeners) fn();
    },
  };
}

function makeFakeInput() {
  const clickHandlers = new Set();
  const moveHandlers = new Set();
  return {
    dispatcher: {
      onClick(fn) {
        clickHandlers.add(fn);
        return () => clickHandlers.delete(fn);
      },
      onPointer(type, fn) {
        if (type === 'move') moveHandlers.add(fn);
        return () => moveHandlers.delete(fn);
      },
    },
    fireClick(click) {
      for (const fn of clickHandlers) fn(click);
    },
    fireMove(movement) {
      for (const fn of moveHandlers) fn(movement);
    },
  };
}

function makeOverlayHost() {
  return {
    visible: new Map(),
    entries: new Map(),
    setVisible(id, v) {
      this.visible.set(id, v);
    },
    setEntries(id, list) {
      this.entries.set(id, list);
    },
    clearSource(id) {
      this.entries.set(id, []);
    },
  };
}

function makeFakeContext() {
  const entities = new Map();
  let selected = null;
  let clearedLayers = [];
  return {
    entities,
    get selected() {
      return selected;
    },
    clearedLayers,
    registerEntityContext(carrier, record) {
      entities.set(record.id, { carrier, record });
    },
    selectEntityContext(carrier) {
      selected = carrier;
    },
    clearSelectedEntityContextForLayer(layerId) {
      clearedLayers.push(layerId);
      selected = null;
    },
    getContextStore() {
      return { entities };
    },
  };
}

test('createUcdpColombiaLayer loads data, drapes heatmap, clusters dynamically and keeps exact duplicates clustered on zoom', async () => {
  const parsed = normalizeUcdpColombiaCsv(TEST_CSV);
  const heatCalls = [];
  const heatState = { show: null, opacity: null };
  const fakeHeat = () => ({
    setEvents(events) {
      heatCalls.push(events.map((e) => e.id));
    },
    setShow(v) {
      heatState.show = v;
    },
    setOpacity(v) {
      heatState.opacity = v;
    },
    rehome() {},
    destroy() {},
  });

  const { viewer, setZoom } = makeStubViewer();
  const overlayHost = makeOverlayHost();
  let invalidations = 0;

  const layer = createUcdpColombiaLayer({
    source: { getSnapshot: async () => parsed },
    overlayHost,
    createHeatImageryImpl: fakeHeat,
  });

  layer.init(viewer, { panel: { invalidate: () => (invalidations += 1) } });
  layer.enable(viewer);
  const ok = await layer.update(viewer);
  assert.equal(ok, true);

  // By default, the layer opens in Month mode on the most recent month with data.
  assert.equal(layer.getParams().mode, 'month');
  assert.equal(layer.getParams().year, 2004);
  assert.equal(layer.getParams().month, 2);
  assert.equal(layer.getStats().count, 1);
  assert.deepEqual(heatCalls.at(-1), ['4']);

  layer.setParams({ mode: 'year', year: 2003 });
  assert.equal(layer.getStats().count, 3);
  assert.deepEqual(heatCalls.at(-1), ['1', '2', '3']);
  assert.equal(layer.getStats().clusters, 1);
  assert.equal(layer.getStats().singles, 0);
  assert.equal(layer.getClusters()[0].count, 3);
  assert.equal(heatState.show, true);
  assert.ok(heatState.opacity > 0.5);

  setZoom(150_000, 40);
  assert.equal(layer.getStats().clusters, 1);
  assert.equal(layer.getStats().singles, 1);
  assert.deepEqual(layer.getClusters()[0].ids.sort(), ['1', '2']);
  assert.equal(layer.getClusters()[0].dominantType, 3);

  // Close municipality/city zoom hides the heatmap completely; zooming out restores it.
  setZoom(80_000, 80);
  assert.equal(heatState.show, false);
  assert.equal(heatState.opacity, 0);
  setZoom(1_500_000, 4);
  assert.equal(heatState.show, true);
  assert.ok(heatState.opacity > 0.5);

  layer.setParams({
    mode: 'month',
    year: 2003,
    month: 5,
    metric: 'fatalities',
  });
  const controls = layer.getRowControls();
  assert.equal(controls.ucdp.series.mode, 'month');
  assert.equal(controls.ucdp.series.buckets.length, 12);
  assert.equal(controls.ucdp.series.buckets[4].fatalities, 11);
  assert.ok(invalidations > 0);

  layer.disable(viewer);
  assert.equal(layer.getRowControls(), null);
  layer.destroy(viewer);
});

test('hover shows compact summary only for solitary events and clears on cluster or camera move', async () => {
  const parsed = normalizeUcdpColombiaCsv(TEST_CSV);
  const { viewer, sets, setNextPick, triggerMoveStart, setZoom } =
    makeStubViewer();
  const fakeInput = makeFakeInput();
  const overlayHost = makeOverlayHost();
  let clock = 1000;

  const layer = createUcdpColombiaLayer({
    source: { getSnapshot: async () => parsed },
    overlayHost,
    input: () => fakeInput.dispatcher,
    now: () => clock,
    createHeatImageryImpl: () => ({
      setEvents() {},
      setShow() {},
      setOpacity() {},
      rehome() {},
      destroy() {},
    }),
  });

  layer.init(viewer);
  layer.enable(viewer);
  await layer.update(viewer);
  layer.setParams({ mode: 'year', year: 2003 });
  setZoom(150_000, 40); // Cali (#3) is solitary; Medellín (#1, #2) is clustered.

  const pointsSetId = [...sets.keys()].find((id) => id.endsWith(':points'));
  const cluster = layer.getClusters()[0];

  // Hover solitary event #3 -> shows hover card in overlayHost.
  setNextPick({
    set: pointsSetId,
    id: `${UCDP_EVENT_PICK_PREFIX}3`,
    surface: false,
  });
  fakeInput.fireMove({ pickPosition: { x: 100, y: 100 } });
  const hoverEntries = overlayHost.entries.get(UCDP_COLOMBIA_HOVER_SOURCE_ID);
  assert.equal(hoverEntries.length, 1);
  assert.match(hoverEntries[0].title, /Cali/);

  // Hover cluster -> clears hover card (clusters never get solitary hover cards).
  clock += 200;
  setNextPick({
    set: pointsSetId,
    id: `${UCDP_CLUSTER_PICK_PREFIX}${cluster.id}`,
    surface: false,
  });
  fakeInput.fireMove({ pickPosition: { x: 120, y: 120 } });
  assert.deepEqual(overlayHost.entries.get(UCDP_COLOMBIA_HOVER_SOURCE_ID), []);

  // Hover solitary again, then camera moveStart clears hover immediately.
  clock += 200;
  setNextPick({
    set: pointsSetId,
    id: `${UCDP_EVENT_PICK_PREFIX}3`,
    surface: false,
  });
  fakeInput.fireMove({ pickPosition: { x: 100, y: 100 } });
  assert.equal(
    overlayHost.entries.get(UCDP_COLOMBIA_HOVER_SOURCE_ID).length,
    1,
  );
  triggerMoveStart();
  assert.deepEqual(overlayHost.entries.get(UCDP_COLOMBIA_HOVER_SOURCE_ID), []);

  layer.destroy(viewer);
});

test('clicking a solitary event opens its Context record, while clicking a cluster opens the sorted cluster list', async () => {
  const parsed = normalizeUcdpColombiaCsv(TEST_CSV);
  const { viewer, sets, setZoom } = makeStubViewer();
  const fakeInput = makeFakeInput();
  const overlayHost = makeOverlayHost();
  const fakeContext = makeFakeContext();
  let clusterListOpened = 0;
  let cardRevealed = 0;

  const layer = createUcdpColombiaLayer({
    source: { getSnapshot: async () => parsed },
    overlayHost,
    input: () => fakeInput.dispatcher,
    context: fakeContext,
    showClusterList: () => {
      clusterListOpened += 1;
    },
    revealEventCard: () => {
      cardRevealed += 1;
    },
    createHeatImageryImpl: () => ({
      setEvents() {},
      setShow() {},
      setOpacity() {},
      rehome() {},
      destroy() {},
    }),
  });

  layer.init(viewer);
  layer.enable(viewer);
  await layer.update(viewer);
  layer.setParams({ mode: 'year', year: 2003 });
  setZoom(150_000, 40);

  const pointsSetId = [...sets.keys()].find((id) => id.endsWith(':points'));
  const cluster = layer.getClusters()[0];

  // recordIdForPick distinguishes solitary events from clusters.
  assert.equal(layer.recordIdForPick(`${UCDP_EVENT_PICK_PREFIX}3`), '3');
  assert.equal(
    layer.recordIdForPick(`${UCDP_CLUSTER_PICK_PREFIX}${cluster.id}`),
    null,
  );

  // Click solitary event #3 -> selects in Context and reveals card.
  fakeInput.fireClick({
    gesture: { travelPx: 1, durationMs: 80 },
    topHit: {
      set: pointsSetId,
      id: `${UCDP_EVENT_PICK_PREFIX}3`,
      surface: false,
    },
  });
  assert.equal(layer.isSelected('3'), true);
  assert.equal(cardRevealed, 1);
  assert.ok(fakeContext.selected);

  // Click Medellín co-located cluster (#1 and #2) -> opens sorted cluster list (newest first: #2 then #1).
  fakeInput.fireClick({
    gesture: { travelPx: 0, durationMs: 60 },
    topHit: {
      set: pointsSetId,
      id: `${UCDP_CLUSTER_PICK_PREFIX}${cluster.id}`,
      surface: false,
      meta: { kind: 'cluster', eventIds: cluster.ids },
    },
  });
  assert.equal(clusterListOpened, 1);
  assert.equal(layer.isSelected('3'), false);
  const listed = layer.getRowControls().ucdp.clusterEvents;
  assert.deepEqual(
    listed.map((ev) => ev.id),
    ['2', '1'],
  );

  // Clean click on empty ground clears selection.
  fakeInput.fireClick({
    gesture: { travelPx: 0, durationMs: 50 },
    topHit: null,
    hit: null,
  });
  assert.equal(layer.getRowControls().ucdp.clusterEvents.length, 0);

  layer.destroy(viewer);
});
