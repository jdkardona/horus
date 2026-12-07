/**
 * @module layers/ucdpColombia/source
 * @description Portable snapshot source for the local UCDP Colombia CSV dataset.
 * Caches the parsed historical dataset per source instance so layer toggles do
 * not re-fetch or re-parse the multi-megabyte CSV on every enable.
 *
 * Portable: no DOM, rendering or Node imports; acquisition starts only on call.
 */

import { COLOMBIA_GEO_BOUNDS, normalizeUcdpColombiaCsv } from './records.js';

export const DEFAULT_UCDP_COLOMBIA_URL = '/data/ucdp-colombia.csv';

/**
 * Create a snapshot source backed by a local UCDP GED Colombia CSV file.
 * @param {object} [options]
 * @param {string} [options.url] Static URL served by Vite (`public/data/...`).
 * @param {typeof fetch} [options.fetchImpl] Injectable fetch implementation.
 * @param {{west: number, south: number, east: number, north: number}|null} [options.bounds]
 *   Geographic bounds used to reject incongruent coordinates.
 */
export function createUcdpColombiaSource({
  url = DEFAULT_UCDP_COLOMBIA_URL,
  fetchImpl = (...args) => globalThis.fetch(...args),
  bounds = COLOMBIA_GEO_BOUNDS,
} = {}) {
  let cached = null;

  return {
    label: 'UCDP GED Colombia',

    /**
     * Load, validate and normalize the UCDP Colombia dataset.
     * @param {{signal?: AbortSignal, force?: boolean}} [options]
     */
    async getSnapshot({ signal, force = false } = {}) {
      signal?.throwIfAborted();
      if (cached && !force) return cached;

      const response = await fetchImpl(url, { signal });
      if (!response.ok) {
        throw new Error(`UCDP Colombia HTTP ${response.status}`);
      }
      const csvText = await response.text();
      signal?.throwIfAborted();

      const parsed = normalizeUcdpColombiaCsv(csvText, { bounds });
      if (!parsed) {
        throw new Error('Malformed UCDP Colombia CSV dataset');
      }
      cached = parsed;
      return parsed;
    },

    /** Drop any cached snapshot (useful for tests or manual reload). */
    clearCache() {
      cached = null;
    },
  };
}
