import {
  DEFAULT_NEWS_RSS_FEEDS,
  defaultNewsRssFeeds,
  normalizeNewsRssFeed,
} from '../osint/newsRssCatalog.js';

export const NEWS_RSS_FEEDS_STORAGE_KEY = 'horus.newsRssFeeds.v1';
export const NEWS_RSS_EXCLUDES_STORAGE_KEY = 'horus.newsRssExcludes.v1';

const BROKEN_BUILTIN_URLS = new Set([
  'https://www.elespectador.com/arc/outboundfeeds/rss/category/judicial/',
]);

function migrateBrokenBuiltins(feeds) {
  const defaultsById = new Map(DEFAULT_NEWS_RSS_FEEDS.map((f) => [f.id, f]));
  let changed = false;
  const next = feeds.map((feed) => {
    if (feed.builtin && BROKEN_BUILTIN_URLS.has(feed.url)) {
      const replacement = defaultsById.get(feed.id);
      if (replacement) {
        changed = true;
        return { ...replacement, enabled: feed.enabled };
      }
    }
    return feed;
  });
  return { feeds: next, changed };
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function loadNewsRssFeeds(storage = defaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function')
    return defaultNewsRssFeeds();
  try {
    const raw = storage.getItem(NEWS_RSS_FEEDS_STORAGE_KEY);
    if (!raw) return defaultNewsRssFeeds();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaultNewsRssFeeds();
    const normalized = parsed
      .map((item, idx) => normalizeNewsRssFeed(item, idx))
      .filter(Boolean);
    if (!normalized.length) return defaultNewsRssFeeds();
    const { feeds, changed } = migrateBrokenBuiltins(normalized);
    if (changed) saveNewsRssFeeds(feeds, storage);
    return feeds;
  } catch {
    return defaultNewsRssFeeds();
  }
}

export function saveNewsRssFeeds(feeds, storage = defaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    const clean = (Array.isArray(feeds) ? feeds : [])
      .map((item, idx) => normalizeNewsRssFeed(item, idx))
      .filter(Boolean);
    storage.setItem(NEWS_RSS_FEEDS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore private-mode / quota storage failures.
  }
}

export function resetNewsRssFeeds(storage = defaultStorage()) {
  try {
    storage?.removeItem?.(NEWS_RSS_FEEDS_STORAGE_KEY);
  } catch {
    // Ignore storage failures.
  }
  return defaultNewsRssFeeds();
}

export function loadNewsRssExcludes(storage = defaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function') return '';
  try {
    const raw = storage.getItem(NEWS_RSS_EXCLUDES_STORAGE_KEY);
    return typeof raw === 'string' ? raw : '';
  } catch {
    return '';
  }
}

export function saveNewsRssExcludes(text, storage = defaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    const clean = String(text ?? '').slice(0, 400);
    if (!clean.trim()) storage.removeItem?.(NEWS_RSS_EXCLUDES_STORAGE_KEY);
    else storage.setItem(NEWS_RSS_EXCLUDES_STORAGE_KEY, clean);
  } catch {
    // Ignore storage failures.
  }
}

export function parseNewsRssExcludes(text) {
  return String(text ?? '')
    .split(/[,;\n]+/)
    .map((term) => term.trim())
    .filter(Boolean);
}
