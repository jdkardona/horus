import assert from 'node:assert/strict';
import test from 'node:test';
import {
  UCDP_HEAT_BOUNDS,
  UCDP_HEAT_FADE_HEIGHTS,
  UCDP_HEAT_IMAGERY_Z,
  buildColombiaHeatRaster,
  createColombiaHeatImagery,
  heatZoomFactor,
} from './heatImagery.js';

test('buildColombiaHeatRaster paints blurred RGBA density inside Colombia bounds', () => {
  const empty = buildColombiaHeatRaster([], { width: 64, height: 64 });
  assert.equal(empty.maxDensity, 0);
  assert.equal(
    empty.rgba.every((v) => v === 0),
    true,
  );

  const raster = buildColombiaHeatRaster(
    [
      { lat: 6.2442, lon: -75.5812, best: 5 },
      { lat: 6.2442, lon: -75.5812, best: 10 },
      { lat: 4.4584, lon: 75.0536, best: 99 }, // outside bounds: ignored
    ],
    { width: 64, height: 64, radiusPx: 6 },
  );
  assert.ok(raster.maxDensity > 0);
  assert.equal(raster.bounds, UCDP_HEAT_BOUNDS);
  let litPixels = 0;
  for (let i = 3; i < raster.rgba.length; i += 4) {
    if (raster.rgba[i] > 0) litPixels += 1;
  }
  assert.ok(litPixels > 10, 'Gaussian blur should light a soft circular patch');
});

test('createColombiaHeatImagery drapes, updates visibility/opacity, rehomes and destroys cleanly', () => {
  const added = [];
  const makeGlobe = (tag) => ({
    tag,
    imagery: {
      add(spec) {
        const handle = {
          spec,
          show: true,
          alpha: 1,
          removed: false,
          remove() {
            this.removed = true;
          },
        };
        added.push({ tag, handle });
        return handle;
      },
    },
  });

  let host = { globe: makeGlobe('g1'), kind: 'globe' };
  const fakeCanvas = (width, height) => ({
    width,
    height,
    getContext() {
      return {
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
      };
    },
  });

  const imagery = createColombiaHeatImagery({
    getHost: () => host,
    createCanvas: fakeCanvas,
  });

  imagery.setEvents([{ lat: 4.711, lon: -74.0721, best: 3 }], {
    width: 32,
    height: 32,
    radiusPx: 4,
  });
  assert.equal(imagery.hasRaster(), true);
  assert.equal(added.length, 1);
  assert.equal(added[0].handle.spec.kind, 'single-image');
  assert.equal(added[0].handle.spec.zOrder, UCDP_HEAT_IMAGERY_Z);
  assert.deepEqual(added[0].handle.spec.rectangle, UCDP_HEAT_BOUNDS);

  imagery.setShow(false);
  assert.equal(added[0].handle.show, false);
  imagery.setOpacity(0.4);
  assert.equal(added[0].handle.alpha, 0.4);

  // Switching map stack surface rehomes the draped imagery.
  host = { globe: makeGlobe('g2'), kind: '3d-tiles' };
  imagery.rehome();
  assert.equal(added[0].handle.removed, true);
  assert.equal(added.length, 2);
  assert.equal(added[1].tag, 'g2');
  assert.equal(added[1].handle.show, false);
  assert.equal(added[1].handle.alpha, 0.4);

  imagery.destroy();
  assert.equal(added[1].handle.removed, true);
  assert.equal(imagery.hasRaster(), false);
});

test('heatZoomFactor hides heatmap at city zoom and fades smoothly up to regional view', () => {
  const { hideBelowM, fullAboveM } = UCDP_HEAT_FADE_HEIGHTS;
  assert.equal(heatZoomFactor(null), 1);
  assert.equal(heatZoomFactor(50_000), 0);
  assert.equal(heatZoomFactor(hideBelowM), 0);
  assert.equal(heatZoomFactor((hideBelowM + fullAboveM) / 2), 0.5);
  assert.equal(heatZoomFactor(fullAboveM), 1);
  assert.equal(heatZoomFactor(2_000_000), 1);
});
