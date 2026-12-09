/**
 * @module server/providers/cctv/customCatalog
 * @description Optional external JSON or GeoJSON camera catalog pack
 * (`CCTV_CUSTOM_CATALOG_URL`), designed for institutional/municipal feeds
 * (e.g. Alcaldia de Cali / datos.gov.co) publishing standard camera catalogs.
 */
import { discardBody } from '../common/http.js';
import {
  extractYouTubeVideoId,
  normalizeFeedType,
  youtubeEmbedUrl,
  youtubeThumbnailUrl,
} from '../../../src/sources/cctvTypes.js';
import { normalizeCameraCategory } from '../../../src/sources/cctvFilters.js';

const CUSTOM_CATALOG_TIMEOUT_MS = 12_000;
const CUSTOM_CATALOG_MAX_BYTES = 5 * 1024 * 1024;
const CUSTOM_CATALOG_MAX_ITEMS = 1000;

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

export function extractCatalogRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.sources)) return payload.sources;
  if (Array.isArray(payload.cameras)) return payload.cameras;
  if (payload.type === 'FeatureCollection' && Array.isArray(payload.features)) {
    return payload.features
      .map((feature) => {
        if (!feature || typeof feature !== 'object') return null;
        const coords = feature.geometry?.coordinates;
        const props =
          feature.properties && typeof feature.properties === 'object'
            ? feature.properties
            : {};
        const lon = Array.isArray(coords)
          ? Number(coords[0])
          : Number(props.lon);
        const lat = Array.isArray(coords)
          ? Number(coords[1])
          : Number(props.lat);
        return {
          ...props,
          id: props.id ?? feature.id,
          lat,
          lon,
        };
      })
      .filter(Boolean);
  }
  return [];
}

export function normalizeExternalCatalogRow(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.status && String(raw.status).toLowerCase() === 'offline') return null;

  const lat = Number(raw.lat ?? raw.latitude);
  const lon = Number(raw.lon ?? raw.lng ?? raw.longitude);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  ) {
    return null;
  }

  const rawUrl = String(
    raw.url || raw.streamUrl || raw.snapshotUrl || '',
  ).trim();
  const ytId =
    extractYouTubeVideoId(raw.youtubeId || '') || extractYouTubeVideoId(rawUrl);
  const feedType = ytId
    ? 'youtube'
    : normalizeFeedType(raw.feedType || raw.type || 'image');
  const url = ytId ? youtubeThumbnailUrl(ytId) : safeHttpUrl(rawUrl);
  if (!url) return null;

  const idSeed = String(raw.id || `ext-${index + 1}`)
    .trim()
    .replace(/[^a-zA-Z0-9._:-]+/g, '-')
    .slice(0, 64);
  const id = idSeed.startsWith('extcat-') ? idSeed : `extcat-${idSeed}`;

  return {
    id,
    name: String(raw.name || raw.title || id)
      .trim()
      .slice(0, 180),
    city: String(raw.city || raw.municipality || 'Global')
      .trim()
      .slice(0, 80),
    provider: String(raw.provider || raw.operator || 'Custom Catalog')
      .trim()
      .slice(0, 80),
    category: normalizeCameraCategory(raw.category) || 'traffic',
    sourceKind: 'custom-catalog',
    feedType,
    lat,
    lon,
    headingDeg: Number.isFinite(Number(raw.headingDeg))
      ? Number(raw.headingDeg)
      : undefined,
    url,
    snapshotUrl: safeHttpUrl(raw.snapshotUrl) || (ytId ? url : ''),
    youtubeId: ytId || '',
    embedUrl: ytId ? youtubeEmbedUrl(ytId) : '',
    sourceUrl: safeHttpUrl(raw.sourceUrl) || (ytId ? rawUrl : ''),
    frameRefreshMs: Number.isFinite(Number(raw.frameRefreshMs))
      ? Number(raw.frameRefreshMs)
      : undefined,
    credit: String(raw.credit || raw.operator || '')
      .trim()
      .slice(0, 80),
    license: String(raw.license || '')
      .trim()
      .slice(0, 80),
  };
}

/**
 * Fetch and normalize an institutional JSON/GeoJSON camera catalog from
 * `CCTV_CUSTOM_CATALOG_URL` (optional bearer token via `CCTV_CUSTOM_CATALOG_TOKEN`).
 */
export async function loadCustomCatalogSources({
  catalogUrl = process.env.CCTV_CUSTOM_CATALOG_URL,
  token = process.env.CCTV_CUSTOM_CATALOG_TOKEN,
  fetchImpl = globalThis.fetch,
} = {}) {
  const safeUrl = safeHttpUrl(catalogUrl);
  if (!safeUrl || typeof fetchImpl !== 'function') return [];

  try {
    const headers = { Accept: 'application/json' };
    if (String(token || '').trim()) {
      headers.Authorization = `Bearer ${String(token).trim()}`;
    }
    const resp = await fetchImpl(safeUrl, {
      headers,
      signal: AbortSignal.timeout(CUSTOM_CATALOG_TIMEOUT_MS),
    });
    if (!resp.ok) {
      await discardBody(resp);
      console.warn(`[CCTV] Custom catalog HTTP ${resp.status}`);
      return [];
    }
    const text = await resp.text();
    if (Buffer.byteLength(text, 'utf8') > CUSTOM_CATALOG_MAX_BYTES) {
      console.warn('[CCTV] Custom catalog exceeded size limit');
      return [];
    }
    const payload = JSON.parse(text);
    const rows = extractCatalogRows(payload).slice(0, CUSTOM_CATALOG_MAX_ITEMS);
    const seen = new Set();
    const sources = [];
    for (let i = 0; i < rows.length; i++) {
      const normalized = normalizeExternalCatalogRow(rows[i], i);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      sources.push(normalized);
    }
    if (sources.length) {
      console.log(`[CCTV] Loaded custom catalog sources: ${sources.length}`);
    }
    return sources;
  } catch (error) {
    console.warn('[CCTV] Custom catalog load failed:', error?.message || error);
    return [];
  }
}
