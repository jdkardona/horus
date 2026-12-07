#!/usr/bin/env node
/**
 * Download or refresh local armed-conflict datasets for Colombia in `public/data/`.
 *
 * Usage:
 *   node scripts/update-colombia-conflict-data.mjs --all
 *   node scripts/update-colombia-conflict-data.mjs --divipola --source mindefensa-terrorismo
 *   node scripts/update-colombia-conflict-data.mjs --source ucdp
 */

import {
  CONFLICT_SOURCE_IDS,
  syncLocalSourceMetadata,
  updateConflictSource,
  updateDivipolaCatalog,
} from '../server/providers/conflictColombiaUpdater.js';

const args = process.argv.slice(2);
const requestedSources = [];
let runAll = false;
let runDivipola = false;
let syncLocalUcdp = false;

for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg === '--all') {
    runAll = true;
    runDivipola = true;
  } else if (arg === '--divipola') {
    runDivipola = true;
  } else if (arg === '--sync-local-ucdp') {
    syncLocalUcdp = true;
  } else if (arg === '--source' && args[i + 1]) {
    requestedSources.push(args[++i]);
  }
}

const sources = runAll
  ? [...CONFLICT_SOURCE_IDS]
  : requestedSources.length
    ? requestedSources
    : ['mindefensa-terrorismo', 'mindefensa-fuerza-publica'];

if (runDivipola) {
  const div = await updateDivipolaCatalog();
  console.log(
    `[DIVIPOLA] ${div.count} municipios guardados (${div.updatedAt})`,
  );
}

if (syncLocalUcdp) {
  const ucdp = await syncLocalSourceMetadata('ucdp');
  console.log(
    `[ucdp] metadatos locales sincronizados: ${ucdp.rows} filas, último evento ${ucdp.latestEventDate}`,
  );
}

for (const id of sources) {
  const entry = await updateConflictSource(id);
  console.log(
    `[${id}] ${entry.rows} filas, último evento ${entry.latestEventDate} (actualizado ${entry.updatedAt})`,
  );
}
