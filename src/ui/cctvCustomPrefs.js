/**
 * @module ui/cctvCustomPrefs
 * @description LocalStorage persistence and normalizer for user-added public
 * cameras ("Mis Cámaras") merged directly into the existing CCTV layer.
 */
import {
  extractYouTubeVideoId,
  normalizeFeedType,
  youtubeEmbedUrl,
  youtubeThumbnailUrl,
} from '../sources/cctvTypes.js';
import { normalizeCameraCategory } from '../sources/cctvFilters.js';

export const CCTV_CUSTOM_CAMERAS_STORAGE_KEY = 'horus.cctvCustomCameras.v1';
export const CCTV_DISABLED_PACKS_STORAGE_KEY = 'horus.cctvDisabledPacks.v1';

const ALLOWED_CUSTOM_TYPES = new Set(['image', 'mjpeg', 'hls', 'youtube']);

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function safeHttpUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const parsed = new URL(value.trim());
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      parsed.username ||
      parsed.password
    ) {
      return '';
    }
    return parsed.href;
  } catch {
    return '';
  }
}

/** Validate and normalize a user-configured custom public camera entry. */
export function normalizeCustomCamera(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;

  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  ) {
    return null;
  }

  const rawUrl = String(raw.url || raw.customUrl || '').trim();
  const detectedYtId =
    extractYouTubeVideoId(raw.youtubeId || '') || extractYouTubeVideoId(rawUrl);

  let feedType = normalizeFeedType(raw.feedType || raw.type || '');
  if (detectedYtId && (!raw.feedType || feedType === 'youtube')) {
    feedType = 'youtube';
  }
  if (!ALLOWED_CUSTOM_TYPES.has(feedType)) feedType = 'image';

  let youtubeId = '';
  let embedUrl = '';
  let url = '';
  let sourceUrl = '';

  if (feedType === 'youtube') {
    youtubeId = detectedYtId || '';
    if (!youtubeId) return null;
    embedUrl = youtubeEmbedUrl(youtubeId);
    url = youtubeThumbnailUrl(youtubeId);
    sourceUrl =
      safeHttpUrl(rawUrl) || `https://www.youtube.com/watch?v=${youtubeId}`;
  } else {
    url = safeHttpUrl(rawUrl);
    if (!url) return null;
    sourceUrl = url;
  }

  const name =
    String(raw.name || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 96) || `Camera ${index + 1}`;
  const city =
    String(raw.city || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64) || 'Custom';
  const category = normalizeCameraCategory(raw.category) || 'custom';
  const enabled = raw.enabled !== false;

  const rawId = String(raw.id || '').trim();
  const id =
    rawId && rawId.startsWith('custom:')
      ? rawId.slice(0, 80)
      : `custom:${index + 1}-${
          name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 28) || 'cam'
        }-${Math.abs(Math.round(lat * 1000))}`;

  return {
    id,
    name,
    city,
    provider: 'My Cameras',
    category,
    sourceKind: 'custom',
    feedType,
    lat: Number(lat.toFixed(5)),
    lon: Number(lon.toFixed(5)),
    url,
    customUrl: feedType === 'youtube' ? '' : url,
    youtubeId,
    embedUrl,
    sourceUrl,
    enabled,
  };
}

export function loadCustomCameras(storage = defaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const raw = storage.getItem(CCTV_CUSTOM_CAMERAS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item, idx) => normalizeCustomCamera(item, idx))
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function saveCustomCameras(cameras, storage = defaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    const clean = (Array.isArray(cameras) ? cameras : [])
      .map((item, idx) => normalizeCustomCamera(item, idx))
      .filter(Boolean);
    if (!clean.length) {
      storage.removeItem?.(CCTV_CUSTOM_CAMERAS_STORAGE_KEY);
    } else {
      storage.setItem(CCTV_CUSTOM_CAMERAS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota/private-mode errors.
  }
}

export function loadDisabledCameraPacks(storage = defaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const raw = storage.getItem(CCTV_DISABLED_PACKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return [
      ...new Set(
        parsed
          .map((item) =>
            String(item || '')
              .trim()
              .toLowerCase(),
          )
          .filter(Boolean),
      ),
    ];
  } catch {
    return [];
  }
}

export function saveDisabledCameraPacks(packs, storage = defaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    const clean = [
      ...new Set(
        (Array.isArray(packs) ? packs : [])
          .map((item) =>
            String(item || '')
              .trim()
              .toLowerCase(),
          )
          .filter(Boolean),
      ),
    ].sort();
    if (!clean.length) {
      storage.removeItem?.(CCTV_DISABLED_PACKS_STORAGE_KEY);
    } else {
      storage.setItem(CCTV_DISABLED_PACKS_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage failures.
  }
}
