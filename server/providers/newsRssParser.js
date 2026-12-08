/**
 * @module server/providers/newsRssParser
 * @description Bounded pure-JS RSS 2.0 / Atom 1.0 XML parser, SSRF URL guard,
 * HTML sanitizer, and Spanish/English OSINT headline severity classifier.
 */

import net from 'node:net';
import { normalizeSearchText } from '../../src/osint/signalContract.js';

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  laquo: '«',
  raquo: '»',
  aacute: 'á',
  eacute: 'é',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ntilde: 'ñ',
  uuml: 'ü',
  Aacute: 'Á',
  Eacute: 'É',
  Iacute: 'Í',
  Oacute: 'Ó',
  Uacute: 'Ú',
  Ntilde: 'Ñ',
});

/** Decode HTML/XML numeric and named entities cleanly. */
export function decodeXmlEntities(text) {
  return String(text ?? '').replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi,
    (match, dec, hex, name) => {
      if (name) {
        return (
          NAMED_ENTITIES[name] ?? NAMED_ENTITIES[name.toLowerCase()] ?? match
        );
      }
      const code = dec ? Number(dec) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    },
  );
}

/** Strip CDATA wrappers, HTML tags, scripts/styles, and collapse whitespace. */
export function stripHtmlToText(raw, maxLen = 600) {
  let text = String(raw ?? '');
  text = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  text = decodeXmlEntities(text);
  text = text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  text = decodeXmlEntities(text);
  return text.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function readTagText(block, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(':', '\\:');
    const re = new RegExp(
      `<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`,
      'i',
    );
    const match = block.match(re);
    if (match && match[1]) return match[1];
  }
  return '';
}

function readAtomLink(block) {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?\s*>/gi)];
  for (const [, attrs] of links) {
    const rel = attrs
      .match(/\brel\s*=\s*["']([^"']+)["']/i)?.[1]
      ?.toLowerCase();
    const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    if (href && (!rel || rel === 'alternate'))
      return decodeXmlEntities(href).trim();
  }
  const plain = readTagText(block, ['link']);
  return stripHtmlToText(plain, 512);
}

function readImageUrl(block) {
  const media =
    block.match(
      /<media:(?:content|thumbnail)\b[^>]*\burl\s*=\s*["']([^"']+)["']/i,
    )?.[1] ||
    block.match(
      /<enclosure\b[^>]*\btype\s*=\s*["']image\/[^"']+["'][^>]*\burl\s*=\s*["']([^"']+)["']/i,
    )?.[1] ||
    block.match(
      /<enclosure\b[^>]*\burl\s*=\s*["']([^"']+)["'][^>]*\btype\s*=\s*["']image\/[^"']+["']/i,
    )?.[1] ||
    block.match(/<img\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"']+)["']/i)?.[1];
  return media ? decodeXmlEntities(media).trim() : null;
}

function readCategories(block) {
  const out = [];
  for (const match of block.matchAll(
    /<category\b([^>]*)>([\s\S]*?)<\/category>/gi,
  )) {
    const term = match[1].match(/\bterm\s*=\s*["']([^"']+)["']/i)?.[1];
    const value = stripHtmlToText(term || match[2], 40);
    if (value) out.push(value);
  }
  for (const match of block.matchAll(
    /<category\b[^>]*\bterm\s*=\s*["']([^"']+)["'][^>]*\/>/gi,
  )) {
    const value = stripHtmlToText(match[1], 40);
    if (value) out.push(value);
  }
  return out.slice(0, 8);
}

/**
 * Parse RSS 2.0 or Atom 1.0 XML into normalized raw entries (capped at `maxItems`).
 */
export function parseRssOrAtom(xml, { maxItems = 40 } = {}) {
  if (typeof xml !== 'string' || !xml.trim()) return [];
  const isAtom = /<feed\b[^>]*>/i.test(xml) && /<entry\b/i.test(xml);
  const blockRe = isAtom
    ? /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi
    : /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  const items = [];
  for (const match of xml.matchAll(blockRe)) {
    if (items.length >= maxItems) break;
    const block = match[1];
    const title = stripHtmlToText(readTagText(block, ['title']), 280);
    const rawDesc = readTagText(block, [
      'description',
      'summary',
      'content:encoded',
      'content',
    ]);
    const summary = stripHtmlToText(rawDesc, 500);
    const link = isAtom
      ? readAtomLink(block)
      : stripHtmlToText(readTagText(block, ['link', 'guid']), 512) ||
        readAtomLink(block);
    const rawDate = stripHtmlToText(
      readTagText(block, ['pubDate', 'published', 'updated', 'dc:date']),
      64,
    );
    const parsedMs = rawDate ? Date.parse(rawDate) : NaN;
    const publishedAt = Number.isFinite(parsedMs)
      ? new Date(parsedMs).toISOString()
      : null;
    const guid = stripHtmlToText(readTagText(block, ['guid', 'id']), 160);
    const author = stripHtmlToText(
      readTagText(block, ['dc:creator', 'author', 'name']),
      80,
    );
    const imageUrl = readImageUrl(block);
    const tags = readCategories(block);
    if (!title && !summary) continue;
    items.push({
      guid: guid || link || `${title.slice(0, 48)}-${publishedAt || ''}`,
      title: title || summary.slice(0, 120),
      summary: summary === title ? '' : summary,
      url: /^https?:\/\//i.test(link) ? link : null,
      publishedAt,
      author,
      imageUrl,
      tags,
    });
  }
  return items;
}

const CRITICAL_TERMS = [
  'masacre',
  'atentado',
  'carro bomba',
  'motobomba',
  'terremoto',
  'erupcion',
  'tsunami',
  'secuestro masivo',
  'alerta roja',
  'emergencia nacional',
  'massacre',
  'car bomb',
  'earthquake',
];

const HIGH_TERMS = [
  'explosivo',
  'explosion',
  'ataque',
  'combate',
  'enfrentamiento',
  'disidencias',
  'eln',
  'clan del golfo',
  'sicariato',
  'homicidio',
  'asesinato',
  'secuestro',
  'sismo',
  'temblor',
  'incendio forestal',
  'deslizamiento',
  'inundacion',
  'bloqueo vial',
  'paro armado',
  'attack',
  'explosion',
  'airstrike',
  'wildfire',
];

const MEDIUM_TERMS = [
  'captura',
  'operativo',
  'policia',
  'ejercito',
  'armada',
  'fiscalia',
  'protesta',
  'manifestacion',
  'alerta',
  'orden publico',
  'seguridad',
  'narcotrafico',
  'incautacion',
  'extorsion',
  'volcan',
  'elecciones',
  'bitcoin',
  'inflacion',
  'dolar',
];

/** Score headline/summary severity in `[1..5]` for OSINT triage. */
export function scoreHeadlineSeverity(title, summary = '') {
  const text = normalizeSearchText(`${title} ${summary}`);
  if (!text) return 1;
  if (CRITICAL_TERMS.some((term) => text.includes(term))) return 5;
  if (HIGH_TERMS.some((term) => text.includes(term))) return 4;
  if (MEDIUM_TERMS.some((term) => text.includes(term))) return 3;
  return 2;
}

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n)))
    return true;
  if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

function isPrivateHost(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  )
    return true;
  const ipVersion = net.isIP(host);
  if (ipVersion === 4) return isPrivateIpv4(host);
  if (ipVersion === 6) {
    return (
      host === '::1' ||
      host === '::' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80') ||
      host.startsWith('::ffff:127.') ||
      host.startsWith('::ffff:10.') ||
      host.startsWith('::ffff:192.168.')
    );
  }
  return false;
}

/** Validate that an outbound RSS/social URL is public http(s) without SSRF targets. */
export function isSafePublicFeedUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl ?? '').trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function readMetaContent(html, names) {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(
      `<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*\\bcontent\\s*=\\s*["']([^"']+)["'][^>]*>`,
      'i',
    );
    const re2 = new RegExp(
      `<meta\\b[^>]*\\bcontent\\s*=\\s*["']([^"']+)["'][^>]*(?:property|name)\\s*=\\s*["']${escaped}["'][^>]*>`,
      'i',
    );
    const raw = html.match(re1)?.[1] || html.match(re2)?.[1];
    if (raw) {
      const clean = stripHtmlToText(raw, 400);
      if (clean) return clean;
    }
  }
  return '';
}

const BOILERPLATE_PATTERNS = [
  /\bingrese o reg[ií]strese\b/i,
  /\binici[ea] sesi[oó]n\b/i,
  /\bzona de usuario\b/i,
  /\bguardar los art[ií]culos\b/i,
  /\bfuente preferida\b/i,
  /\bsuscr[ií]b(?:ase|ete|irse)\b/i,
  /\bcontenido exclusivo\b/i,
  /\bcrea(?:r)? (?:tu|una) cuenta\b/i,
  /\bya tienes? cuenta\b/i,
  /\bs[ií]g(?:anos|uenos|ue nuestro canal)\b/i,
  /\bcanal de whatsapp\b/i,
  /\bbolet[ií]n|newsletter\b/i,
  /\bdescarga nuestra app\b/i,
  /\bderechos reservados\b/i,
  /\bprohibida su reproducci[oó]n\b/i,
  /\bpol[ií]tica de privacidad\b/i,
  /\buso de cookies\b/i,
  /\bcomprehensive up-to-date news coverage\b/i,
  /^periodista\b.*\bactualizado\s*:/i,
  /^actualizado\s*:\s*\d{2}[./-]\d{2}[./-]\d{4}/i,
  /\bsign in to\b|\bsubscribe to continue\b/i,
];

function isBoilerplateParagraph(text) {
  if (!text || text.length < 45) return true;
  return BOILERPLATE_PATTERNS.some((re) => re.test(text));
}

function isGoogleNewsWrapper(url, title, description) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'news.google.com') return true;
  } catch {
    // ignore invalid URL
  }
  if (/^google news$/i.test(title.trim())) return true;
  if (/comprehensive up-to-date news coverage/i.test(description)) return true;
  return false;
}

/**
 * Extract a clean reader-mode preview (metadata + article paragraphs) from an
 * article HTML document for Horus's in-app popup modal.
 */
export function extractArticlePreview(html, fallbackUrl = '') {
  if (typeof html !== 'string' || !html.trim()) {
    return {
      title: '',
      description: '',
      siteName: '',
      imageUrl: null,
      publishedAt: null,
      paragraphs: [],
      url: fallbackUrl,
    };
  }
  const title =
    readMetaContent(html, ['og:title', 'twitter:title']) ||
    stripHtmlToText(readTagText(html, ['title']), 260);
  const description = readMetaContent(html, [
    'og:description',
    'description',
    'twitter:description',
  ]);
  if (isGoogleNewsWrapper(fallbackUrl, title, description)) {
    return {
      title: '',
      description: '',
      siteName: '',
      imageUrl: null,
      publishedAt: null,
      paragraphs: [],
      url: fallbackUrl,
      wrapperOnly: true,
    };
  }
  const siteName = readMetaContent(html, ['og:site_name', 'application-name']);
  const rawImg = readMetaContent(html, ['og:image', 'twitter:image']);
  const imageUrl = /^https?:\/\//i.test(rawImg) ? rawImg : null;
  const rawPub = readMetaContent(html, [
    'article:published_time',
    'og:published_time',
    'pubdate',
    'date',
  ]);
  const pubMs = rawPub ? Date.parse(rawPub) : NaN;
  const publishedAt = Number.isFinite(pubMs)
    ? new Date(pubMs).toISOString()
    : null;

  const cleaned = html
    .replace(
      /<(script|style|noscript|svg|nav|header|footer|aside|form|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi,
      ' ',
    )
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const scope =
    cleaned.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ||
    cleaned.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ||
    cleaned;

  const seen = new Set();
  const paragraphs = [];
  for (const match of scope.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)) {
    const attrs = match[1] || '';
    if (
      /\b(?:class|id)\s*=\s*["'][^"']*(?:byline|author|date|time|paywall|promo|subscribe|login|share|social|newsletter|banner|copyright|related|breadcrumb)/i.test(
        attrs,
      )
    ) {
      continue;
    }
    const text = stripHtmlToText(match[2], 700);
    if (isBoilerplateParagraph(text)) continue;
    const key = text.slice(0, 80).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    paragraphs.push(text);
    if (paragraphs.length >= 14) break;
  }

  return {
    title,
    description: isBoilerplateParagraph(description) ? '' : description,
    siteName,
    imageUrl,
    publishedAt,
    paragraphs,
    url: fallbackUrl,
  };
}
