import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { newsRssProxy } from './newsRss.js';
import { createNewsRssGeocoder } from './newsRssGeocoder.js';
import {
  decodeXmlEntities,
  isSafePublicFeedUrl,
  parseRssOrAtom,
  scoreHeadlineSeverity,
  stripHtmlToText,
} from './newsRssParser.js';

function makeRequest(method, url, body = null, headers = {}) {
  const req = new EventEmitter();
  req.method = method;
  req.url = url;
  req.headers = {
    host: 'localhost:5173',
    origin: 'http://localhost:5173',
    'sec-fetch-site': 'same-origin',
    ...headers,
  };
  req.destroy = () => {};
  process.nextTick(() => {
    if (body !== null) {
      req.emit(
        'data',
        Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
      );
    }
    req.emit('end');
  });
  return req;
}

function makeResponse() {
  let statusCode = 200;
  let resHeaders = {};
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  const res = {
    destroyed: false,
    writeHead(code, headers = {}) {
      statusCode = code;
      resHeaders = headers;
    },
    end(chunk = '') {
      resolveDone({
        status: statusCode,
        headers: resHeaders,
        body: String(chunk),
        json() {
          return JSON.parse(String(chunk));
        },
      });
    },
  };
  return { res, done };
}

function mountProxy(options) {
  let middleware = null;
  const plugin = newsRssProxy(options);
  plugin.configureServer({
    middlewares: {
      use(_prefix, fn) {
        middleware = fn;
      },
    },
  });
  return async (method, url, body = null) => {
    const req = makeRequest(method, url, body);
    const { res, done } = makeResponse();
    await middleware(req, res, () => {
      res.writeHead(404);
      res.end('next');
    });
    return done;
  };
}

describe('server/providers/newsRssParser', () => {
  it('decodes XML/HTML entities and strips HTML markup cleanly', () => {
    assert.equal(
      decodeXmlEntities('Bogot&aacute; &amp; Medell&#237;n'),
      'Bogotá & Medellín',
    );
    assert.equal(
      stripHtmlToText(
        '<![CDATA[<p>Hola <b>Cali</b><script>evil()</script></p>]]>',
      ),
      'Hola Cali',
    );
  });

  it('parses RSS 2.0 feeds with CDATA, media images, and categories', () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
        <channel>
          <title>Infobae Colombia</title>
          <item>
            <title><![CDATA[Atentado con explosivos en Jamundí, Valle del Cauca]]></title>
            <link>https://www.infobae.com/colombia/2026/12/08/jamundi</link>
            <guid>infobae-1</guid>
            <pubDate>Tue, 08 Dec 2026 10:00:00 GMT</pubDate>
            <description><![CDATA[<p>Autoridades acordonan la zona.</p>]]></description>
            <category>Seguridad</category>
            <media:content url="https://www.infobae.com/img/jamundi.jpg" />
          </item>
        </channel>
      </rss>`;
    const items = parseRssOrAtom(xml);
    assert.equal(items.length, 1);
    assert.equal(
      items[0].title,
      'Atentado con explosivos en Jamundí, Valle del Cauca',
    );
    assert.equal(items[0].summary, 'Autoridades acordonan la zona.');
    assert.equal(
      items[0].url,
      'https://www.infobae.com/colombia/2026/12/08/jamundi',
    );
    assert.equal(items[0].publishedAt, '2026-12-08T10:00:00.000Z');
    assert.equal(items[0].imageUrl, 'https://www.infobae.com/img/jamundi.jpg');
    assert.deepEqual(items[0].tags, ['Seguridad']);
  });

  it('parses Atom 1.0 feeds', () => {
    const atom = `<?xml version="1.0" encoding="utf-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Bluesky Feed</title>
        <entry>
          <id>at://did:plc:123/app.bsky.feed.post/1</id>
          <title>Sismo de magnitud 5.2 sacude Cali</title>
          <link rel="alternate" href="https://bsky.app/profile/example.bsky.social/post/1" />
          <updated>2026-12-08T11:30:00Z</updated>
          <summary>Reportes preliminares sin daños graves.</summary>
        </entry>
      </feed>`;
    const items = parseRssOrAtom(atom);
    assert.equal(items.length, 1);
    assert.equal(items[0].title, 'Sismo de magnitud 5.2 sacude Cali');
    assert.equal(
      items[0].url,
      'https://bsky.app/profile/example.bsky.social/post/1',
    );
    assert.equal(items[0].publishedAt, '2026-12-08T11:30:00.000Z');
  });

  it('scores Spanish and English headline severity from 1 to 5', () => {
    assert.equal(
      scoreHeadlineSeverity('Atentado con carro bomba en el sur'),
      5,
    );
    assert.equal(
      scoreHeadlineSeverity('Combates con disidencias dejan heridos'),
      4,
    );
    assert.equal(
      scoreHeadlineSeverity('Capturan a cabecilla en operativo de la Policía'),
      3,
    );
    assert.equal(
      scoreHeadlineSeverity(
        'Festival cultural abre sus puertas este fin de semana',
      ),
      2,
    );
  });

  it('blocks private/SSRF URLs while allowing public https feeds', () => {
    assert.equal(isSafePublicFeedUrl('https://www.infobae.com/rss/'), true);
    assert.equal(isSafePublicFeedUrl('http://localhost:8080/rss'), false);
    assert.equal(isSafePublicFeedUrl('http://127.0.0.1/admin'), false);
    assert.equal(isSafePublicFeedUrl('http://192.168.1.10/feed'), false);
    assert.equal(isSafePublicFeedUrl('http://10.0.0.5/internal'), false);
    assert.equal(
      isSafePublicFeedUrl('http://169.254.169.254/latest/meta-data/'),
      false,
    );
    assert.equal(isSafePublicFeedUrl('http://[::1]/feed'), false);
    assert.equal(isSafePublicFeedUrl('file:///etc/passwd'), false);
    assert.equal(
      isSafePublicFeedUrl('https://user:pass@example.com/rss'),
      false,
    );
  });
});

describe('server/providers/newsRssGeocoder', () => {
  const geocoder = createNewsRssGeocoder();

  it('geocodes Colombian cities and specific DIVIPOLA municipalities', () => {
    const cali = geocoder.geocodeText('Alerta por lluvias en Cali', '');
    assert.ok(cali);
    assert.match(cali.region, /Cali/i);
    assert.ok(Math.abs(cali.lat - 3.45) < 0.2);

    const ipiales = geocoder.geocodeText(
      'Cierre vial cerca de Ipiales por deslizamiento',
      '',
    );
    assert.ok(ipiales);
    assert.match(ipiales.region, /Ipiales/i);
  });

  it('guards against ambiguous Spanish words unless paired with their department', () => {
    const falsePositive = geocoder.geocodeText(
      'Debate sobre la paz total y el progreso economico',
      '',
    );
    assert.equal(falsePositive, null);

    const disambiguated = geocoder.geocodeText(
      'Operativo en La Paz, Cesar deja tres capturados',
      '',
    );
    assert.ok(disambiguated);
    assert.match(disambiguated.region, /Cesar/i);
  });
});

describe('server/providers/newsRss proxy endpoints', () => {
  it('returns default feeds and xConfigured flag on GET /feeds', async () => {
    const call = mountProxy({ env: () => ({}) });
    const res = await call('GET', '/feeds');
    assert.equal(res.status, 200);
    const data = res.json();
    assert.equal(data.ok, true);
    assert.equal(data.xConfigured, false);
    assert.ok(Array.isArray(data.feeds) && data.feeds.length >= 4);
  });

  it('fetches, geocodes, deduplicates, caches, and respects time depth on POST /fetch', async () => {
    const nowMs = Date.parse('2026-12-08T12:00:00Z');
    let fetchCalls = 0;
    const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <title>Sismo en Cali activa protocolos de emergencia</title>
          <link>https://example.com/news/cali-sismo</link>
          <pubDate>Tue, 08 Dec 2026 11:00:00 GMT</pubDate>
          <description>Reportes en el Valle del Cauca.</description>
        </item>
        <item>
          <title>Noticia vieja en Bogotá</title>
          <link>https://example.com/news/old-bogota</link>
          <pubDate>Tue, 10 Nov 2026 11:00:00 GMT</pubDate>
        </item>
      </channel></rss>`;

    const call = mountProxy({
      env: () => ({}),
      now: () => nowMs,
      fetchImpl: async () => {
        fetchCalls += 1;
        return new Response(rssXml, {
          status: 200,
          headers: { 'content-type': 'application/rss+xml' },
        });
      },
    });

    const feeds = [
      {
        id: 'f1',
        name: 'Fuente A',
        type: 'rss',
        url: 'https://example.com/a.xml',
        enabled: true,
      },
      {
        id: 'f2',
        name: 'Fuente B',
        type: 'rss',
        url: 'https://example.com/b.xml',
        enabled: true,
      },
      {
        id: 'ssrf',
        name: 'Local',
        type: 'rss',
        url: 'http://127.0.0.1/secret',
        enabled: true,
      },
      {
        id: 'x1',
        name: 'X Test',
        type: 'x',
        handle: '@PoliciaColombia',
        enabled: true,
      },
    ];

    const first = await call('POST', '/fetch', { feeds, maxAgeHours: 168 });
    assert.equal(first.status, 200);
    const data = first.json();
    assert.equal(data.ok, true);
    // Dedup collapses identical URL from f1 and f2 into 1 signal; old Bogotá item excluded by 7d window
    assert.equal(data.signals.length, 1);
    assert.equal(data.signals[0].severity, 4);
    assert.match(data.signals[0].region || '', /Cali/i);
    assert.equal(fetchCalls, 2);

    const ssrfStatus = data.feedStatuses.find((s) => s.id === 'ssrf');
    assert.equal(ssrfStatus?.ok, false);
    assert.equal(ssrfStatus?.error, 'URL not allowed');

    const xStatus = data.feedStatuses.find((s) => s.id === 'x1');
    assert.equal(xStatus?.ok, false);
    assert.equal(xStatus?.error, 'missing_x_token');

    // Second call hits 5-minute cache (no additional upstream fetches)
    const second = await call('POST', '/fetch', {
      feeds: feeds.slice(0, 2),
      maxAgeHours: 168,
    });
    assert.equal(second.status, 200);
    assert.equal(fetchCalls, 2);
  });

  it('runs a live Google News topic search when query is provided on POST /fetch', async () => {
    const nowMs = Date.parse('2026-12-08T12:00:00Z');
    const requestedUrls = [];
    const call = mountProxy({
      env: () => ({}),
      now: () => nowMs,
      fetchImpl: async (url) => {
        requestedUrls.push(String(url));
        const xml = String(url).includes('news.google.com')
          ? `<?xml version="1.0"?><rss version="2.0"><channel><item>
              <title>Bitcoin supera nuevo máximo histórico en Nueva York</title>
              <link>https://example.com/btc-record</link>
              <pubDate>Tue, 08 Dec 2026 11:30:00 GMT</pubDate>
            </item></channel></rss>`
          : `<?xml version="1.0"?><rss version="2.0"><channel><item>
              <title>Clima soleado en Medellín</title>
              <link>https://example.com/medellin-clima</link>
              <pubDate>Tue, 08 Dec 2026 11:00:00 GMT</pubDate>
            </item></channel></rss>`;
        return new Response(xml, { status: 200 });
      },
    });

    const res = await call('POST', '/fetch', {
      feeds: [
        {
          id: 'static',
          name: 'Local',
          type: 'rss',
          url: 'https://example.com/static.xml',
          enabled: true,
        },
      ],
      query: 'Bitcoin',
      maxAgeHours: 24,
    });
    assert.equal(res.status, 200);
    const data = res.json();
    assert.equal(data.liveSearchActive, true);
    assert.ok(requestedUrls.some((u) => u.includes('news.google.com')));
    assert.equal(data.signals.length, 1);
    assert.match(data.signals[0].title, /Bitcoin/);
  });

  it('extracts a clean article preview on GET /article and rejects private URLs', async () => {
    const call = mountProxy({
      env: () => ({}),
      fetchImpl: async () =>
        new Response(
          `<!doctype html><html><head>
            <meta property="og:title" content="Sismo en Cali hoy" />
            <meta property="og:site_name" content="El Tiempo" />
            <meta property="og:image" content="https://example.com/photo.jpg" />
          </head><body>
            <nav><p>Menu de navegacion ignorado por ser corto</p></nav>
            <article>
              <p>PERIODISTA 08.12.2026 13:36 Actualizado: 08.12.2026 13:47</p>
              <p>Ingrese o regístrese acá para guardar los artículos en su zona de usuario y leerlos cuando quiera</p>
              <p>Añadir EL TIEMPO como fuente preferida de información</p>
              <p>Un movimiento telúrico de magnitud 5.2 se registró esta mañana en el Valle del Cauca sin reportes de víctimas fatales.</p>
              <p>Las autoridades locales activaron los protocolos de verificación preventiva en hospitales y centros educativos de Cali.</p>
            </article>
          </body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        ),
    });

    const blocked = await call(
      'GET',
      '/article?url=http%3A%2F%2F127.0.0.1%2Fsecret',
    );
    assert.equal(blocked.status, 400);

    const ok = await call(
      'GET',
      '/article?url=https%3A%2F%2Fexample.com%2Fcali-sismo',
    );
    assert.equal(ok.status, 200);
    const data = ok.json();
    assert.equal(data.ok, true);
    assert.equal(data.article.title, 'Sismo en Cali hoy');
    assert.equal(data.article.siteName, 'El Tiempo');
    assert.equal(data.article.paragraphs.length, 2);
  });

  it('ignores generic Google News JS redirect wrapper branding on GET /article', async () => {
    const call = mountProxy({
      env: () => ({}),
      fetchImpl: async () =>
        new Response(
          `<!doctype html><html><head>
            <meta property="og:title" content="Google News" />
            <meta property="og:image" content="https://lh3.googleusercontent.com/gnews.png" />
            <meta property="og:description" content="Comprehensive up-to-date news coverage, aggregated from sources all over the world by Google News." />
          </head><body></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html' } },
        ),
    });

    const res = await call(
      'GET',
      '/article?url=https%3A%2F%2Fnews.google.com%2Frss%2Farticles%2FCBMiTest',
    );
    assert.equal(res.status, 200);
    const data = res.json();
    assert.equal(data.article.wrapperOnly, true);
    assert.equal(data.article.title, '');
    assert.equal(data.article.imageUrl, null);
    assert.deepEqual(data.article.paragraphs, []);
  });
});
