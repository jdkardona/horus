/**
 * @module layers/ucdpColombia/heatImagery
 * @description Blurred density heatmap raster bounded to Colombia and draped
 * onto Cesium through the renderer's `globe.imagery` port (matching the FIRMS
 * heat imagery pattern). Works on both the globe surface and 3D Tiles.
 */

import { COLOMBIA_GEO_BOUNDS } from './records.js';

/**
 * Draped imagery extent covering Colombia with a small margin for kernel blur
 * so events near borders or San Andrés never clip hard at the texture edge.
 */
export const UCDP_HEAT_BOUNDS = Object.freeze({
  west: COLOMBIA_GEO_BOUNDS.west,
  south: COLOMBIA_GEO_BOUNDS.south,
  east: COLOMBIA_GEO_BOUNDS.east,
  north: COLOMBIA_GEO_BOUNDS.north,
});

/** Drawn above base imagery (0) and beneath weather layers (0.75+). */
export const UCDP_HEAT_IMAGERY_Z = 0.45;

export const UCDP_HEAT_DEFAULTS = Object.freeze({
  width: 512,
  height: 512,
  radiusPx: 14,
  opacity: 0.62,
});

/** Camera altitude range (meters) over which the heatmap smoothly fades out on zoom-in. */
export const UCDP_HEAT_FADE_HEIGHTS = Object.freeze({
  /** Below this altitude (city/municipality zoom), the heatmap hides completely. */
  hideBelowM: 120_000,
  /** Above this altitude (regional/national view), the heatmap uses full opacity. */
  fullAboveM: 450_000,
});

/**
 * Smooth zoom-based opacity multiplier in `[0, 1]` from camera altitude (meters).
 * Returns `1` when altitude is unavailable so headless/stub renderers still show heat.
 * @param {number|null|undefined} heightM
 * @param {{hideBelowM?: number, fullAboveM?: number}} [range]
 * @returns {number}
 */
export function heatZoomFactor(
  heightM,
  {
    hideBelowM = UCDP_HEAT_FADE_HEIGHTS.hideBelowM,
    fullAboveM = UCDP_HEAT_FADE_HEIGHTS.fullAboveM,
  } = {},
) {
  if (!Number.isFinite(heightM)) return 1;
  if (heightM <= hideBelowM) return 0;
  if (heightM >= fullAboveM) return 1;
  const t = (heightM - hideBelowM) / Math.max(1, fullAboveM - hideBelowM);
  return t * t * (3 - 2 * t);
}

/**
 * Editorial colour ramp for conflict heat intensity `t` in `[0, 1]`:
 * transparent -> muted plum -> terracotta -> soft coral -> warm ochre -> cream core.
 */
const RAMP_STOPS = Object.freeze([
  [0.0, 92, 42, 68, 0],
  [0.2, 148, 62, 74, 82],
  [0.45, 206, 102, 86, 148],
  [0.72, 226, 168, 96, 192],
  [0.92, 240, 214, 152, 218],
  [1.0, 250, 238, 204, 232],
]);

function sampleRamp(t) {
  if (t <= 0) return [0, 0, 0, 0];
  if (t >= 1) {
    const last = RAMP_STOPS[RAMP_STOPS.length - 1];
    return [last[1], last[2], last[3], last[4]];
  }
  for (let i = 1; i < RAMP_STOPS.length; i += 1) {
    const [t1, r1, g1, b1, a1] = RAMP_STOPS[i];
    if (t <= t1) {
      const [t0, r0, g0, b0, a0] = RAMP_STOPS[i - 1];
      const f = (t - t0) / Math.max(1e-6, t1 - t0);
      return [
        Math.round(r0 + (r1 - r0) * f),
        Math.round(g0 + (g1 - g0) * f),
        Math.round(b0 + (b1 - b0) * f),
        Math.round(a0 + (a1 - a0) * f),
      ];
    }
  }
  return [0, 0, 0, 0];
}

// Precomputed 256-entry colour LUT (4 bytes per entry) for fast raster painting.
const COLOR_LUT = new Uint8ClampedArray(256 * 4);
for (let i = 0; i < 256; i += 1) {
  const [r, g, b, a] = sampleRamp(i / 255);
  COLOR_LUT[i * 4] = r;
  COLOR_LUT[i * 4 + 1] = g;
  COLOR_LUT[i * 4 + 2] = b;
  COLOR_LUT[i * 4 + 3] = a;
}

const kernelCache = new Map();

function gaussianKernel(radiusPx) {
  const r = Math.max(2, Math.min(48, Math.round(radiusPx)));
  if (kernelCache.has(r)) return kernelCache.get(r);
  const size = r * 2 + 1;
  const sigma = r * 0.42;
  const denom = 2 * sigma * sigma;
  const weights = new Float32Array(size * size);
  for (let dy = -r; dy <= r; dy += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      const d2 = dx * dx + dy * dy;
      if (d2 > r * r) continue;
      weights[(dy + r) * size + (dx + r)] = Math.exp(-d2 / denom);
    }
  }
  const entry = { radius: r, size, weights };
  kernelCache.set(r, entry);
  return entry;
}

/**
 * Pure builder for the Colombia blurred heat raster (`width × height` RGBA).
 * Weighting combines event presence and log-scaled `best` fatalities so both
 * frequency and severity shape hotspots smoothly.
 * @param {Array<{lat: number, lon: number, best?: number}>} events
 * @param {{width?: number, height?: number, radiusPx?: number, bounds?: typeof UCDP_HEAT_BOUNDS}} [options]
 * @returns {{width: number, height: number, bounds: typeof UCDP_HEAT_BOUNDS, rgba: Uint8ClampedArray, maxDensity: number}}
 */
export function buildColombiaHeatRaster(
  events = [],
  {
    width = UCDP_HEAT_DEFAULTS.width,
    height = UCDP_HEAT_DEFAULTS.height,
    radiusPx = UCDP_HEAT_DEFAULTS.radiusPx,
    bounds = UCDP_HEAT_BOUNDS,
  } = {},
) {
  const w = Math.max(16, Math.round(width));
  const h = Math.max(16, Math.round(height));
  const rgba = new Uint8ClampedArray(w * h * 4);
  if (!events.length) {
    return { width: w, height: h, bounds, rgba, maxDensity: 0 };
  }

  const lonSpan = bounds.east - bounds.west;
  const latSpan = bounds.north - bounds.south;
  const field = new Float32Array(w * h);
  const kernel = gaussianKernel(radiusPx);
  const { radius: r, size: ks, weights } = kernel;

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (
      !Number.isFinite(ev?.lat) ||
      !Number.isFinite(ev?.lon) ||
      ev.lon < bounds.west ||
      ev.lon > bounds.east ||
      ev.lat < bounds.south ||
      ev.lat > bounds.north
    ) {
      continue;
    }
    const cx = Math.round(((ev.lon - bounds.west) / lonSpan) * (w - 1));
    const cy = Math.round(((bounds.north - ev.lat) / latSpan) * (h - 1));
    const weight = 1 + Math.log1p(Math.max(0, ev.best || 0)) * 0.45;

    const y0 = Math.max(0, cy - r);
    const y1 = Math.min(h - 1, cy + r);
    const x0 = Math.max(0, cx - r);
    const x1 = Math.min(w - 1, cx + r);

    for (let y = y0; y <= y1; y += 1) {
      const kRow = (y - cy + r) * ks;
      const fRow = y * w;
      for (let x = x0; x <= x1; x += 1) {
        const kw = weights[kRow + (x - cx + r)];
        if (kw > 0) field[fRow + x] += kw * weight;
      }
    }
  }

  let maxDensity = 0;
  for (let i = 0; i < field.length; i += 1) {
    if (field[i] > maxDensity) maxDensity = field[i];
  }
  if (maxDensity <= 0) {
    return { width: w, height: h, bounds, rgba, maxDensity: 0 };
  }

  // Logarithmic compression keeps moderate conflict zones visible alongside
  // extreme urban/historical peaks.
  const logNorm = 1 / Math.log1p(maxDensity);
  for (let i = 0; i < field.length; i += 1) {
    const v = field[i];
    if (v <= 0) continue;
    const norm = Math.pow(Math.log1p(v) * logNorm, 0.85);
    const lutIdx = Math.min(255, Math.max(0, Math.round(norm * 255))) * 4;
    const out = i * 4;
    rgba[out] = COLOR_LUT[lutIdx];
    rgba[out + 1] = COLOR_LUT[lutIdx + 1];
    rgba[out + 2] = COLOR_LUT[lutIdx + 2];
    rgba[out + 3] = COLOR_LUT[lutIdx + 3];
  }

  return { width: w, height: h, bounds, rgba, maxDensity };
}

const defaultCanvas = (width, height) => {
  const canvas = globalThis.document?.createElement?.('canvas');
  if (!canvas) return null;
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/**
 * Drape the Colombia conflict heat raster on the renderer's globe imagery port.
 * @param {object} options
 * @param {() => {globe: object|null, kind: string}|null} options.getHost
 * @param {(width: number, height: number) => object|null} [options.createCanvas]
 */
export function createColombiaHeatImagery({
  getHost,
  createCanvas = defaultCanvas,
} = {}) {
  let raster = null;
  let layer = null;
  let globe = null;
  let kind = 'none';
  let show = true;
  let opacity = UCDP_HEAT_DEFAULTS.opacity;

  const hostNow = () => {
    const host = getHost?.();
    return host?.globe && host.kind !== 'none'
      ? host
      : { globe: null, kind: 'none' };
  };

  function detach() {
    layer?.remove?.();
    layer = null;
    globe = null;
    kind = 'none';
  }

  function attach() {
    detach();
    if (!raster || raster.maxDensity <= 0) return;
    const host = hostNow();
    if (!host.globe?.imagery?.add) return;
    const canvas = createCanvas(raster.width, raster.height);
    const ctx = canvas?.getContext?.('2d');
    if (!ctx) return;
    const image = ctx.createImageData(raster.width, raster.height);
    image.data.set(raster.rgba);
    ctx.putImageData(image, 0, 0);
    layer = host.globe.imagery.add({
      kind: 'single-image',
      image: canvas,
      rectangle: raster.bounds,
      zOrder: UCDP_HEAT_IMAGERY_Z,
    });
    globe = host.globe;
    kind = host.kind;
    layer.show = show;
    layer.alpha = opacity;
  }

  return {
    setEvents(events, options) {
      raster = buildColombiaHeatRaster(events, options);
      attach();
    },
    setRaster(next) {
      raster = next;
      attach();
    },
    hasRaster() {
      return Boolean(raster && raster.maxDensity > 0);
    },
    setShow(value) {
      show = Boolean(value);
      if (layer) layer.show = show;
    },
    setOpacity(value) {
      opacity = Math.min(1, Math.max(0, Number(value) || 0));
      if (layer) layer.alpha = opacity;
    },
    rehome() {
      const host = hostNow();
      if (host.globe !== globe || host.kind !== kind) attach();
    },
    destroy() {
      detach();
      raster = null;
    },
  };
}
