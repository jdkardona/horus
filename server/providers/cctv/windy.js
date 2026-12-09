/**
 * @module server/providers/cctv/windy
 * @description Optional Windy Webcams API v3 pack (`WINDY_WEBCAMS_API_KEY`).
 * Fetches active public webcams with priority on Colombia/LatAm plus major
 * global corridors and maps them into the standard CCTV catalog schema.
 */
import { discardBody } from '../common/http.js';

const WINDY_API_BASE = 'https://api.windy.com/webcams/api/v3/webcams';
const WINDY_FETCH_TIMEOUT_MS = 10_000;
const WINDY_PAGE_LIMIT = 50;

// Focus countries fetched when WINDY_WEBCAMS_API_KEY is configured:
// Colombia & LatAm first so Horus immediately gains regional coverage,
// plus key global corridors.
const DEFAULT_WINDY_COUNTRIES = Object.freeze([
  'CO',
  'MX',
  'AR',
  'CL',
  'PE',
  'BR',
  'EC',
  'ES',
]);

function safeHttpsUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.href
      : '';
  } catch {
    return '';
  }
}

export function normalizeWindyWebcam(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.status && String(raw.status).toLowerCase() !== 'active') return null;
  const webcamId = String(raw.webcamId ?? raw.id ?? '').trim();
  if (!webcamId) return null;
  const loc = raw.location || {};
  const lat = Number(loc.latitude ?? loc.lat);
  const lon = Number(loc.longitude ?? loc.lon);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  ) {
    return null;
  }
  const preview =
    safeHttpsUrl(raw.images?.current?.preview) ||
    safeHttpsUrl(raw.images?.daylight?.preview) ||
    safeHttpsUrl(raw.images?.current?.thumbnail);
  if (!preview) return null;

  const city = String(loc.city || loc.region || loc.country || 'Global')
    .trim()
    .slice(0, 80);
  const name = String(raw.title || `Windy ${city || webcamId}`)
    .trim()
    .slice(0, 180);
  const detailUrl = safeHttpsUrl(raw.urls?.detail);

  return {
    id: `windy-${webcamId}`,
    name,
    city,
    provider: 'Windy Webcams',
    category: 'scenic',
    sourceKind: 'windy',
    feedType: 'image',
    lat,
    lon,
    url: preview,
    snapshotUrl: preview,
    sourceUrl: detailUrl,
    frameRefreshMs: 5 * 60 * 1000,
    headingConfidence: 'low',
    license: 'Windy Webcams API v3',
    credit: 'Windy Webcams',
  };
}

/**
 * Load active public webcams from Windy Webcams API v3 when
 * `WINDY_WEBCAMS_API_KEY` is configured in the server environment.
 */
export async function loadWindySources({
  apiKey = process.env.WINDY_WEBCAMS_API_KEY,
  countries = process.env.WINDY_WEBCAMS_COUNTRIES,
  fetchImpl = globalThis.fetch,
} = {}) {
  const key = String(apiKey || '').trim();
  if (!key || typeof fetchImpl !== 'function') return [];

  const countryList = String(countries || '')
    .split(',')
    .map((c) => c.trim().toUpperCase())
    .filter((c) => /^[A-Z]{2}$/.test(c));
  const targets = countryList.length ? countryList : DEFAULT_WINDY_COUNTRIES;

  const seen = new Set();
  const sources = [];

  await Promise.allSettled(
    targets.map(async (country) => {
      const url = new URL(WINDY_API_BASE);
      url.searchParams.set('countries', country);
      url.searchParams.set('include', 'location,images,urls');
      url.searchParams.set('limit', String(WINDY_PAGE_LIMIT));
      const resp = await fetchImpl(url.href, {
        headers: {
          'x-windy-api-key': key,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(WINDY_FETCH_TIMEOUT_MS),
      });
      if (!resp.ok) {
        await discardBody(resp);
        return;
      }
      const payload = await resp.json().catch(() => null);
      const list = Array.isArray(payload?.webcams) ? payload.webcams : [];
      for (const item of list) {
        const normalized = normalizeWindyWebcam(item);
        if (!normalized || seen.has(normalized.id)) continue;
        seen.add(normalized.id);
        sources.push(normalized);
      }
    }),
  );

  if (sources.length) {
    console.log(`[CCTV] Loaded Windy Webcams sources: ${sources.length}`);
  }
  return sources;
}
