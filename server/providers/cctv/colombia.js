/**
 * @module server/providers/cctv/colombia
 * @description Native keyless Colombia public camera pack (`config/cctv_sources.colombia.json`)
 * combining verified open JPEG feeds from official Colombian public entities:
 *   - SGC (Servicio Geologico Colombiano): active volcano webcams
 *   - SIATA (Sistema de Alerta Temprana de Medellin y el Valle de Aburra)
 */
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_COLOMBIA_CCTV_SOURCE_FILE =
  'config/cctv_sources.colombia.json';

const ALLOWED_COLOMBIA_PREFIXES = Object.freeze([
  'https://amenazas.sgc.gov.co/',
  'https://siata.gov.co/ultimasFotosCamaras/',
]);

function isPinnedColombiaUrl(raw) {
  if (typeof raw !== 'string') return false;
  return ALLOWED_COLOMBIA_PREFIXES.some((prefix) => raw.startsWith(prefix));
}

/** Load the native Colombia public cameras catalog relative to `sourceRoot`. */
export function loadColombiaSources({ sourceRoot = process.cwd() } = {}) {
  const filename = path.resolve(sourceRoot, DEFAULT_COLOMBIA_CCTV_SOURCE_FILE);
  if (!fs.existsSync(filename)) return [];
  let rows;
  try {
    const payload = JSON.parse(fs.readFileSync(filename, 'utf8'));
    rows = Array.isArray(payload) ? payload : [];
  } catch (error) {
    console.warn('[CCTV] Colombia camera catalog unavailable:', error?.message);
    return [];
  }

  const seen = new Set();
  const sources = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const id = String(row.id || '').trim();
    const lat = Number(row.lat);
    const lon = Number(row.lon);
    const url = String(row.url || '').trim();
    if (
      !id ||
      seen.has(id) ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      !isPinnedColombiaUrl(url)
    ) {
      continue;
    }
    seen.add(id);
    sources.push({
      id,
      name: String(row.name || id)
        .trim()
        .slice(0, 180),
      city: String(row.city || 'Colombia')
        .trim()
        .slice(0, 80),
      provider: String(row.provider || 'Colombia Public CCTV').trim(),
      category: String(row.category || 'hazard')
        .trim()
        .toLowerCase(),
      lat,
      lon,
      headingDeg: Number.isFinite(Number(row.headingDeg))
        ? Number(row.headingDeg)
        : undefined,
      headingConfidence: 'medium',
      feedType: 'image',
      sourceKind: 'colombia-public',
      url,
      snapshotUrl: url,
      sourceUrl: String(row.sourceUrl || ''),
      frameRefreshMs: Number.isFinite(Number(row.frameRefreshMs))
        ? Number(row.frameRefreshMs)
        : 120_000,
      credit: String(row.credit || '').trim(),
      license: String(row.license || '').trim(),
    });
  }

  if (sources.length) {
    console.log(`[CCTV] Loaded Colombia public cameras: ${sources.length}`);
  }
  return sources;
}
