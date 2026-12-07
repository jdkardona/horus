/**
 * @module server/providers/conflictColombiaUpdater
 * @description Downloads and refreshes official armed-conflict datasets for
 * Colombia into `public/data/` and keeps `conflict-colombia-sources.json`
 * updated with each source's last refresh timestamp and latest event date.
 *
 * Shared by both the CLI script (`scripts/update-colombia-conflict-data.mjs`)
 * and the local dev-server refresh endpoint (`/api/conflict-colombia/refresh`).
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_DATA_DIR = fileURLToPath(
  new URL('../../public/data', import.meta.url),
);

const DIVIPOLA_RESOURCE_ID = 'gdxc-w37w';
const HDX_UCDP_PACKAGE_URL =
  'https://data.humdata.org/api/3/action/package_show?id=ucdp-data-for-colombia';
const SOCRATA_PAGE_SIZE = 50000;

export const CONFLICT_SOURCE_SPECS = Object.freeze({
  ucdp: Object.freeze({
    id: 'ucdp',
    kind: 'hdx-ucdp',
    fileName: 'ucdp-colombia.csv',
    publicUrl: '/data/ucdp-colombia.csv',
    sourceUrl: 'https://data.humdata.org/dataset/ucdp-data-for-colombia',
    dateColumn: 'date_start',
  }),
  'mindefensa-terrorismo': Object.freeze({
    id: 'mindefensa-terrorismo',
    kind: 'socrata-csv',
    resourceId: 'yi5j-5fe9',
    fileName: 'mindefensa-terrorismo.csv',
    publicUrl: '/data/mindefensa-terrorismo.csv',
    sourceUrl: 'https://www.datos.gov.co/d/yi5j-5fe9',
    dateColumn: 'fecha_hecho',
  }),
  'mindefensa-fuerza-publica': Object.freeze({
    id: 'mindefensa-fuerza-publica',
    kind: 'socrata-csv',
    resourceId: '8rpn-wpty',
    fileName: 'mindefensa-fuerza-publica.csv',
    publicUrl: '/data/mindefensa-fuerza-publica.csv',
    sourceUrl: 'https://www.datos.gov.co/d/8rpn-wpty',
    dateColumn: 'fecha_hecho',
  }),
  'mindefensa-masacres': Object.freeze({
    id: 'mindefensa-masacres',
    kind: 'socrata-csv',
    resourceId: 'u8eq-92tb',
    fileName: 'mindefensa-masacres.csv',
    publicUrl: '/data/mindefensa-masacres.csv',
    sourceUrl: 'https://www.datos.gov.co/d/u8eq-92tb',
    dateColumn: 'fecha_hecho',
  }),
  'cnmh-sievcac': Object.freeze({
    id: 'cnmh-sievcac',
    kind: 'socrata-csv',
    resourceId: '39qq-a72j',
    fileName: 'cnmh-sievcac-acciones-belicas.csv',
    publicUrl: '/data/cnmh-sievcac-acciones-belicas.csv',
    sourceUrl: 'https://www.datos.gov.co/d/39qq-a72j',
    orderBy: 'a_o DESC, mes DESC, d_a DESC',
    splitDateColumns: Object.freeze({ year: 'a_o', month: 'mes', day: 'd_a' }),
  }),
});

export const CONFLICT_SOURCE_IDS = Object.freeze(
  Object.keys(CONFLICT_SOURCE_SPECS),
);

const MANIFEST_FILE = 'conflict-colombia-sources.json';
const DIVIPOLA_FILE = 'colombia-divipola.json';

function parseDecimal(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string') return NaN;
  const cleaned = value.trim().replace(',', '.');
  if (!cleaned) return NaN;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

function padDaneCode(value, digits = 5) {
  const raw = String(value ?? '').replace(/\D+/g, '');
  if (!raw) return '';
  return raw.length >= digits
    ? raw.slice(0, digits)
    : raw.padStart(digits, '0');
}

function toTitleCaseSpanish(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const minor = new Set([
    'de',
    'del',
    'la',
    'las',
    'los',
    'y',
    'e',
    'en',
    'el',
  ]);
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((word, idx) => {
      if (idx > 0 && minor.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

async function writeAtomic(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
}

/**
 * Scan CSV text quickly for row count and latest ISO `YYYY-MM-DD` date in the
 * named date column without loading external parsers.
 */
export function inspectCsvMetadata(
  csvText,
  dateColumn,
  splitDateColumns = null,
) {
  if (typeof csvText !== 'string' || !csvText.trim()) {
    return { rows: 0, latestEventDate: null };
  }
  const lines = csvText.split(/\r?\n/);
  if (lines.length < 2) return { rows: 0, latestEventDate: null };
  const header = lines[0]
    .replace(/^\uFEFF/, '')
    .split(',')
    .map((h) => h.replace(/^"|"$/g, '').trim().toLowerCase());
  const dateIdx = dateColumn
    ? header.indexOf(String(dateColumn).toLowerCase())
    : -1;
  const yearIdx = splitDateColumns
    ? header.indexOf(splitDateColumns.year.toLowerCase())
    : -1;
  const monthIdx = splitDateColumns
    ? header.indexOf(splitDateColumns.month.toLowerCase())
    : -1;
  const dayIdx = splitDateColumns
    ? header.indexOf(splitDateColumns.day.toLowerCase())
    : -1;
  const trackedIdx = new Set(
    [0, dateIdx, yearIdx, monthIdx, dayIdx].filter((i) => i >= 0),
  );
  const isoPattern = /(\d{4}-\d{2}-\d{2})/;

  let rows = 0;
  let latestEventDate = null;

  let inQuotes = false;
  let fieldIndex = 0;
  let currentField = '';
  let rowFields = [];
  let isHeader = true;

  const commitRow = () => {
    if (isHeader) {
      isHeader = false;
      return;
    }
    if (rowFields.length === 1 && rowFields[0].trim() === '') return;
    if (rowFields[0]?.trim().startsWith('#')) return;
    rows += 1;
    if (dateIdx >= 0 && dateIdx < rowFields.length) {
      const m = isoPattern.exec(rowFields[dateIdx] || '');
      if (m && (!latestEventDate || m[1] > latestEventDate)) {
        latestEventDate = m[1];
      }
    } else if (yearIdx >= 0 && monthIdx >= 0) {
      const y = Number(rowFields[yearIdx]);
      const m = Number(rowFields[monthIdx]);
      const d = dayIdx >= 0 ? Number(rowFields[dayIdx]) : 1;
      if (
        Number.isInteger(y) &&
        y >= 1950 &&
        y <= 2100 &&
        Number.isInteger(m) &&
        m >= 1 &&
        m <= 12
      ) {
        const safeDay = Number.isInteger(d) && d >= 1 && d <= 31 ? d : 1;
        const iso = `${y}-${String(m).padStart(2, '0')}-${String(safeDay).padStart(2, '0')}`;
        if (!latestEventDate || iso > latestEventDate) latestEventDate = iso;
      }
    }
  };

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          if (trackedIdx.has(fieldIndex) || isHeader) currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else if (trackedIdx.has(fieldIndex) || isHeader) {
        currentField += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      rowFields.push(currentField);
      currentField = '';
      fieldIndex += 1;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && csvText[i + 1] === '\n') i += 1;
      rowFields.push(currentField);
      commitRow();
      rowFields = [];
      currentField = '';
      fieldIndex = 0;
    } else if (trackedIdx.has(fieldIndex) || isHeader) {
      currentField += ch;
    }
  }
  if (currentField.length > 0 || rowFields.length > 0) {
    rowFields.push(currentField);
    commitRow();
  }

  return { rows, latestEventDate };
}

/** Read the local sources metadata manifest, returning an empty structure if absent. */
export async function readSourcesManifest(dataDir = DEFAULT_DATA_DIR) {
  try {
    const raw = await readFile(path.join(dataDir, MANIFEST_FILE), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.sources) return parsed;
  } catch {
    // Manifest not created yet.
  }
  return { divipola: null, sources: {} };
}

async function writeSourcesManifest(manifest, dataDir = DEFAULT_DATA_DIR) {
  await writeAtomic(
    path.join(dataDir, MANIFEST_FILE),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

/** Download DANE DIVIPOLA municipality centroids (`gdxc-w37w`) into `colombia-divipola.json`. */
export async function updateDivipolaCatalog({
  dataDir = DEFAULT_DATA_DIR,
  fetchImpl = globalThis.fetch,
  now = () => new Date().toISOString(),
} = {}) {
  const url = `https://www.datos.gov.co/resource/${DIVIPOLA_RESOURCE_ID}.json?$limit=5000`;
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`DIVIPOLA download failed (HTTP ${res.status})`);
  }
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error('DIVIPOLA returned an empty dataset');
  }

  const byCode = {};
  let accepted = 0;
  for (const row of rows) {
    const code = padDaneCode(row.cod_mpio, 5);
    const codDpto = padDaneCode(row.cod_dpto, 2);
    const lat = parseDecimal(row.latitud);
    const lon = parseDecimal(row.longitud);
    if (!code || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    byCode[code] = {
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      municipio: toTitleCaseSpanish(row.nom_mpio),
      departamento: toTitleCaseSpanish(row.dpto),
      codDpto,
    };
    accepted += 1;
  }

  const updatedAt = now();
  const payload = {
    sourceId: DIVIPOLA_RESOURCE_ID,
    sourceUrl: `https://www.datos.gov.co/d/${DIVIPOLA_RESOURCE_ID}`,
    updatedAt,
    count: accepted,
    byCode,
  };
  await writeAtomic(
    path.join(dataDir, DIVIPOLA_FILE),
    `${JSON.stringify(payload, null, 2)}\n`,
  );

  const manifest = await readSourcesManifest(dataDir);
  manifest.divipola = {
    file: `/data/${DIVIPOLA_FILE}`,
    updatedAt,
    count: accepted,
  };
  await writeSourcesManifest(manifest, dataDir);
  return manifest.divipola;
}

async function fetchSocrataCsv(resourceId, orderExpr, fetchImpl) {
  const chunks = [];
  let header = null;
  let offset = 0;

  while (true) {
    const url =
      `https://www.datos.gov.co/resource/${resourceId}.csv` +
      `?$limit=${SOCRATA_PAGE_SIZE}&$offset=${offset}&$order=${encodeURIComponent(orderExpr)}`;
    const res = await fetchImpl(url, { headers: { Accept: 'text/csv' } });
    if (!res.ok) {
      throw new Error(
        `datos.gov.co ${resourceId} download failed (HTTP ${res.status})`,
      );
    }
    const text = (await res.text()).replace(/^\uFEFF/, '');
    const lines = text.split(/\r?\n/).filter((line) => line.length > 0);
    if (!lines.length) break;
    if (header === null) {
      header = lines[0];
      chunks.push(header);
    }
    const dataLines = lines.slice(1);
    if (!dataLines.length) break;
    chunks.push(...dataLines);
    if (dataLines.length < SOCRATA_PAGE_SIZE) break;
    offset += SOCRATA_PAGE_SIZE;
  }

  if (!header) {
    throw new Error(`datos.gov.co ${resourceId} returned an empty CSV`);
  }
  return `${chunks.join('\n')}\n`;
}

async function fetchHdxUcdpCsv(fetchImpl) {
  const pkgRes = await fetchImpl(HDX_UCDP_PACKAGE_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!pkgRes.ok) {
    throw new Error(`HDX UCDP metadata failed (HTTP ${pkgRes.status})`);
  }
  const pkg = await pkgRes.json();
  const resources = pkg?.result?.resources || [];
  const csvResource =
    resources.find(
      (r) =>
        String(r.format || '').toLowerCase() === 'csv' &&
        /ged|conflict_data/i.test(`${r.name || ''} ${r.url || ''}`),
    ) || resources.find((r) => String(r.format || '').toLowerCase() === 'csv');
  if (!csvResource?.url) {
    throw new Error('HDX UCDP CSV resource URL not found');
  }
  const csvRes = await fetchImpl(csvResource.url, {
    headers: { Accept: 'text/csv, */*' },
  });
  if (!csvRes.ok) {
    throw new Error(`HDX UCDP CSV download failed (HTTP ${csvRes.status})`);
  }
  return await csvRes.text();
}

/**
 * Download and save one armed-conflict source (`ucdp`, `mindefensa-terrorismo`,
 * or `mindefensa-fuerza-publica`) and update `conflict-colombia-sources.json`.
 */
export async function updateConflictSource(
  sourceId,
  {
    dataDir = DEFAULT_DATA_DIR,
    fetchImpl = globalThis.fetch,
    now = () => new Date().toISOString(),
  } = {},
) {
  const spec = CONFLICT_SOURCE_SPECS[sourceId];
  if (!spec) {
    throw new Error(`Unknown conflict source: ${sourceId}`);
  }

  let csvText;
  if (spec.kind === 'socrata-csv') {
    const orderExpr = spec.orderBy || `${spec.dateColumn} DESC`;
    csvText = await fetchSocrataCsv(spec.resourceId, orderExpr, fetchImpl);
  } else if (spec.kind === 'hdx-ucdp') {
    csvText = await fetchHdxUcdpCsv(fetchImpl);
  } else {
    throw new Error(`Unsupported source kind: ${spec.kind}`);
  }

  const meta = inspectCsvMetadata(
    csvText,
    spec.dateColumn,
    spec.splitDateColumns,
  );
  if (meta.rows <= 0) {
    throw new Error(`Downloaded ${sourceId} CSV contained zero data rows`);
  }

  await writeAtomic(path.join(dataDir, spec.fileName), csvText);
  const updatedAt = now();
  const entry = {
    id: spec.id,
    file: spec.publicUrl,
    sourceUrl: spec.sourceUrl,
    updatedAt,
    latestEventDate: meta.latestEventDate,
    rows: meta.rows,
  };

  const manifest = await readSourcesManifest(dataDir);
  manifest.sources = { ...manifest.sources, [spec.id]: entry };
  await writeSourcesManifest(manifest, dataDir);
  return entry;
}

/**
 * Inspect an already-downloaded local CSV (e.g. `ucdp-colombia.csv`) and record
 * its metadata in `conflict-colombia-sources.json` without re-downloading.
 */
export async function syncLocalSourceMetadata(
  sourceId,
  { dataDir = DEFAULT_DATA_DIR, now = () => new Date().toISOString() } = {},
) {
  const spec = CONFLICT_SOURCE_SPECS[sourceId];
  if (!spec) throw new Error(`Unknown conflict source: ${sourceId}`);
  const csvText = await readFile(path.join(dataDir, spec.fileName), 'utf8');
  const meta = inspectCsvMetadata(csvText, spec.dateColumn);
  const manifest = await readSourcesManifest(dataDir);
  const existing = manifest.sources?.[spec.id];
  const entry = {
    id: spec.id,
    file: spec.publicUrl,
    sourceUrl: spec.sourceUrl,
    updatedAt: existing?.updatedAt || now(),
    latestEventDate: meta.latestEventDate,
    rows: meta.rows,
  };
  manifest.sources = { ...manifest.sources, [spec.id]: entry };
  await writeSourcesManifest(manifest, dataDir);
  return entry;
}
