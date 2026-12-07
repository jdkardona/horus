/**
 * @module maps/osmCustomStyle
 * @description Customizable OpenStreetMap (OSM 2) basemap style configuration.
 * Ships with an OpenAQ-inspired clean light preset as default, plus Positron,
 * Dark Tactical, and Midnight presets, per-feature hex color overrides, and
 * detail toggles (labels, buildings, parks, road hierarchy). Pure and portable.
 */

export const OSM_CUSTOM_STYLE_STORAGE_KEY = 'horus.osmCustomStyle.v1';

export const OSM_CUSTOM_COLOR_KEYS = Object.freeze([
  'land',
  'water',
  'park',
  'building',
  'majorRoad',
  'localRoad',
  'label',
]);

export const OSM_CUSTOM_ROAD_DETAILS = Object.freeze([
  'minimal',
  'medium',
  'full',
]);

export const OSM_CUSTOM_PRESETS = Object.freeze({
  openaq: Object.freeze({
    id: 'openaq',
    colors: Object.freeze({
      land: '#f2f2f0',
      water: '#7ad2cb',
      park: '#e2f1e6',
      building: '#e0e1df',
      majorRoad: '#89cfa9',
      localRoad: '#ffffff',
      label: '#757e83',
    }),
    showLabels: true,
    showBuildings: true,
    showParks: true,
    roadDetail: 'full',
  }),
  positron: Object.freeze({
    id: 'positron',
    colors: Object.freeze({
      land: '#f5f6f7',
      water: '#d4e4ec',
      park: '#eaece8',
      building: '#e5e7e9',
      majorRoad: '#ffffff',
      localRoad: '#ffffff',
      label: '#6c747e',
    }),
    showLabels: true,
    showBuildings: true,
    showParks: true,
    roadDetail: 'full',
  }),
  tactical: Object.freeze({
    id: 'tactical',
    colors: Object.freeze({
      land: '#11161d',
      water: '#0b2236',
      park: '#14261f',
      building: '#1c2430',
      majorRoad: '#365b74',
      localRoad: '#24313f',
      label: '#9cb5c8',
    }),
    showLabels: true,
    showBuildings: true,
    showParks: true,
    roadDetail: 'full',
  }),
  midnight: Object.freeze({
    id: 'midnight',
    colors: Object.freeze({
      land: '#0a1220',
      water: '#06182c',
      park: '#0d2226',
      building: '#142238',
      majorRoad: '#2b6b8a',
      localRoad: '#19324d',
      label: '#8cc8e8',
    }),
    showLabels: true,
    showBuildings: true,
    showParks: true,
    roadDetail: 'full',
  }),
});

export const OSM_CUSTOM_PRESET_IDS = Object.freeze(
  Object.keys(OSM_CUSTOM_PRESETS),
);

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function validHex(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

export function defaultOsmCustomStyle(presetId = 'openaq') {
  const preset = OSM_CUSTOM_PRESETS[presetId] ?? OSM_CUSTOM_PRESETS.openaq;
  return {
    preset: preset.id,
    colors: { ...preset.colors },
    showLabels: preset.showLabels,
    showBuildings: preset.showBuildings,
    showParks: preset.showParks,
    roadDetail: preset.roadDetail,
  };
}

export function normalizeOsmCustomStyle(raw) {
  const base = defaultOsmCustomStyle('openaq');
  if (!raw || typeof raw !== 'object') return base;
  const presetKey =
    typeof raw.preset === 'string' &&
    (raw.preset === 'custom' || Object.hasOwn(OSM_CUSTOM_PRESETS, raw.preset))
      ? raw.preset
      : 'openaq';
  const presetDefaults =
    presetKey !== 'custom' ? OSM_CUSTOM_PRESETS[presetKey] : base;
  const rawColors =
    raw.colors && typeof raw.colors === 'object' ? raw.colors : {};
  const colors = {};
  for (const key of OSM_CUSTOM_COLOR_KEYS) {
    colors[key] = validHex(rawColors[key], presetDefaults.colors[key]);
  }
  const roadDetail = OSM_CUSTOM_ROAD_DETAILS.includes(raw.roadDetail)
    ? raw.roadDetail
    : presetDefaults.roadDetail;
  return {
    preset: presetKey,
    colors,
    showLabels:
      typeof raw.showLabels === 'boolean'
        ? raw.showLabels
        : presetDefaults.showLabels,
    showBuildings:
      typeof raw.showBuildings === 'boolean'
        ? raw.showBuildings
        : presetDefaults.showBuildings,
    showParks:
      typeof raw.showParks === 'boolean'
        ? raw.showParks
        : presetDefaults.showParks,
    roadDetail,
  };
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadOsmCustomStyle(storage = defaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function')
    return defaultOsmCustomStyle();
  try {
    const raw = storage.getItem(OSM_CUSTOM_STYLE_STORAGE_KEY);
    if (!raw) return defaultOsmCustomStyle();
    return normalizeOsmCustomStyle(JSON.parse(raw));
  } catch {
    return defaultOsmCustomStyle();
  }
}

export function saveOsmCustomStyle(style, storage = defaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    const normalized = normalizeOsmCustomStyle(style);
    if (isDefaultOsmCustomStyle(normalized)) {
      storage.removeItem?.(OSM_CUSTOM_STYLE_STORAGE_KEY);
      return;
    }
    storage.setItem(OSM_CUSTOM_STYLE_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Private browsing or full quota: keep working in-memory.
  }
}

export function isDefaultOsmCustomStyle(style) {
  const def = defaultOsmCustomStyle('openaq');
  const norm = normalizeOsmCustomStyle(style);
  return (
    norm.preset === def.preset &&
    norm.showLabels === def.showLabels &&
    norm.showBuildings === def.showBuildings &&
    norm.showParks === def.showParks &&
    norm.roadDetail === def.roadDetail &&
    OSM_CUSTOM_COLOR_KEYS.every((key) => norm.colors[key] === def.colors[key])
  );
}

/** Parse `#rrggbb` into `[r, g, b]` bytes. */
export function parseHexRgb(hex) {
  const clean = validHex(hex, '#808080').slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

/** Relative luminance in `[0, 1]` to pick light vs dark casing/halo automatically. */
export function hexLuminance(hex) {
  const [r, g, b] = parseHexRgb(hex);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/** Mix two hex colors by `ratio` (`0` = a, `1` = b) into `rgb(...)`. */
export function mixHex(hexA, hexB, ratio) {
  const [ar, ag, ab] = parseHexRgb(hexA);
  const [br, bg, bb] = parseHexRgb(hexB);
  const t = Math.max(0, Math.min(1, ratio));
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const b = Math.round(ab + (bb - ab) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

/** Convert hex color to `rgba(r, g, b, alpha)`. */
export function hexAlpha(hex, alpha) {
  const [r, g, b] = parseHexRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ── Shared runtime state for the active OSM 2 style ───────────────────────
let currentStyle = null;
const listeners = new Set();

export function getOsmCustomStyle() {
  if (!currentStyle) currentStyle = loadOsmCustomStyle();
  return currentStyle;
}

export function setOsmCustomStyle(next, { storage } = {}) {
  const normalized = normalizeOsmCustomStyle(next);
  currentStyle = normalized;
  saveOsmCustomStyle(normalized, storage);
  for (const listener of [...listeners]) listener(normalized);
  return normalized;
}

export function patchOsmCustomStyle(patch, options) {
  const prev = getOsmCustomStyle();
  const nextColors = patch?.colors
    ? { ...prev.colors, ...patch.colors }
    : prev.colors;
  const preset =
    patch?.preset !== undefined
      ? patch.preset
      : patch?.colors
        ? 'custom'
        : prev.preset;
  return setOsmCustomStyle(
    { ...prev, ...patch, preset, colors: nextColors },
    options,
  );
}

export function applyOsmCustomPreset(presetId, options) {
  const prev = getOsmCustomStyle();
  const base = defaultOsmCustomStyle(presetId);
  return setOsmCustomStyle(
    {
      ...base,
      showLabels: prev.showLabels,
      showBuildings: prev.showBuildings,
      showParks: prev.showParks,
      roadDetail: prev.roadDetail,
    },
    options,
  );
}

export function resetOsmCustomStyle(options) {
  return setOsmCustomStyle(defaultOsmCustomStyle('openaq'), options);
}

export function subscribeOsmCustomStyle(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
