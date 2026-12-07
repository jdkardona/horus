/**
 * @module server/providers/conflictColombia
 * @description Local Vite dev-server endpoint for refreshing official
 * Colombia armed-conflict datasets (`datos.gov.co` MinDefensa & HDX UCDP)
 * into `public/data/` directly from the Data Layers panel.
 */

import { readRequestBody } from './common/request.js';
import {
  CONFLICT_SOURCE_IDS,
  readSourcesManifest,
  updateConflictSource,
  updateDivipolaCatalog,
} from './conflictColombiaUpdater.js';

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

export function conflictColombiaProxy({ dataDir, fetchImpl } = {}) {
  const inflight = new Map();

  function install(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = (req.url || '').split('?')[0];
      if (url === '/api/conflict-colombia/status' && req.method === 'GET') {
        try {
          const manifest = await readSourcesManifest(dataDir);
          sendJson(res, 200, { ok: true, manifest });
        } catch (error) {
          sendJson(res, 500, {
            ok: false,
            error: error?.message || 'Failed to read conflict sources status',
          });
        }
        return;
      }

      if (url !== '/api/conflict-colombia/refresh') return next();
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Method not allowed' });
        return;
      }

      let body = {};
      try {
        const raw = await readRequestBody(req, 16 * 1024);
        body = raw ? JSON.parse(raw) : {};
      } catch {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON request body' });
        return;
      }

      const sourceId = String(body?.sourceId || '').trim();
      const targets =
        sourceId === 'all'
          ? [...CONFLICT_SOURCE_IDS]
          : CONFLICT_SOURCE_IDS.includes(sourceId)
            ? [sourceId]
            : [];
      if (!targets.length) {
        sendJson(res, 400, {
          ok: false,
          error: `Unknown conflict source: ${sourceId || '(empty)'}`,
        });
        return;
      }

      try {
        const results = [];
        const manifest = await readSourcesManifest(dataDir);
        const needsDivipola =
          !manifest.divipola &&
          targets.some(
            (id) => id.startsWith('mindefensa-') || id === 'cnmh-sievcac',
          );
        if (needsDivipola) {
          await updateDivipolaCatalog({ dataDir, fetchImpl });
        }

        for (const id of targets) {
          let job = inflight.get(id);
          if (!job) {
            job = updateConflictSource(id, { dataDir, fetchImpl }).finally(
              () => {
                inflight.delete(id);
              },
            );
            inflight.set(id, job);
          }
          results.push(await job);
        }

        sendJson(res, 200, {
          ok: true,
          updated: results,
          entry: results.length === 1 ? results[0] : null,
        });
      } catch (error) {
        sendJson(res, 502, {
          ok: false,
          error: error?.message || 'Conflict dataset refresh failed',
        });
      }
    });
  }

  return {
    name: 'conflict-colombia-proxy',
    configureServer: install,
  };
}
