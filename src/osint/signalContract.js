/**
 * @module osint/signalContract
 * @description Canonical OSINT signal schema and query matcher shared across
 * News RSS/Social feeds, Armed Conflict Colombia, future public camera feeds,
 * and Watson (RTS + Watchlists). Pure and portable: zero DOM or Node I/O.
 */

export const SIGNAL_KINDS = Object.freeze([
  'news',
  'social',
  'conflict',
  'camera',
  'hazard',
  'movement',
  'infrastructure',
]);

export const SIGNAL_SOURCE_TYPES = Object.freeze([
  'rss',
  'social',
  'official',
  'sensor',
]);

/** Default time depth for RTS and News RSS searches: 7 days (168 hours). */
export const DEFAULT_SIGNAL_MAX_AGE_HOURS = 168;
export const DEFAULT_SIGNAL_MAX_AGE_MS =
  DEFAULT_SIGNAL_MAX_AGE_HOURS * 3_600_000;

const KIND_SET = new Set(SIGNAL_KINDS);
const SOURCE_TYPE_SET = new Set(SIGNAL_SOURCE_TYPES);

/** Strip accents and collapse whitespace for accent-insensitive Spanish search. */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeHttpUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password
    )
      return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function clampSeverity(value) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num)) return 2;
  return Math.max(1, Math.min(5, num));
}

function sanitizeTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const tag = cleanText(String(item ?? ''), 40);
    if (!tag) continue;
    const key = normalizeSearchText(tag);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= 12) break;
  }
  return out;
}

/**
 * Normalize an arbitrary record into a canonical `OsintSignal`, or return null
 * if mandatory fields (`id`, `layerId`, `title`) are missing.
 */
export function normalizeSignal(raw, { nowMs = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const id = cleanText(String(raw.id ?? ''), 160);
  const layerId = cleanText(String(raw.layerId ?? ''), 48);
  const title = cleanText(String(raw.title ?? ''), 280);
  if (!id || !layerId || !title) return null;

  const summary = cleanText(String(raw.summary ?? ''), 600);
  const source = cleanText(String(raw.source ?? layerId), 80) || layerId;
  const sourceType = SOURCE_TYPE_SET.has(raw.sourceType)
    ? raw.sourceType
    : 'rss';
  const kind = KIND_SET.has(raw.kind) ? raw.kind : 'news';
  const region = cleanText(String(raw.region ?? ''), 120) || null;
  const tags = sanitizeTags(raw.tags);

  const rawLat = raw.lat == null ? NaN : Number(raw.lat);
  const rawLon = raw.lon == null ? NaN : Number(raw.lon);
  const hasCoords =
    Number.isFinite(rawLat) &&
    Number.isFinite(rawLon) &&
    Math.abs(rawLat) <= 90 &&
    Math.abs(rawLon) <= 180;

  let timestamp = Number(raw.timestamp);
  if (!Number.isFinite(timestamp) && raw.publishedAt) {
    timestamp = Date.parse(raw.publishedAt);
  }
  if (!Number.isFinite(timestamp) || timestamp <= 0) timestamp = nowMs;
  const publishedAt = new Date(timestamp).toISOString();

  const text = normalizeSearchText(
    [title, summary, source, region, ...tags].filter(Boolean).join(' '),
  );

  return {
    id,
    layerId,
    source,
    sourceType,
    kind,
    title,
    summary,
    text,
    lat: hasCoords ? Number(rawLat.toFixed(5)) : null,
    lon: hasCoords ? Number(rawLon.toFixed(5)) : null,
    region,
    publishedAt,
    timestamp,
    severity: clampSeverity(raw.severity),
    tags,
    url: safeHttpUrl(raw.url),
    imageUrl: safeHttpUrl(raw.imageUrl),
  };
}

/** Haversine distance in kilometres between two WGS-84 points. */
export function signalDistanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Evaluate whether a normalized `OsintSignal` satisfies a search / Watchlist
 * filter (keywords, time depth, optional geographic radius, kinds, severity).
 */
export function matchesSignalQuery(
  signal,
  {
    query = '',
    excludeTerms = [],
    maxAgeMs = DEFAULT_SIGNAL_MAX_AGE_MS,
    nowMs = Date.now(),
    center = null,
    radiusKm = null,
    kinds = null,
    minSeverity = 1,
    severities = null,
  } = {},
) {
  if (!signal) return false;
  if (Number.isFinite(minSeverity) && signal.severity < minSeverity)
    return false;
  if (Array.isArray(severities) && severities.length > 0) {
    const level = signal.severity <= 2 ? 2 : signal.severity;
    if (!severities.includes(signal.severity) && !severities.includes(level))
      return false;
  }
  if (Array.isArray(kinds) && kinds.length > 0 && !kinds.includes(signal.kind))
    return false;
  if (Number.isFinite(maxAgeMs) && maxAgeMs > 0) {
    if (nowMs - signal.timestamp > maxAgeMs) return false;
  }
  if (
    center &&
    Number.isFinite(center.lat) &&
    Number.isFinite(center.lon) &&
    Number.isFinite(radiusKm) &&
    radiusKm > 0
  ) {
    if (signal.lat === null || signal.lon === null) return false;
    if (
      signalDistanceKm(center.lat, center.lon, signal.lat, signal.lon) >
      radiusKm
    )
      return false;
  }
  const haystack =
    signal.text || normalizeSearchText(`${signal.title} ${signal.summary}`);
  if (Array.isArray(excludeTerms) && excludeTerms.length > 0) {
    for (const rawTerm of excludeTerms) {
      const term = normalizeSearchText(rawTerm);
      if (term && haystack.includes(term)) return false;
    }
  }
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery) {
    const terms = normalizedQuery.split(' ').filter(Boolean);
    if (!terms.every((term) => haystack.includes(term))) return false;
  }
  return true;
}

/** Sort signals newest-first, breaking ties by higher severity then id. */
export function sortSignalsNewestFirst(signals) {
  return [...signals].sort(
    (a, b) =>
      b.timestamp - a.timestamp ||
      b.severity - a.severity ||
      a.id.localeCompare(b.id),
  );
}

/** Adapt an Armed Conflict Colombia (`ucdp-colombia`) record into an `OsintSignal`. */
export function signalFromConflictEvent(event) {
  if (!event || typeof event !== 'object') return null;
  const deaths = Number(event.deaths ?? event.best ?? 0);
  const severity = deaths >= 10 ? 5 : deaths >= 4 ? 4 : deaths >= 1 ? 3 : 2;
  const region = [event.municipality, event.department]
    .filter(Boolean)
    .join(', ');
  return normalizeSignal({
    id: `ucdp-colombia:${event.id ?? `${event.date}-${event.municipality}`}`,
    layerId: 'ucdp-colombia',
    source: event.sourceLabel || event.source || 'Conflicto Armado Colombia',
    sourceType: 'official',
    kind: 'conflict',
    title: event.title || event.typeLabel || region || 'Evento de conflicto',
    summary: event.summary || event.dyadName || '',
    lat: event.lat,
    lon: event.lon,
    region: region || null,
    publishedAt: event.date || event.dateStart,
    severity,
    tags: [event.typeLabel, event.department, event.source].filter(Boolean),
    url: event.url || null,
  });
}

/** Adapt a CCTV camera record into a canonical `OsintSignal` for Watson RTS/Watchlists. */
export function signalFromCamera(camera, { nowMs = Date.now() } = {}) {
  if (!camera || typeof camera !== 'object') return null;
  const id = cleanText(String(camera.id ?? ''), 120);
  const title = cleanText(String(camera.name ?? id), 200);
  if (!id || !title) return null;
  const feedType = cleanText(String(camera.feedType ?? 'image'), 24) || 'image';
  const category = cleanText(String(camera.category ?? ''), 24);
  const provider = cleanText(String(camera.provider ?? 'CCTV'), 80) || 'CCTV';
  const region = cleanText(String(camera.city ?? ''), 120) || null;
  return normalizeSignal(
    {
      id: `cctv:${id}`,
      layerId: 'cctv',
      source: provider,
      sourceType: 'sensor',
      kind: 'camera',
      title,
      summary: [region, provider, feedType.toUpperCase()]
        .filter(Boolean)
        .join(' · '),
      lat: camera.lat,
      lon: camera.lon,
      region,
      timestamp: nowMs,
      severity: 2,
      tags: [category, feedType, provider, region].filter(Boolean),
      url: camera.sourceUrl || camera.embedUrl || null,
    },
    { nowMs },
  );
}
