/**
 * @module sources/cctvFilters
 * @description Pure camera media-type, category, and filter helpers shared
 * between the CCTV layer (globe icons/counts), CameraList UI, and backend packs.
 */
import { isLiveStreamFeedType, normalizeFeedType } from './cctvTypes.js';

export const CCTV_CATEGORY_IDS = Object.freeze([
  'traffic',
  'scenic',
  'hazard',
  'custom',
]);

const CATEGORY_SET = new Set(CCTV_CATEGORY_IDS);
const HAZARD_HINT_RE =
  /\b(volc[aá]n|river|r[ií]o|flood|weather|meteo|sgc|tsunami|quake|wildfire)\b/i;

export const DEFAULT_CAMERA_FILTERS = Object.freeze({
  media: 'all', // 'all' | 'video' | 'image'
  provider: 'all', // 'all' | exact provider string
  category: 'all', // 'all' | CCTV_CATEGORY_IDS
  disabledPacks: Object.freeze([]), // array of pack IDs hidden by user
});

export function normalizeCameraCategory(value) {
  const raw = String(value ?? '')
    .trim()
    .toLowerCase();
  return CATEGORY_SET.has(raw) ? raw : '';
}

/**
 * Derive a semantic category for any camera without requiring edits to
 * upstream open-data packs.
 */
export function deriveCameraCategory(camera) {
  if (!camera || typeof camera !== 'object') return 'traffic';
  const explicit = normalizeCameraCategory(camera.category);
  if (explicit) return explicit;
  const sourceKind = String(camera.sourceKind || '').toLowerCase();
  const pack = String(camera.pack || '').toLowerCase();
  if (sourceKind === 'custom' || pack === 'custom') return 'custom';
  if (
    sourceKind === 'windy' ||
    pack === 'windy' ||
    normalizeFeedType(camera.feedType) === 'youtube'
  ) {
    return 'scenic';
  }
  if (
    sourceKind === 'mlit-river' ||
    HAZARD_HINT_RE.test(`${camera.name || ''} ${camera.provider || ''}`)
  ) {
    return 'hazard';
  }
  return 'traffic';
}

/** Whether a camera streams motion/video or periodic still images. */
export function cameraMediaKind(camera) {
  if (!camera || typeof camera !== 'object') return 'image';
  if (isLiveStreamFeedType(camera.feedType)) return 'video';
  if (
    typeof camera.sourceKind === 'string' &&
    camera.sourceKind.startsWith('quebec-') &&
    camera.browserMediaUrl
  ) {
    return 'video';
  }
  return 'image';
}

/** Short monospace indicator badge for camera rows: 'YT' | 'LIVE' | 'IMG'. */
export function cameraMediaBadge(camera) {
  const feedType = normalizeFeedType(camera?.feedType);
  if (feedType === 'youtube') return 'YT';
  return cameraMediaKind(camera) === 'video' ? 'LIVE' : 'IMG';
}

export function cameraPackId(camera) {
  if (!camera || typeof camera !== 'object') return 'other';
  const raw = String(camera.pack || camera.sourceKind || '')
    .trim()
    .toLowerCase();
  if (raw) return raw;
  return (
    String(camera.provider || 'other')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'other'
  );
}

export function normalizeCameraFilters(raw) {
  if (!raw || typeof raw !== 'object')
    return { ...DEFAULT_CAMERA_FILTERS, disabledPacks: [] };
  const media =
    raw.media === 'video' || raw.media === 'image' ? raw.media : 'all';
  const provider =
    typeof raw.provider === 'string' && raw.provider.trim()
      ? raw.provider.trim()
      : 'all';
  const category = normalizeCameraCategory(raw.category) || 'all';
  const disabledPacks = Array.isArray(raw.disabledPacks)
    ? [
        ...new Set(
          raw.disabledPacks
            .map((p) =>
              String(p || '')
                .trim()
                .toLowerCase(),
            )
            .filter(Boolean),
        ),
      ].sort()
    : [];
  return { media, provider, category, disabledPacks };
}

export function isDefaultCameraFilters(filters) {
  if (!filters) return true;
  return (
    (!filters.media || filters.media === 'all') &&
    (!filters.provider || filters.provider === 'all') &&
    (!filters.category || filters.category === 'all') &&
    (!Array.isArray(filters.disabledPacks) ||
      filters.disabledPacks.length === 0)
  );
}

/** Shared filter predicate used by both CameraList UI and globe culling. */
export function matchesCameraFilter(camera, filters) {
  if (!camera) return false;
  if (!filters || isDefaultCameraFilters(filters)) return true;
  if (
    Array.isArray(filters.disabledPacks) &&
    filters.disabledPacks.length > 0 &&
    filters.disabledPacks.includes(cameraPackId(camera))
  ) {
    return false;
  }
  if (filters.media && filters.media !== 'all') {
    if (cameraMediaKind(camera) !== filters.media) return false;
  }
  if (filters.provider && filters.provider !== 'all') {
    const provider = String(camera.provider || '').trim();
    if (provider !== filters.provider) return false;
  }
  if (filters.category && filters.category !== 'all') {
    if (deriveCameraCategory(camera) !== filters.category) return false;
  }
  return true;
}
