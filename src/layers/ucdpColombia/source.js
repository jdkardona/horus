/**
 * @module layers/ucdpColombia/source
 * @description Portable multi-source snapshot loader for Colombia Armed
 * Conflict datasets:
 *  - UCDP GED Colombia (`/data/ucdp-colombia.csv`)
 *  - MinDefensa Terrorismo (`/data/mindefensa-terrorismo.csv`, geocoded via DIVIPOLA)
 *  - MinDefensa Fuerza Pública (`/data/mindefensa-fuerza-publica.csv`, geocoded via DIVIPOLA)
 *  - Manifest (`/data/conflict-colombia-sources.json`) carrying `updatedAt` and
 *    `latestEventDate` per source.
 *
 * Caches the combined parsed dataset per source instance and supports
 * on-demand refresh via the local `/api/conflict-colombia/refresh` endpoint.
 *
 * Portable: no DOM, rendering or Node imports; acquisition starts only on call.
 */

import { COLOMBIA_GEO_BOUNDS, normalizeUcdpColombiaCsv } from './records.js';
import {
  normalizeCnmhSievcacCsv,
  normalizeMindefensaFuerzaPublicaCsv,
  normalizeMindefensaMasacresCsv,
  normalizeMindefensaTerrorismoCsv,
} from './mindefensa.js';

export const DEFAULT_UCDP_COLOMBIA_URL = '/data/ucdp-colombia.csv';
export const DEFAULT_DIVIPOLA_URL = '/data/colombia-divipola.json';
export const DEFAULT_MINDEFENSA_TERRORISMO_URL =
  '/data/mindefensa-terrorismo.csv';
export const DEFAULT_MINDEFENSA_FUERZA_PUBLICA_URL =
  '/data/mindefensa-fuerza-publica.csv';
export const DEFAULT_MINDEFENSA_MASACRES_URL = '/data/mindefensa-masacres.csv';
export const DEFAULT_CNMH_SIEVCAC_URL =
  '/data/cnmh-sievcac-acciones-belicas.csv';
export const DEFAULT_CONFLICT_MANIFEST_URL =
  '/data/conflict-colombia-sources.json';
export const DEFAULT_CONFLICT_REFRESH_URL = '/api/conflict-colombia/refresh';

function withCacheBust(url, cacheBust) {
  if (!cacheBust) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}t=${cacheBust}`;
}

async function fetchOptionalText(fetchImpl, url, signal, cacheBust) {
  if (!url) return null;
  try {
    const res = await fetchImpl(withCacheBust(url, cacheBust), { signal });
    if (!res?.ok) return null;
    return await res.text();
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

async function fetchOptionalJson(fetchImpl, url, signal, cacheBust) {
  if (!url) return null;
  try {
    const res = await fetchImpl(withCacheBust(url, cacheBust), { signal });
    if (!res?.ok) return null;
    if (typeof res.json === 'function') return await res.json();
    const text = typeof res.text === 'function' ? await res.text() : '';
    return text ? JSON.parse(text) : null;
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

function latestEventDateOf(events) {
  let latest = null;
  for (let i = 0; i < events.length; i += 1) {
    const d = events[i]?.dateStart;
    if (d && (!latest || d > latest)) latest = d;
  }
  return latest;
}

/**
 * Create a portable multi-source snapshot source for Colombia Armed Conflict.
 * When callers pass a custom `url` without auxiliary source URLs (e.g.
 * single-source tests), auxiliary MinDefensa fetches are skipped unless
 * explicitly provided.
 */
export function createUcdpColombiaSource({
  url = DEFAULT_UCDP_COLOMBIA_URL,
  divipolaUrl,
  terrorismoUrl,
  fuerzaPublicaUrl,
  masacresUrl,
  cnmhSievcacUrl,
  manifestUrl,
  refreshUrl = DEFAULT_CONFLICT_REFRESH_URL,
  includeAuxiliary,
  fetchImpl = (...args) => globalThis.fetch(...args),
  bounds = COLOMBIA_GEO_BOUNDS,
} = {}) {
  const useDefaultAux =
    includeAuxiliary !== undefined
      ? Boolean(includeAuxiliary)
      : url === DEFAULT_UCDP_COLOMBIA_URL;
  const resolvedDivipola =
    divipolaUrl !== undefined
      ? divipolaUrl
      : useDefaultAux
        ? DEFAULT_DIVIPOLA_URL
        : null;
  const resolvedTerrorismo =
    terrorismoUrl !== undefined
      ? terrorismoUrl
      : useDefaultAux
        ? DEFAULT_MINDEFENSA_TERRORISMO_URL
        : null;
  const resolvedFuerzaPublica =
    fuerzaPublicaUrl !== undefined
      ? fuerzaPublicaUrl
      : useDefaultAux
        ? DEFAULT_MINDEFENSA_FUERZA_PUBLICA_URL
        : null;
  const resolvedMasacres =
    masacresUrl !== undefined
      ? masacresUrl
      : useDefaultAux
        ? DEFAULT_MINDEFENSA_MASACRES_URL
        : null;
  const resolvedCnmhSievcac =
    cnmhSievcacUrl !== undefined
      ? cnmhSievcacUrl
      : useDefaultAux
        ? DEFAULT_CNMH_SIEVCAC_URL
        : null;
  const resolvedManifest =
    manifestUrl !== undefined
      ? manifestUrl
      : useDefaultAux
        ? DEFAULT_CONFLICT_MANIFEST_URL
        : null;

  let cached = null;

  async function loadSnapshot({ signal, force = false, cacheBust = 0 } = {}) {
    signal?.throwIfAborted();
    if (cached && !force) return cached;

    const ucdpPromise = fetchImpl(withCacheBust(url, cacheBust), {
      signal,
    }).then(async (response) => {
      if (!response.ok) {
        throw new Error(`UCDP Colombia HTTP ${response.status}`);
      }
      return await response.text();
    });

    const [
      ucdpCsv,
      divipola,
      manifest,
      terrorismoCsv,
      fuerzaPublicaCsv,
      masacresCsv,
      cnmhSievcacCsv,
    ] = await Promise.all([
      ucdpPromise,
      fetchOptionalJson(fetchImpl, resolvedDivipola, signal, cacheBust),
      fetchOptionalJson(fetchImpl, resolvedManifest, signal, cacheBust),
      fetchOptionalText(fetchImpl, resolvedTerrorismo, signal, cacheBust),
      fetchOptionalText(fetchImpl, resolvedFuerzaPublica, signal, cacheBust),
      fetchOptionalText(fetchImpl, resolvedMasacres, signal, cacheBust),
      fetchOptionalText(fetchImpl, resolvedCnmhSievcac, signal, cacheBust),
    ]);

    signal?.throwIfAborted();

    const ucdpParsed = normalizeUcdpColombiaCsv(ucdpCsv, { bounds });
    if (!ucdpParsed) {
      throw new Error('Malformed UCDP Colombia CSV dataset');
    }

    const terrParsed =
      terrorismoCsv && divipola
        ? normalizeMindefensaTerrorismoCsv(terrorismoCsv, { divipola, bounds })
        : null;
    const fpParsed =
      fuerzaPublicaCsv && divipola
        ? normalizeMindefensaFuerzaPublicaCsv(fuerzaPublicaCsv, {
            divipola,
            bounds,
          })
        : null;
    const masacresParsed =
      masacresCsv && divipola
        ? normalizeMindefensaMasacresCsv(masacresCsv, { divipola, bounds })
        : null;
    const cnmhParsed = cnmhSievcacCsv
      ? normalizeCnmhSievcacCsv(cnmhSievcacCsv, { divipola, bounds })
      : null;

    const allEvents = [
      ...ucdpParsed.events,
      ...(terrParsed?.events ?? []),
      ...(fpParsed?.events ?? []),
      ...(masacresParsed?.events ?? []),
      ...(cnmhParsed?.events ?? []),
    ];

    const manifestSources = manifest?.sources ?? {};
    const buildMeta = (id, parsed) => {
      const m = manifestSources[id] ?? null;
      const events = parsed?.events ?? [];
      return Object.freeze({
        id,
        available: Boolean(parsed && events.length > 0),
        count: events.length,
        updatedAt: m?.updatedAt ?? null,
        latestEventDate: m?.latestEventDate ?? latestEventDateOf(events),
        sourceUrl: m?.sourceUrl ?? null,
      });
    };

    const snapshot = {
      events: allEvents,
      columns: ucdpParsed.columns,
      stats: Object.freeze({
        ...ucdpParsed.stats,
        accepted: allEvents.length,
        totalRows:
          ucdpParsed.stats.totalRows +
          (terrParsed?.stats.totalRows ?? 0) +
          (fpParsed?.stats.totalRows ?? 0) +
          (masacresParsed?.stats.totalRows ?? 0) +
          (cnmhParsed?.stats.totalRows ?? 0),
      }),
      sourceMeta: Object.freeze({
        ucdp: buildMeta('ucdp', ucdpParsed),
        'mindefensa-terrorismo': buildMeta('mindefensa-terrorismo', terrParsed),
        'mindefensa-fuerza-publica': buildMeta(
          'mindefensa-fuerza-publica',
          fpParsed,
        ),
        'mindefensa-masacres': buildMeta('mindefensa-masacres', masacresParsed),
        'cnmh-sievcac': buildMeta('cnmh-sievcac', cnmhParsed),
      }),
    };

    cached = snapshot;
    return snapshot;
  }

  return {
    label: 'Colombia Armed Conflict',

    /**
     * Load, validate and normalize all configured Colombia conflict datasets.
     * @param {{signal?: AbortSignal, force?: boolean}} [options]
     */
    getSnapshot(options = {}) {
      return loadSnapshot(options);
    },

    /**
     * Ask the local dev-server endpoint to re-download one source (`sourceId`)
     * from `datos.gov.co` or HDX into `public/data/`, then reload the cached
     * snapshot with cache-busting.
     */
    async refreshSource(sourceId, { signal } = {}) {
      signal?.throwIfAborted();
      if (!refreshUrl) {
        throw new Error('Refresh endpoint is not configured');
      }
      const res = await fetchImpl(refreshUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId }),
        signal,
      });
      if (!res?.ok) {
        let message = `Refresh failed (HTTP ${res?.status ?? 0})`;
        try {
          const payload = await res.json();
          if (payload?.error) message = payload.error;
        } catch {
          // Keep HTTP message.
        }
        throw new Error(message);
      }
      cached = null;
      return await loadSnapshot({
        signal,
        force: true,
        cacheBust: Date.now(),
      });
    },

    /** Drop any cached snapshot (useful for tests or manual reload). */
    clearCache() {
      cached = null;
    },
  };
}
