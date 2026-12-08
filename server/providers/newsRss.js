/**
 * @module server/providers/newsRss
 * @description Local server endpoints for customizable RSS, Bluesky, Google
 * News, and optional X API v2 feeds (`/api/news-rss/feeds`, `/api/news-rss/fetch`).
 * Normalizes every entry into Horus's canonical `OsintSignal` contract with
 * offline Colombia DIVIPOLA geocoding, caching, deduplication, and SSRF guards.
 */

import { readResponseTextCapped } from './common/http.js';
import { readRequestBody } from './common/request.js';
import { sameSiteGated } from './common/same-site.js';
import {
  buildGoogleNewsRssUrl,
  defaultNewsRssFeeds,
  normalizeNewsRssFeed,
} from '../../src/osint/newsRssCatalog.js';
import {
  DEFAULT_SIGNAL_MAX_AGE_HOURS,
  matchesSignalQuery,
  normalizeSearchText,
  normalizeSignal,
  sortSignalsNewestFirst,
} from '../../src/osint/signalContract.js';
import { createNewsRssGeocoder } from './newsRssGeocoder.js';
import {
  extractArticlePreview,
  isSafePublicFeedUrl,
  parseRssOrAtom,
  scoreHeadlineSeverity,
} from './newsRssParser.js';

const CACHE_TTL_MS = 5 * 60_000;
const ARTICLE_CACHE_TTL_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_ARTICLE_BYTES = 1.5 * 1024 * 1024;
const MAX_FEEDS_PER_REQUEST = 25;
const MAX_ITEMS_PER_FEED = 35;
const MAX_TOTAL_SIGNALS = 250;
const CONCURRENCY = 4;

const USER_AGENT =
  'Horus-OSINT/1.0 (+https://github.com/jdkardona/horus; RSS reader)';

function sendJson(res, status, payload) {
  if (res.destroyed) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

function dedupeKey(signal) {
  if (signal.url) {
    try {
      const parsed = new URL(signal.url);
      return `${parsed.hostname}${parsed.pathname}`.toLowerCase();
    } catch {
      // fall back to title
    }
  }
  return normalizeSearchText(signal.title).slice(0, 90);
}

async function fetchXFeed(feed, { bearerToken, fetchImpl, nowMs, geocoder }) {
  if (!bearerToken) {
    return {
      signals: [],
      status: {
        id: feed.id,
        name: feed.name,
        type: feed.type,
        ok: false,
        count: 0,
        error: 'missing_x_token',
      },
    };
  }
  const headers = {
    Authorization: `Bearer ${bearerToken}`,
    Accept: 'application/json',
  };
  const userResp = await fetchImpl(
    `https://api.x.com/2/users/by/username/${encodeURIComponent(feed.handle)}`,
    { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
  );
  if (!userResp.ok) {
    return {
      signals: [],
      status: {
        id: feed.id,
        name: feed.name,
        type: feed.type,
        ok: false,
        count: 0,
        error: `X API ${userResp.status}`,
      },
    };
  }
  const userJson = JSON.parse(
    await readResponseTextCapped(userResp, 64 * 1024),
  );
  const userId = userJson?.data?.id;
  if (!userId) {
    return {
      signals: [],
      status: {
        id: feed.id,
        name: feed.name,
        type: feed.type,
        ok: false,
        count: 0,
        error: 'X user not found',
      },
    };
  }
  const tweetsResp = await fetchImpl(
    `https://api.x.com/2/users/${encodeURIComponent(userId)}/tweets?max_results=20&tweet.fields=created_at,entities&exclude=retweets,replies`,
    { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) },
  );
  if (!tweetsResp.ok) {
    return {
      signals: [],
      status: {
        id: feed.id,
        name: feed.name,
        type: feed.type,
        ok: false,
        count: 0,
        error: `X API ${tweetsResp.status}`,
      },
    };
  }
  const tweetsJson = JSON.parse(
    await readResponseTextCapped(tweetsResp, 512 * 1024),
  );
  const tweets = Array.isArray(tweetsJson?.data) ? tweetsJson.data : [];
  const signals = [];
  for (const tweet of tweets) {
    const text = String(tweet?.text || '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    const title = text.length > 160 ? `${text.slice(0, 157)}…` : text;
    const geo = geocoder.geocodeText(text, '');
    const signal = normalizeSignal(
      {
        id: `news-rss:${feed.id}:${tweet.id}`,
        layerId: 'news-rss',
        source: feed.name,
        sourceType: 'social',
        kind: 'social',
        title,
        summary: text.length > 160 ? text : '',
        lat: geo?.lat ?? null,
        lon: geo?.lon ?? null,
        region: geo?.region ?? null,
        publishedAt: tweet.created_at,
        severity: scoreHeadlineSeverity(text),
        tags: [feed.handle, 'X'],
        url: `https://x.com/${feed.handle}/status/${tweet.id}`,
      },
      { nowMs },
    );
    if (signal) signals.push(signal);
  }
  return {
    signals,
    status: {
      id: feed.id,
      name: feed.name,
      type: feed.type,
      ok: true,
      count: signals.length,
    },
  };
}

export function newsRssProxy({
  env = () => process.env,
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  divipolaPath,
} = {}) {
  const cache = new Map();
  const articleCache = new Map();
  const geocoder = createNewsRssGeocoder(
    divipolaPath ? { divipolaPath } : undefined,
  );

  async function readArticlePreview(rawUrl) {
    if (!isSafePublicFeedUrl(rawUrl)) {
      return { ok: false, status: 400, error: 'URL not allowed' };
    }
    const nowMs = now();
    const cached = articleCache.get(rawUrl);
    if (cached && nowMs - cached.at < ARTICLE_CACHE_TTL_MS) {
      return { ok: true, status: 200, article: cached.article };
    }
    try {
      const response = await fetchImpl(rawUrl, {
        redirect: 'follow',
        headers: {
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5',
          'User-Agent': USER_AGENT,
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      const finalUrl = response.url || rawUrl;
      if (!isSafePublicFeedUrl(finalUrl)) {
        await response.body?.cancel?.().catch(() => {});
        return { ok: false, status: 400, error: 'URL not allowed' };
      }
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        return { ok: false, status: 502, error: `HTTP ${response.status}` };
      }
      const html = await readResponseTextCapped(response, MAX_ARTICLE_BYTES);
      const article = extractArticlePreview(html, finalUrl);
      articleCache.set(rawUrl, { at: nowMs, article });
      if (articleCache.size > 80) {
        const oldest = articleCache.keys().next().value;
        articleCache.delete(oldest);
      }
      return { ok: true, status: 200, article };
    } catch (error) {
      return {
        ok: false,
        status: 502,
        error:
          error?.name === 'TimeoutError'
            ? 'Timeout'
            : error?.message || 'Article unavailable',
      };
    }
  }

  async function readOneFeed(feed, { forceRefresh = false } = {}) {
    const nowMs = now();
    const bearerToken = String(env().X_BEARER_TOKEN ?? '').trim();
    if (feed.type === 'x') {
      const cacheKey = `x:${feed.handle}`;
      const hit = !forceRefresh && cache.get(cacheKey);
      if (hit && nowMs - hit.at < CACHE_TTL_MS) return hit.result;
      try {
        const result = await fetchXFeed(feed, {
          bearerToken,
          fetchImpl,
          nowMs,
          geocoder,
        });
        if (result.status.ok) cache.set(cacheKey, { at: nowMs, result });
        return result;
      } catch (error) {
        return {
          signals: [],
          status: {
            id: feed.id,
            name: feed.name,
            type: feed.type,
            ok: false,
            count: 0,
            error: error?.message || 'X fetch failed',
          },
        };
      }
    }

    if (!isSafePublicFeedUrl(feed.url)) {
      return {
        signals: [],
        status: {
          id: feed.id,
          name: feed.name,
          type: feed.type,
          ok: false,
          count: 0,
          error: 'URL not allowed',
        },
      };
    }

    const hit = !forceRefresh && cache.get(feed.url);
    if (hit && nowMs - hit.at < CACHE_TTL_MS) {
      return {
        signals: hit.signals.map((s) => ({ ...s, source: feed.name })),
        status: {
          id: feed.id,
          name: feed.name,
          type: feed.type,
          ok: true,
          count: hit.signals.length,
          cached: true,
        },
      };
    }

    try {
      const response = await fetchImpl(feed.url, {
        headers: {
          Accept:
            'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
          'User-Agent': USER_AGENT,
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        return {
          signals: [],
          status: {
            id: feed.id,
            name: feed.name,
            type: feed.type,
            ok: false,
            count: 0,
            error: `HTTP ${response.status}`,
          },
        };
      }
      const xml = await readResponseTextCapped(response, MAX_FEED_BYTES);
      const parsed = parseRssOrAtom(xml, { maxItems: MAX_ITEMS_PER_FEED });
      const isSocial = feed.type === 'bluesky';
      const signals = [];
      for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i];
        const geo = geocoder.geocodeText(item.title, item.summary);
        const signal = normalizeSignal(
          {
            id: `news-rss:${feed.id}:${i}:${item.guid.slice(0, 48)}`,
            layerId: 'news-rss',
            source: feed.name,
            sourceType: isSocial ? 'social' : 'rss',
            kind: isSocial ? 'social' : 'news',
            title: item.title,
            summary: item.summary,
            lat: geo?.lat ?? null,
            lon: geo?.lon ?? null,
            region: geo?.region ?? null,
            publishedAt: item.publishedAt,
            severity: scoreHeadlineSeverity(item.title, item.summary),
            tags: item.tags,
            url: item.url,
            imageUrl: item.imageUrl,
          },
          { nowMs },
        );
        if (signal) signals.push(signal);
      }
      cache.set(feed.url, { at: nowMs, signals });
      return {
        signals,
        status: {
          id: feed.id,
          name: feed.name,
          type: feed.type,
          ok: true,
          count: signals.length,
        },
      };
    } catch (error) {
      return {
        signals: [],
        status: {
          id: feed.id,
          name: feed.name,
          type: feed.type,
          ok: false,
          count: 0,
          error:
            error?.name === 'TimeoutError'
              ? 'Timeout'
              : error?.message || 'Feed unavailable',
        },
      };
    }
  }

  async function handler(req, res) {
    const rawUrl = req.url || '/';
    const qIndex = rawUrl.indexOf('?');
    const pathname = qIndex === -1 ? rawUrl : rawUrl.slice(0, qIndex);
    const searchParams = new URLSearchParams(
      qIndex === -1 ? '' : rawUrl.slice(qIndex + 1),
    );
    const xConfigured = Boolean(String(env().X_BEARER_TOKEN ?? '').trim());

    if (pathname === '/feeds' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        feeds: defaultNewsRssFeeds(),
        xConfigured,
        cacheTtlSec: Math.round(CACHE_TTL_MS / 1000),
      });
    }

    if (pathname === '/article' && req.method === 'GET') {
      const targetUrl = String(searchParams.get('url') || '').trim();
      const result = await readArticlePreview(targetUrl);
      if (!result.ok) {
        return sendJson(res, result.status, { ok: false, error: result.error });
      }
      return sendJson(res, 200, { ok: true, article: result.article });
    }

    if (pathname === '/fetch' && req.method === 'POST') {
      let body = {};
      try {
        const raw = await readRequestBody(req, 64 * 1024);
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return sendJson(res, 400, { ok: false, error: 'invalid_json' });
      }
      const requestedFeeds = Array.isArray(body.feeds)
        ? body.feeds
        : defaultNewsRssFeeds();
      const feeds = requestedFeeds
        .slice(0, MAX_FEEDS_PER_REQUEST)
        .map((raw, i) => normalizeNewsRssFeed(raw, i))
        .filter((feed) => feed && feed.enabled);

      const maxAgeHoursRaw = Number(body.maxAgeHours);
      const maxAgeHours =
        Number.isFinite(maxAgeHoursRaw) && maxAgeHoursRaw > 0
          ? Math.min(maxAgeHoursRaw, 24 * 365)
          : DEFAULT_SIGNAL_MAX_AGE_HOURS;
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      const liveSearch = Boolean(query) && body.liveSearch !== false;
      const forceRefresh = body.forceRefresh === true;

      const jobs = feeds.map((feed) => ({ feed, isLiveSearch: false }));
      if (liveSearch) {
        const liveUrl = buildGoogleNewsRssUrl(query, { maxAgeHours });
        if (liveUrl) {
          jobs.push({
            feed: {
              id: 'live-search',
              name: `Google News · ${query.slice(0, 42)}`,
              type: 'google-news',
              query,
              url: liveUrl,
              enabled: true,
              builtin: false,
            },
            isLiveSearch: true,
          });
        }
      }

      const results = new Array(jobs.length);
      let cursor = 0;
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
          while (cursor < jobs.length) {
            const index = cursor++;
            const job = jobs[index];
            const resOne = await readOneFeed(job.feed, { forceRefresh });
            results[index] = { ...resOne, isLiveSearch: job.isLiveSearch };
          }
        }),
      );

      const nowMs = now();
      const maxAgeMs = maxAgeHours * 3_600_000;
      const seen = new Set();
      const merged = [];
      const feedStatuses = [];
      for (const entry of results) {
        if (!entry) continue;
        feedStatuses.push(entry.status);
        for (const signal of entry.signals) {
          // Live Google News search already matched the query server-side;
          // apply keyword matching only to static feeds so related hits stay.
          const queryFilter = entry.isLiveSearch ? '' : query;
          if (
            !matchesSignalQuery(signal, {
              query: queryFilter,
              maxAgeMs,
              nowMs,
            })
          )
            continue;
          const key = dedupeKey(signal);
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push(signal);
        }
      }

      const signals = sortSignalsNewestFirst(merged).slice(
        0,
        MAX_TOTAL_SIGNALS,
      );
      return sendJson(res, 200, {
        ok: true,
        signals,
        feedStatuses,
        fetchedAt: new Date(nowMs).toISOString(),
        cacheTtlSec: Math.round(CACHE_TTL_MS / 1000),
        liveSearchActive: liveSearch,
        xConfigured,
      });
    }

    return sendJson(res, 404, { ok: false, error: 'not_found' });
  }

  const gated = sameSiteGated(handler);
  return {
    name: 'news-rss',
    configureServer({ middlewares }) {
      middlewares.use('/api/news-rss', gated);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use('/api/news-rss', gated);
    },
  };
}
