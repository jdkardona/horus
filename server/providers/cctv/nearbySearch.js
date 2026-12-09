/**
 * @module server/providers/cctv/nearbySearch
 * @description On-demand geographic camera search around a map coordinate
 * (`/api/cctv/nearby?lat=...&lon=...&radiusKm=...`) querying Windy Webcams API
 * v3 (`WINDY_WEBCAMS_API_KEY`) and YouTube Data API v3 (`YOUTUBE_API_KEY`),
 * with explicit provider diagnostics and city-name fallback for YouTube Live.
 */
import { discardBody } from '../common/http.js';
import { normalizeWindyWebcam } from './windy.js';
import {
  extractYouTubeVideoId,
  youtubeEmbedUrl,
  youtubeThumbnailUrl,
} from '../../../src/sources/cctvTypes.js';

const WINDY_API_BASE = 'https://api.windy.com/webcams/api/v3/webcams';
const YOUTUBE_SEARCH_BASE = 'https://www.googleapis.com/youtube/v3/search';
const YOUTUBE_VIDEOS_BASE = 'https://www.googleapis.com/youtube/v3/videos';
const NEARBY_TIMEOUT_MS = 10_000;
const NEARBY_CACHE_TTL_MS = 5 * 60_000;
const NEARBY_MAX_RADIUS_KM = 250;

const nearbyCache = new Map();

// Fast offline fallback anchors so YouTube Live city queries work immediately
// across Colombia & major LatAm/world hubs without extra network hops.
const REGIONAL_ANCHORS = Object.freeze([
  { name: 'Cali Colombia', lat: 3.4516, lon: -76.532 },
  { name: 'Bogota Colombia', lat: 4.711, lon: -74.0721 },
  { name: 'Medellin Colombia', lat: 6.2442, lon: -75.5812 },
  { name: 'Cartagena Colombia', lat: 10.391, lon: -75.4794 },
  { name: 'Barranquilla Colombia', lat: 10.9685, lon: -74.7813 },
  { name: 'Santa Marta Colombia', lat: 11.2408, lon: -74.199 },
  { name: 'Bucaramanga Colombia', lat: 7.1193, lon: -73.1227 },
  { name: 'Manizales Colombia', lat: 5.0703, lon: -75.5138 },
  { name: 'Pereira Colombia', lat: 4.8133, lon: -75.6961 },
  { name: 'Popayan Colombia', lat: 2.4448, lon: -76.6147 },
  { name: 'Pasto Colombia', lat: 1.2136, lon: -77.2811 },
  { name: 'San Andres Colombia', lat: 12.5847, lon: -81.7006 },
  { name: 'Cucuta Colombia', lat: 7.8939, lon: -72.5078 },
  { name: 'Ibague Colombia', lat: 4.4389, lon: -75.2322 },
  { name: 'Villavicencio Colombia', lat: 4.142, lon: -73.6266 },
  { name: 'Montería Colombia', lat: 8.7479, lon: -75.8814 },
  { name: 'Neiva Colombia', lat: 2.9273, lon: -75.2819 },
  { name: 'Armenia Colombia', lat: 4.5339, lon: -75.6811 },
  { name: 'Buenaventura Colombia', lat: 3.8801, lon: -77.0312 },
  { name: 'Quito Ecuador', lat: -0.1807, lon: -78.4678 },
  { name: 'Lima Peru', lat: -12.0464, lon: -77.0428 },
  { name: 'Panama City', lat: 8.9824, lon: -79.5199 },
  { name: 'Ciudad de Mexico', lat: 19.4326, lon: -99.1332 },
  { name: 'Madrid', lat: 40.4168, lon: -3.7038 },
  { name: 'Miami', lat: 25.7617, lon: -80.1918 },
  { name: 'New York', lat: 40.7128, lon: -74.006 },
]);

function approxDistKm(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function nearestRegionalPlace(lat, lon, maxKm = 250) {
  let best = null;
  let bestDist = Infinity;
  for (const anchor of REGIONAL_ANCHORS) {
    const d = approxDistKm(lat, lon, anchor.lat, anchor.lon);
    if (d < bestDist) {
      bestDist = d;
      best = anchor;
    }
  }
  return best && bestDist <= maxKm ? best.name : '';
}

function clampNearbyParams(latRaw, lonRaw, radiusRaw) {
  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180
  ) {
    return null;
  }
  const radius = Number(radiusRaw);
  const radiusKm = Number.isFinite(radius)
    ? Math.max(10, Math.min(NEARBY_MAX_RADIUS_KM, Math.round(radius)))
    : 100;
  return { lat, lon, radiusKm };
}

async function readApiError(resp, providerLabel) {
  let detail = '';
  try {
    const data = await resp.json();
    detail =
      data?.error?.message ||
      data?.message ||
      (typeof data?.error === 'string' ? data.error : '');
  } catch {
    await discardBody(resp);
  }
  const clean = String(detail || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  return clean
    ? `${providerLabel} HTTP ${resp.status}: ${clean}`
    : `${providerLabel} HTTP ${resp.status}`;
}

export async function searchWindyNearby(
  { lat, lon, radiusKm },
  {
    apiKey = process.env.WINDY_WEBCAMS_API_KEY,
    fetchImpl = globalThis.fetch,
  } = {},
) {
  const key = String(apiKey || '').trim();
  if (!key || typeof fetchImpl !== 'function') {
    return { cameras: [], error: '' };
  }
  const url = new URL(WINDY_API_BASE);
  url.searchParams.set(
    'nearby',
    `${lat.toFixed(4)},${lon.toFixed(4)},${radiusKm}`,
  );
  url.searchParams.set('include', 'location,images,urls');
  url.searchParams.set('limit', '50');
  const resp = await fetchImpl(url.href, {
    headers: {
      'x-windy-api-key': key,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(NEARBY_TIMEOUT_MS),
  });
  if (!resp.ok) {
    return { cameras: [], error: await readApiError(resp, 'Windy') };
  }
  const payload = await resp.json().catch(() => null);
  const list = Array.isArray(payload?.webcams) ? payload.webcams : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    const normalized = normalizeWindyWebcam(item);
    if (!normalized || seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    out.push(normalized);
  }
  return { cameras: out, error: '' };
}

const YOUTUBE_WEBCAM_GEO_QUERY =
  'webcam|"live cam"|camara|cctv|traffic|beach|skyline|port|airport|volcano|weather';

// YouTube video categories that almost never belong to real live physical webcams.
const YT_HARD_REJECT_CATEGORIES = new Set(['20']); // 20 = Gaming
const YT_SOFT_REJECT_CATEGORIES = new Set([
  '1', // Film & Animation
  '10', // Music
  '17', // Sports
  '23', // Comedy
  '24', // Entertainment
  '26', // Howto & Style
  '27', // Education
]);

const YT_NOISE_RE =
  /\b(gaming|gameplay|gamer|ps5|xbox|nintendo|fortnite|minecraft|gta\s?v?|valorant|roblox|warzone|call of duty|fifa|esports|twitch|speedrun|lofi|lo-fi|radio|dj\s?set|music\s?live|relaxing\s?music|sleep\s?music|study\s?music|meditation|ambient\s?music|karaoke|concert|podcast|reaction|unboxing|mukbang|asmr|tarot|horoscopo|horóscopo|sermon|sermón|misa\s+en\s+vivo|culto\s+en\s+vivo|church\s+live|bingo|casino|slots|poker|trading\s+live|forex|crypto\s+signals|noticias\s+en\s+vivo|noticiero|breaking\s+news|news\s+live|drone\s+(footage|tour|video|flight|view)|4k\s+drone|aerial\s+(tour|footage|video)|walking\s+tour|driving\s+tour|virtual\s+tour|compilation|screensaver|timelapse|time-lapse|pre-?recorded|retransmisi[oó]n|replay)\b/i;

const YT_STRONG_WEBCAM_RE =
  /\b(web\s?cams?|live\s?cams?|c[aá]maras?\s*(en\s+vivo|web|live|p[uú]blica)|cctv|ptz|earthcam|skyline\s?webcams?|traffic\s?cam|road\s?cam|highway\s?cam|beach\s?cam|surf\s?cam|port\s?cam|harbor\s?cam|harbour\s?cam|airport\s?cam|runway\s?cam|volcano\s?cam|weather\s?cam|street\s?cam|boardwalk\s?cam|pier\s?cam|marina\s?cam|plaza\s?cam|rail\s?cam|train\s?cam|nest\s?cam|bird\s?cam|wildlife\s?cam|cam\s?#?\d+)\b/i;

const YT_VIEWPOINT_SIGNAL_RE =
  /\b(cams?|webcams?|skyline|downtown|beach|bay|harbor|harbour|port|marina|pier|airport|runway|traffic|highway|freeway|interstate|bridge|plaza|square|volcano|volc[aá]n|weather|surf|boardwalk|street|avenue|boulevard|station|rail|train|canal|river|r[ií]o|mountain|cerro|mirador|panor[aá]mic[ao]|vista\s+en\s+vivo|live\s+view)\b/i;

const YT_TRAFFIC_RE =
  /\b(traffic|highway|freeway|interstate|road\s?cam|street\s?cam|bridge|avenue|tr[aá]fico|v[ií]a|autopista)\b/i;

const YT_HAZARD_RE =
  /\b(volcano|volc[aá]n|weather|storm|hurricane|river|r[ií]o|flood|quake|seismo|wildfire|alert)\b/i;

function decodeHtmlEntities(raw) {
  return String(raw || '')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Filter out non-webcam YouTube livestreams (gaming, music/lofi, podcasts,
 * church/news broadcasts, and pre-recorded 4K drone tours/loops).
 */
export function isLikelyLiveWebcam(videoDetails, fallbackSnippet = null) {
  const live = videoDetails?.liveStreamingDetails;
  if (live) {
    if (live.actualEndTime) return false;
    if (!live.actualStartTime && live.scheduledStartTime) return false;
  }

  const snippet = videoDetails?.snippet || fallbackSnippet || {};
  const title = decodeHtmlEntities(
    snippet.title || fallbackSnippet?.title || '',
  );
  const channel = decodeHtmlEntities(
    snippet.channelTitle || fallbackSnippet?.channelTitle || '',
  );
  const desc = decodeHtmlEntities(snippet.description || '').slice(0, 320);
  const categoryId = String(snippet.categoryId || '').trim();
  const titleAndChannel = `${title} ${channel}`.trim();

  if (!titleAndChannel) return false;
  if (YT_HARD_REJECT_CATEGORIES.has(categoryId)) return false;
  if (YT_NOISE_RE.test(titleAndChannel)) return false;

  const hasStrongWebcam =
    YT_STRONG_WEBCAM_RE.test(titleAndChannel) || YT_STRONG_WEBCAM_RE.test(desc);

  if (YT_SOFT_REJECT_CATEGORIES.has(categoryId) && !hasStrongWebcam) {
    return false;
  }

  if (hasStrongWebcam) return true;
  return YT_VIEWPOINT_SIGNAL_RE.test(titleAndChannel);
}

function classifyYouTubeCamCategory(title) {
  if (YT_HAZARD_RE.test(title)) return 'hazard';
  if (YT_TRAFFIC_RE.test(title)) return 'traffic';
  return 'scenic';
}

async function runYouTubeSearchQuery(params, key, fetchImpl) {
  const searchUrl = new URL(YOUTUBE_SEARCH_BASE);
  searchUrl.searchParams.set('part', 'snippet');
  searchUrl.searchParams.set('type', 'video');
  searchUrl.searchParams.set('eventType', 'live');
  searchUrl.searchParams.set('maxResults', '20');
  searchUrl.searchParams.set('key', key);
  for (const [k, v] of Object.entries(params)) {
    if (v) searchUrl.searchParams.set(k, v);
  }
  const resp = await fetchImpl(searchUrl.href, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(NEARBY_TIMEOUT_MS),
  });
  if (!resp.ok) {
    return { items: [], error: await readApiError(resp, 'YouTube') };
  }
  const payload = await resp.json().catch(() => null);
  return {
    items: Array.isArray(payload?.items) ? payload.items : [],
    error: '',
  };
}

export async function searchYouTubeLiveNearby(
  { lat, lon, radiusKm, placeHint = '' },
  { apiKey = process.env.YOUTUBE_API_KEY, fetchImpl = globalThis.fetch } = {},
) {
  const key = String(apiKey || '').trim();
  if (!key || typeof fetchImpl !== 'function') {
    return { cameras: [], error: '', mode: 'none' };
  }

  // 1) Try geo-tagged YouTube Live webcams around (lat, lon).
  let mode = 'geo';
  let { items, error } = await runYouTubeSearchQuery(
    {
      q: YOUTUBE_WEBCAM_GEO_QUERY,
      location: `${lat.toFixed(4)},${lon.toFixed(4)}`,
      locationRadius: `${radiusKm}km`,
    },
    key,
    fetchImpl,
  );
  if (error) return { cameras: [], error, mode };

  // 2) Most YouTube Live webcams omit GPS coordinates — fall back to a
  //    city/region live-cam query when the geo query returns 0 hits.
  const place =
    String(placeHint || '').trim() ||
    nearestRegionalPlace(lat, lon, Math.max(radiusKm, 250));
  if (!items.length && place) {
    mode = 'city';
    const fallback = await runYouTubeSearchQuery(
      {
        q: `${place} webcam|"live cam"|"camara en vivo"|traffic|beach|skyline`,
      },
      key,
      fetchImpl,
    );
    if (fallback.error) return { cameras: [], error: fallback.error, mode };
    items = fallback.items;
  }

  const videoIds = items
    .map((item) => extractYouTubeVideoId(item?.id?.videoId || ''))
    .filter(Boolean);
  if (!videoIds.length) return { cameras: [], error: '', mode };

  // Resolve exact recording coordinates, categoryId, and live status in one batch call.
  const detailsById = new Map();
  try {
    const detailsUrl = new URL(YOUTUBE_VIDEOS_BASE);
    detailsUrl.searchParams.set(
      'part',
      'snippet,recordingDetails,liveStreamingDetails',
    );
    detailsUrl.searchParams.set('id', videoIds.join(','));
    detailsUrl.searchParams.set('key', key);
    const detailsResp = await fetchImpl(detailsUrl.href, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(NEARBY_TIMEOUT_MS),
    });
    if (detailsResp.ok) {
      const detailsPayload = await detailsResp.json().catch(() => null);
      const vids = Array.isArray(detailsPayload?.items)
        ? detailsPayload.items
        : [];
      for (const vid of vids) {
        detailsById.set(String(vid.id), vid);
      }
    } else {
      await discardBody(detailsResp);
    }
  } catch {
    // Fall back to search snippet and search center below.
  }

  const out = [];
  const seen = new Set();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const videoId = extractYouTubeVideoId(item?.id?.videoId || '');
    if (!videoId || seen.has(videoId)) continue;
    seen.add(videoId);
    const details = detailsById.get(videoId) || null;
    if (!isLikelyLiveWebcam(details, item?.snippet)) continue;

    const loc = details?.recordingDetails?.location;
    const vLat = Number(loc?.latitude);
    const vLon = Number(loc?.longitude);
    const hasCoords = Number.isFinite(vLat) && Number.isFinite(vLon);
    const locDesc = String(
      details?.recordingDetails?.locationDescription || '',
    ).trim();

    const idx = out.length;
    const angle = (idx * 2.39996) % (2 * Math.PI);
    const jitter = hasCoords ? 0 : 0.012 * Math.sqrt(idx + 1);
    const camLat = hasCoords
      ? vLat
      : Number((lat + Math.sin(angle) * jitter).toFixed(5));
    const camLon = hasCoords
      ? vLon
      : Number((lon + Math.cos(angle) * jitter).toFixed(5));
    const title = decodeHtmlEntities(
      details?.snippet?.title ||
        item?.snippet?.title ||
        `YouTube Live ${videoId}`,
    ).slice(0, 180);
    const channel = decodeHtmlEntities(
      details?.snippet?.channelTitle ||
        item?.snippet?.channelTitle ||
        'YouTube Live',
    ).slice(0, 80);

    out.push({
      id: `ytlive-${videoId}`,
      name: title,
      city: locDesc || place || channel,
      provider: 'YouTube Live',
      category: classifyYouTubeCamCategory(title),
      sourceKind: 'youtube-live',
      feedType: 'youtube',
      lat: camLat,
      lon: camLon,
      url: youtubeThumbnailUrl(videoId),
      snapshotUrl: youtubeThumbnailUrl(videoId),
      youtubeId: videoId,
      embedUrl: youtubeEmbedUrl(videoId),
      sourceUrl: `https://www.youtube.com/watch?v=${videoId}`,
      credit: channel,
      license: 'YouTube Data API v3',
    });
  }
  return { cameras: out, error: '', mode };
}

/**
 * Search nearby public cameras (Windy + YouTube Live) around `(lat, lon)`
 * within `radiusKm`, with short in-memory caching per cell and clear provider errors.
 */
export async function searchNearbyPublicCameras(
  { lat, lon, radiusKm, placeHint = '' },
  {
    windyApiKey = process.env.WINDY_WEBCAMS_API_KEY,
    youtubeApiKey = process.env.YOUTUBE_API_KEY,
    fetchImpl = globalThis.fetch,
    nowMs = Date.now(),
    bypassCache = false,
  } = {},
) {
  const params = clampNearbyParams(lat, lon, radiusKm);
  if (!params) {
    return {
      ok: false,
      error: 'Invalid coordinates',
      cameras: [],
      configured: { windy: false, youtube: false },
      counts: { windy: 0, youtube: 0 },
      errors: {},
    };
  }
  const hasWindy = Boolean(String(windyApiKey || '').trim());
  const hasYouTube = Boolean(String(youtubeApiKey || '').trim());
  if (!hasWindy && !hasYouTube) {
    return {
      ok: true,
      cameras: [],
      configured: { windy: false, youtube: false },
      counts: { windy: 0, youtube: 0 },
      errors: {},
    };
  }

  const cacheKey = `${params.lat.toFixed(2)}:${params.lon.toFixed(2)}:${params.radiusKm}:${hasWindy ? 1 : 0}:${hasYouTube ? 1 : 0}`;
  if (!bypassCache) {
    const cached = nearbyCache.get(cacheKey);
    if (cached && nowMs - cached.at < NEARBY_CACHE_TTL_MS) {
      return cached.result;
    }
  }

  const [windyRes, ytRes] = await Promise.allSettled([
    hasWindy
      ? searchWindyNearby(params, { apiKey: windyApiKey, fetchImpl })
      : Promise.resolve({ cameras: [], error: '' }),
    hasYouTube
      ? searchYouTubeLiveNearby(
          { ...params, placeHint },
          { apiKey: youtubeApiKey, fetchImpl },
        )
      : Promise.resolve({ cameras: [], error: '', mode: 'none' }),
  ]);

  const windyOut =
    windyRes.status === 'fulfilled'
      ? windyRes.value
      : { cameras: [], error: windyRes.reason?.message || 'Windy error' };
  const ytOut =
    ytRes.status === 'fulfilled'
      ? ytRes.value
      : { cameras: [], error: ytRes.reason?.message || 'YouTube error' };

  const errors = {};
  if (windyOut.error) errors.windy = windyOut.error;
  if (ytOut.error) errors.youtube = ytOut.error;

  const cameras = [...windyOut.cameras, ...ytOut.cameras];

  const result = {
    ok: true,
    cameras,
    configured: { windy: hasWindy, youtube: hasYouTube },
    counts: { windy: windyOut.cameras.length, youtube: ytOut.cameras.length },
    errors,
  };

  // Only cache clean responses (never cache transient API key / quota errors).
  if (!errors.windy && !errors.youtube) {
    nearbyCache.set(cacheKey, { at: nowMs, result });
    if (nearbyCache.size > 80) {
      const oldestKey = nearbyCache.keys().next().value;
      if (oldestKey) nearbyCache.delete(oldestKey);
    }
  }
  return result;
}
