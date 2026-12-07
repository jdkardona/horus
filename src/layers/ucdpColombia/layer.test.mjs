import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../../render/rendererOf.js';
import { createUcdpColombiaLayer } from './index.js';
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
  const moveEndListeners = new Set();
  let eyeHeight = 2_000_000;
  // Simple linear screen projection scaled by zoom so far view merges Cali + Medellín
  // and close view separates them while keeping exact duplicates (Medellín #1 & #2) clustered.
  let pxPerDeg = 4;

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
        if (event === 'moveEnd') moveEndListeners.add(fn);
        return () => moveEndListeners.delete(fn);
      },
    },
    query: {
      project(pos) {
        // Approximate lon/lat back from ECEF just enough to test screen-space separation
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
    setZoom(nextHeight, nextPxPerDeg) {
      eyeHeight = nextHeight;
      pxPerDeg = nextPxPerDeg;
      for (const fn of moveEndListeners) fn();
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

test('createUcdpColombiaLayer loads data, drapes heatmap, clusters dynamically and keeps exact duplicates clustered on zoom', async () => {
  const parsed = normalizeUcdpColombiaCsv(TEST_CSV);
  const heatCalls = [];
  const fakeHeat = () => ({
    setEvents(events) {
      heatCalls.push(events.map((e) => e.id));
    },
    setShow() {},
    setOpacity() {},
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

  // Defaults to latest year (2004 -> 1 event: Bogotá)
  assert.equal(layer.getParams().mode, 'year');
  assert.equal(layer.getParams().year, 2004);
  assert.equal(layer.getStats().count, 1);
  assert.deepEqual(heatCalls.at(-1), ['4']);

  // Switch to 2003 (3 events: 2 co-located in Medellín + 1 in Cali)
  // At zoomed-out scale (pxPerDeg = 4), Medellín & Cali are ~12px apart (<24px range) -> 1 cluster of 3!
  layer.setParams({ mode: 'year', year: 2003 });
  assert.equal(layer.getStats().count, 3);
  assert.deepEqual(heatCalls.at(-1), ['1', '2', '3']);
  assert.equal(layer.getStats().clusters, 1);
  assert.equal(layer.getStats().singles, 0);
  assert.equal(layer.getClusters()[0].count, 3);

  // Zoom in (pxPerDeg = 40): Cali separates as solitary, while co-located Medellín events (#1 & #2) STAY clustered!
  setZoom(150_000, 40);
  assert.equal(layer.getStats().clusters, 1);
  assert.equal(layer.getStats().singles, 1);
  assert.deepEqual(layer.getClusters()[0].ids.sort(), ['1', '2']);
  // Type 3 has 5 deaths vs Type 1 with 3 deaths -> dominantType is 3
  assert.equal(layer.getClusters()[0].dominantType, 3);

  // Switch to Month mode (May 2003): 12-month bar series for 2003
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
