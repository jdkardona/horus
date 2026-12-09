import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_NEWS_RSS_FEEDS,
  buildGoogleNewsRssUrl,
  normalizeNewsRssFeed,
  resolveBlueskyRssUrl,
  resolveXHandle,
} from './newsRssCatalog.js';
import {
  NEWS_RSS_FEEDS_STORAGE_KEY,
  loadNewsRssExcludes,
  loadNewsRssFeeds,
  parseNewsRssExcludes,
  saveNewsRssExcludes,
} from '../ui/newsRssPrefs.js';
import {
  DEFAULT_SIGNAL_MAX_AGE_HOURS,
  DEFAULT_SIGNAL_MAX_AGE_MS,
  matchesSignalQuery,
  normalizeSearchText,
  normalizeSignal,
  signalDistanceKm,
  signalFromConflictEvent,
  sortSignalsNewestFirst,
} from './signalContract.js';

describe('osint/signalContract', () => {
  it('normalizes Spanish accents and collapses whitespace', () => {
    assert.equal(
      normalizeSearchText('  Seguridad   en  Medellín y Popayán  '),
      'seguridad en medellin y popayan',
    );
  });

  it('normalizes canonical OSINT signals and rejects incomplete or unsafe records', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00Z');
    assert.equal(normalizeSignal(null), null);
    assert.equal(normalizeSignal({ id: '1', layerId: 'news-rss' }), null);

    const signal = normalizeSignal(
      {
        id: 'news-rss:1',
        layerId: 'news-rss',
        source: 'Infobae Colombia',
        sourceType: 'rss',
        kind: 'news',
        title: '  Alerta en   Cali por fuertes lluvias  ',
        summary: 'Desbordamiento en el sur de la ciudad.',
        lat: 3.4516012,
        lon: -76.5320045,
        region: 'Cali, Valle del Cauca',
        publishedAt: '2026-12-08T10:00:00Z',
        severity: 9,
        tags: ['Cali', 'cali', 'Clima'],
        url: 'https://www.infobae.com/colombia/alerta-cali',
        imageUrl: 'javascript:alert(1)',
      },
      { nowMs },
    );

    assert.ok(signal);
    assert.equal(signal.title, 'Alerta en Cali por fuertes lluvias');
    assert.equal(signal.severity, 5);
    assert.equal(signal.lat, 3.4516);
    assert.equal(signal.lon, -76.532);
    assert.deepEqual(signal.tags, ['Cali', 'Clima']);
    assert.equal(signal.url, 'https://www.infobae.com/colombia/alerta-cali');
    assert.equal(signal.imageUrl, null);
    assert.match(signal.text, /cali/);
  });

  it('filters by accent-insensitive keywords, time depth, and geographic radius', () => {
    const nowMs = Date.parse('2026-12-08T12:00:00Z');
    const caliRecent = normalizeSignal(
      {
        id: 'sig-1',
        layerId: 'news-rss',
        title: 'Operativo policial en Jamundí cerca de Cali',
        lat: 3.2607,
        lon: -76.535,
        publishedAt: '2026-12-07T12:00:00Z',
        severity: 4,
      },
      { nowMs },
    );
    const caliOld = normalizeSignal(
      {
        id: 'sig-2',
        layerId: 'news-rss',
        title: 'Reporte antiguo en Cali',
        lat: 3.4516,
        lon: -76.532,
        publishedAt: '2026-11-20T12:00:00Z',
        severity: 3,
      },
      { nowMs },
    );
    const bogotaRecent = normalizeSignal(
      {
        id: 'sig-3',
        layerId: 'news-rss',
        title: 'Operativo en Bogotá',
        lat: 4.64925,
        lon: -74.10699,
        publishedAt: '2026-12-08T09:00:00Z',
        severity: 3,
      },
      { nowMs },
    );

    assert.equal(DEFAULT_SIGNAL_MAX_AGE_HOURS, 168);
    assert.equal(DEFAULT_SIGNAL_MAX_AGE_MS, 7 * 24 * 3_600_000);

    // Accent-insensitive multi-term query within default 7-day window
    assert.equal(
      matchesSignalQuery(caliRecent, { query: 'jamundi operativo', nowMs }),
      true,
    );
    // Older than 7 days fails default maxAgeMs, passes 30-day window
    assert.equal(matchesSignalQuery(caliOld, { nowMs }), false);
    assert.equal(
      matchesSignalQuery(caliOld, { maxAgeMs: 30 * 24 * 3_600_000, nowMs }),
      true,
    );
    // 50 km radius around Cali includes Jamundí (~21 km) and excludes Bogotá (~300 km)
    const caliCenter = { lat: 3.4516, lon: -76.532 };
    assert.ok(signalDistanceKm(3.4516, -76.532, 3.2607, -76.535) < 30);
    assert.equal(
      matchesSignalQuery(caliRecent, {
        center: caliCenter,
        radiusKm: 50,
        nowMs,
      }),
      true,
    );
    assert.equal(
      matchesSignalQuery(bogotaRecent, {
        center: caliCenter,
        radiusKm: 50,
        nowMs,
      }),
      false,
    );
    // Minimum severity filter
    assert.equal(
      matchesSignalQuery(bogotaRecent, { minSeverity: 4, nowMs }),
      false,
    );
    // Multi-select severity filter
    assert.equal(
      matchesSignalQuery(caliRecent, { severities: [5, 4], nowMs }),
      true,
    );
    assert.equal(
      matchesSignalQuery(bogotaRecent, { severities: [5, 4], nowMs }),
      false,
    );
    // Accent-insensitive keyword exclusion filter
    const sportsSignal = normalizeSignal(
      {
        id: 'sig-sports',
        layerId: 'news-rss',
        title: 'Resultado del partido de fútbol en la Liga BetPlay',
        publishedAt: '2026-12-08T09:00:00Z',
        severity: 2,
      },
      { nowMs },
    );
    assert.equal(
      matchesSignalQuery(sportsSignal, {
        excludeTerms: ['futbol', 'horoscopo'],
        nowMs,
      }),
      false,
    );
    assert.equal(
      matchesSignalQuery(caliRecent, {
        excludeTerms: ['futbol', 'horoscopo'],
        nowMs,
      }),
      true,
    );
  });

  it('sorts signals newest-first and breaks ties by higher severity', () => {
    const t1 = '2026-12-08T10:00:00Z';
    const t2 = '2026-12-08T11:00:00Z';
    const sorted = sortSignalsNewestFirst([
      normalizeSignal({
        id: 'a',
        layerId: 'news',
        title: 'Old',
        publishedAt: t1,
        severity: 5,
      }),
      normalizeSignal({
        id: 'b',
        layerId: 'news',
        title: 'New low',
        publishedAt: t2,
        severity: 2,
      }),
      normalizeSignal({
        id: 'c',
        layerId: 'news',
        title: 'New high',
        publishedAt: t2,
        severity: 4,
      }),
    ]);
    assert.deepEqual(
      sorted.map((s) => s.id),
      ['c', 'b', 'a'],
    );
  });

  it('adapts an Armed Conflict Colombia event into a canonical signal', () => {
    const sig = signalFromConflictEvent({
      id: 'col-99',
      date: '2026-12-05T00:00:00Z',
      municipality: 'Jamundí',
      department: 'Valle del Cauca',
      lat: 3.2607,
      lon: -76.535,
      deaths: 5,
      typeLabel: 'Enfrentamiento',
      sourceLabel: 'Indepaz',
    });
    assert.ok(sig);
    assert.equal(sig.layerId, 'ucdp-colombia');
    assert.equal(sig.kind, 'conflict');
    assert.equal(sig.sourceType, 'official');
    assert.equal(sig.severity, 4);
    assert.equal(sig.region, 'Jamundí, Valle del Cauca');
  });
});

describe('osint/newsRssCatalog', () => {
  it('provides non-empty built-in Colombian & LatAm feeds', () => {
    assert.ok(DEFAULT_NEWS_RSS_FEEDS.length >= 4);
    assert.ok(DEFAULT_NEWS_RSS_FEEDS.some((f) => f.id === 'infobae-colombia'));
  });

  it('builds Google News RSS URLs with a default 7d window and respects maxAgeHours', () => {
    const url = buildGoogleNewsRssUrl('Seguridad Cali');
    assert.match(url, /^https:\/\/news\.google\.com\/rss\/search\?q=/);
    assert.match(decodeURIComponent(url), /Seguridad Cali when:7d/);

    const dayUrl = buildGoogleNewsRssUrl('Bitcoin', { maxAgeHours: 24 });
    assert.match(decodeURIComponent(dayUrl), /Bitcoin when:1d/);

    const monthUrl = buildGoogleNewsRssUrl('Trump', { maxAgeHours: 720 });
    assert.match(decodeURIComponent(monthUrl), /Trump when:30d/);

    const customWindow = buildGoogleNewsRssUrl('Bitcoin when:24h');
    assert.doesNotMatch(decodeURIComponent(customWindow), /when:7d/);
  });

  it('normalizes Bluesky handles and profile URLs into official RSS endpoints', () => {
    assert.deepEqual(resolveBlueskyRssUrl('@infobae'), {
      handle: 'infobae.bsky.social',
      url: 'https://bsky.app/profile/infobae.bsky.social/rss',
    });
    assert.deepEqual(
      resolveBlueskyRssUrl('https://bsky.app/profile/reuters.com'),
      {
        handle: 'reuters.com',
        url: 'https://bsky.app/profile/reuters.com/rss',
      },
    );
    assert.equal(
      resolveBlueskyRssUrl('https://evil.example/profile/test'),
      null,
    );
  });

  it('normalizes X handles and rejects invalid usernames', () => {
    assert.equal(resolveXHandle('@PoliciaColombia'), 'PoliciaColombia');
    assert.equal(
      resolveXHandle('https://x.com/FiscaliaCol/status/123'),
      'FiscaliaCol',
    );
    assert.equal(resolveXHandle('invalid handle with spaces'), null);
  });

  it('normalizes custom feed descriptors across all supported types', () => {
    const bsky = normalizeNewsRssFeed({
      type: 'bluesky',
      handle: '@bbcnews.bsky.social',
    });
    assert.equal(bsky?.type, 'bluesky');
    assert.equal(bsky?.url, 'https://bsky.app/profile/bbcnews.bsky.social/rss');

    const gnews = normalizeNewsRssFeed({
      type: 'google-news',
      query: 'Terremoto Cali',
    });
    assert.equal(gnews?.type, 'google-news');
    assert.match(gnews?.url || '', /news\.google\.com\/rss\/search/);

    const badRss = normalizeNewsRssFeed({
      type: 'rss',
      url: 'ftp://example.com/feed.xml',
    });
    assert.equal(badRss, null);
  });

  it('auto-migrates the deprecated El Espectador 404 URL saved in localStorage', () => {
    const store = new Map([
      [
        NEWS_RSS_FEEDS_STORAGE_KEY,
        JSON.stringify([
          {
            id: 'el-espectador-judicial',
            name: 'El Espectador · Judicial',
            type: 'rss',
            url: 'https://www.elespectador.com/arc/outboundfeeds/rss/category/judicial/',
            enabled: true,
            builtin: true,
          },
        ]),
      ],
    ]);
    const fakeStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    };
    const loaded = loadNewsRssFeeds(fakeStorage);
    assert.equal(loaded[0].type, 'google-news');
    assert.match(loaded[0].url, /news\.google\.com\/rss\/search/);

    assert.deepEqual(
      parseNewsRssExcludes('fútbol, Liga BetPlay; farándula\nhoróscopo'),
      ['fútbol', 'Liga BetPlay', 'farándula', 'horóscopo'],
    );
    saveNewsRssExcludes('fútbol, deportes', fakeStorage);
    assert.equal(loadNewsRssExcludes(fakeStorage), 'fútbol, deportes');
    saveNewsRssExcludes('   ', fakeStorage);
    assert.equal(loadNewsRssExcludes(fakeStorage), '');
  });
});
