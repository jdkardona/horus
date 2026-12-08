/**
 * @module osint/newsRssCatalog
 * @description Default RSS and open social feed catalog plus feed-definition
 * normalizers shared between the News RSS UI and server proxy.
 */

export const NEWS_RSS_FEED_TYPES = Object.freeze([
  'rss',
  'google-news',
  'bluesky',
  'x',
]);

export const DEFAULT_NEWS_RSS_FEEDS = Object.freeze([
  Object.freeze({
    id: 'infobae-colombia',
    name: 'Infobae Colombia',
    type: 'rss',
    url: 'https://www.infobae.com/arc/outboundfeeds/rss/category/colombia/',
    enabled: true,
    builtin: true,
  }),
  Object.freeze({
    id: 'el-tiempo-colombia',
    name: 'El Tiempo · Colombia',
    type: 'rss',
    url: 'https://www.eltiempo.com/rss/colombia.xml',
    enabled: true,
    builtin: true,
  }),
  Object.freeze({
    id: 'el-espectador-judicial',
    name: 'El Espectador · Judicial',
    type: 'google-news',
    query: 'site:elespectador.com judicial OR colombia',
    url: 'https://news.google.com/rss/search?q=site%3Aelespectador.com+judicial+OR+colombia+when%3A7d&hl=es-419&gl=CO&ceid=CO:es-419',
    enabled: true,
    builtin: true,
  }),
  Object.freeze({
    id: 'bbc-mundo-latam',
    name: 'BBC Mundo · LatAm',
    type: 'rss',
    url: 'https://feeds.bbci.co.uk/mundo/america_latina/rss.xml',
    enabled: true,
    builtin: true,
  }),
  Object.freeze({
    id: 'gnews-seguridad-co',
    name: 'Google News · Seguridad Colombia',
    type: 'google-news',
    query: 'Colombia seguridad OR orden publico OR fuerza publica',
    url: 'https://news.google.com/rss/search?q=Colombia+seguridad+OR+orden+publico+OR+fuerza+publica+when:7d&hl=es-419&gl=CO&ceid=CO:es-419',
    enabled: true,
    builtin: true,
  }),
]);

const FEED_TYPE_SET = new Set(NEWS_RSS_FEED_TYPES);
const HANDLE_RE = /^@?([a-z0-9][a-z0-9._-]{0,62})$/i;

/** Map maxAgeHours to Google News's `when:` window token. */
function googleNewsWhenToken(maxAgeHours) {
  const hours = Number(maxAgeHours);
  if (!Number.isFinite(hours) || hours <= 0) return '7d';
  if (hours <= 24) return '1d';
  if (hours <= 72) return '3d';
  if (hours <= 168) return '7d';
  return '30d';
}

/** Build an official Google News RSS URL for a topic query (Colombian Spanish). */
export function buildGoogleNewsRssUrl(query, { maxAgeHours = 168 } = {}) {
  const clean = String(query ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
  if (!clean) return null;
  const q = /\bwhen:\d+[hd]\b/i.test(clean)
    ? clean
    : `${clean} when:${googleNewsWhenToken(maxAgeHours)}`;
  return `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=es-419&gl=CO&ceid=CO:es-419`;
}

/** Normalize a Bluesky handle or profile URL to its native official public RSS URL. */
export function resolveBlueskyRssUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  let handle = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      const parsed = new URL(raw);
      if (
        parsed.hostname !== 'bsky.app' &&
        !parsed.hostname.endsWith('.bsky.app')
      )
        return null;
      const match = parsed.pathname.match(/^\/profile\/([^/]+)/i);
      if (!match) return null;
      handle = match[1];
    }
  } catch {
    return null;
  }
  handle = handle.replace(/^@/, '').trim().toLowerCase();
  if (!handle || !HANDLE_RE.test(handle)) return null;
  if (!handle.includes('.')) handle = `${handle}.bsky.social`;
  return {
    handle,
    url: `https://bsky.app/profile/${encodeURIComponent(handle)}/rss`,
  };
}

/** Normalize an X (Twitter) username from `@user` or `https://x.com/user`. */
export function resolveXHandle(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  let handle = raw;
  try {
    if (/^https?:\/\//i.test(raw)) {
      const parsed = new URL(raw);
      if (
        !['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(
          parsed.hostname.toLowerCase(),
        )
      )
        return null;
      const first = parsed.pathname.split('/').filter(Boolean)[0];
      if (!first) return null;
      handle = first;
    }
  } catch {
    return null;
  }
  handle = handle.replace(/^@/, '').trim();
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) return null;
  return handle;
}

/** Validate and normalize a user or default feed descriptor. */
export function normalizeNewsRssFeed(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const type = FEED_TYPE_SET.has(raw.type) ? raw.type : 'rss';
  const enabled = raw.enabled !== false;
  const builtin = raw.builtin === true;
  let url = typeof raw.url === 'string' ? raw.url.trim() : '';
  let handle = typeof raw.handle === 'string' ? raw.handle.trim() : '';
  let query = typeof raw.query === 'string' ? raw.query.trim() : '';
  let name =
    typeof raw.name === 'string'
      ? raw.name.replace(/\s+/g, ' ').trim().slice(0, 64)
      : '';

  if (type === 'bluesky') {
    const resolved = resolveBlueskyRssUrl(handle || url);
    if (!resolved) return null;
    handle = resolved.handle;
    url = resolved.url;
    if (!name) name = `@${handle}`;
  } else if (type === 'google-news') {
    if (query) {
      url = buildGoogleNewsRssUrl(query) || url;
    }
    if (!url) return null;
    if (!name) name = query ? `Google News · ${query}` : 'Google News';
  } else if (type === 'x') {
    const resolved = resolveXHandle(handle || url);
    if (!resolved) return null;
    handle = resolved;
    url = `https://x.com/${handle}`;
    if (!name) name = `X · @${handle}`;
  } else {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        return null;
      url = parsed.href;
      if (!name) name = parsed.hostname.replace(/^www\./i, '');
    } catch {
      return null;
    }
  }

  const baseId =
    typeof raw.id === 'string' &&
    /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(raw.id.trim())
      ? raw.id.trim()
      : `${type}-${index + 1}-${
          name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 28) || 'feed'
        }`;

  return {
    id: baseId,
    name: name.slice(0, 64),
    type,
    url,
    ...(handle ? { handle } : {}),
    ...(query ? { query } : {}),
    enabled,
    builtin,
  };
}

export function defaultNewsRssFeeds() {
  return DEFAULT_NEWS_RSS_FEEDS.map((feed) => ({ ...feed }));
}
