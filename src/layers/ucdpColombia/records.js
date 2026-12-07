/**
 * @module layers/ucdpColombia/records
 * @description Pure RFC 4180 CSV parser and record normalizer for local UCDP
 * Georeferenced Event Dataset (GED) Colombia files. Preserves all original
 * columns in `raw` while validating typed spatial, temporal and fatality
 * fields and excluding geographically incongruent rows.
 *
 * Portable: no DOM, browser globals, Cesium or Node dependencies.
 */

/**
 * Valid geographic bounding box for Colombia (from Leticia to San Andrés &
 * Providencia and Guainía). Rows outside these bounds (for example, sign-error
 * longitudes in the Eastern Hemisphere) are excluded as incongruent.
 */
export const COLOMBIA_GEO_BOUNDS = Object.freeze({
  west: -83,
  south: -5,
  east: -65,
  north: 14,
});

/** Minimum columns required to recognize a UCDP GED CSV file. */
export const REQUIRED_UCDP_COLUMNS = Object.freeze([
  'id',
  'year',
  'type_of_violence',
  'latitude',
  'longitude',
  'date_start',
  'best',
]);

const VALID_VIOLENCE_TYPES = new Set([1, 2, 3]);
const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * Parse an RFC 4180 CSV document into an array of string rows.
 * Handles UTF-8 BOM, CRLF/LF line endings, escaped double quotes (`""`),
 * and multi-line quoted fields (common in UCDP `source_article`).
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCsvRows(text) {
  if (typeof text !== 'string' || !text.length) return [];
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function cleanText(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

/**
 * Strip English administrative suffixes ("municipality", "department") from
 * UCDP geographic display labels while leaving `raw` CSV columns untouched.
 * @param {string|null|undefined} value
 * @returns {string}
 */
export function cleanAdminName(value) {
  const text = cleanText(value);
  if (!text) return '';
  const cleaned = text
    .replace(/\s+(?:municipality|department)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || text;
}

function parseOptionalInt(value) {
  const s = cleanText(value);
  if (!s) return null;
  const n = Number(s);
  return Number.isInteger(n) ? n : null;
}

function parseNonNegativeInt(value) {
  const n = parseOptionalInt(value);
  return n !== null && n >= 0 ? n : 0;
}

function parseIsoDate(value) {
  const match = ISO_DATE_PREFIX.exec(cleanText(value));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const timeMs = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(timeMs)) return null;
  const check = new Date(timeMs);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    iso: `${match[1]}-${match[2]}-${match[3]}`,
    year,
    month,
    day,
    timeMs,
  };
}

function withinBounds(lat, lon, bounds) {
  if (!bounds) return true;
  return (
    lat >= bounds.south &&
    lat <= bounds.north &&
    lon >= bounds.west &&
    lon <= bounds.east
  );
}

/**
 * Validate and normalize a complete UCDP GED Colombia CSV snapshot.
 *
 * Returns `null` when the CSV is empty or missing required UCDP columns.
 * Rows with coordinates outside valid global or Colombia bounds are excluded
 * as incongruent (`stats.excludedIncongruent`), keeping map, heatmap and
 * temporal charts consistent without anomalies.
 *
 * @param {string} text Raw CSV text.
 * @param {{bounds?: {west: number, south: number, east: number, north: number}|null}} [options]
 * @returns {{
 *   events: Array<object>,
 *   columns: readonly string[],
 *   stats: {
 *     totalRows: number,
 *     accepted: number,
 *     excludedIncongruent: number,
 *     excludedInvalid: number,
 *     excludedDuplicate: number,
 *   }
 * }|null}
 */
export function normalizeUcdpColombiaCsv(
  text,
  { bounds = COLOMBIA_GEO_BOUNDS } = {},
) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const rows = parseCsvRows(text);
  if (rows.length < 2) return null;

  const columns = rows[0].map((col) => col.trim());
  const indexByCol = new Map();
  for (let i = 0; i < columns.length; i += 1) {
    if (!columns[i] || indexByCol.has(columns[i])) return null;
    indexByCol.set(columns[i], i);
  }
  for (const required of REQUIRED_UCDP_COLUMNS) {
    if (!indexByCol.has(required)) return null;
  }

  // HDX exports sometimes insert an HXL hashtag metadata row on line 2.
  const hasHxlRow = Boolean(
    rows[1]?.length &&
    rows[1].every((cell) => {
      const trimmed = cell.trim();
      return trimmed === '' || trimmed.startsWith('#');
    }) &&
    rows[1].some((cell) => cell.trim().startsWith('#')),
  );
  const startIndex = hasHxlRow ? 2 : 1;

  const events = [];
  const seenIds = new Set();
  let totalRows = 0;
  let excludedIncongruent = 0;
  let excludedInvalid = 0;
  let excludedDuplicate = 0;

  const col = (row, name) => {
    const idx = indexByCol.get(name);
    return idx === undefined ? '' : (row[idx] ?? '');
  };

  for (let r = startIndex; r < rows.length; r += 1) {
    const row = rows[r];
    if (row.length === 1 && row[0].trim() === '') continue;
    totalRows += 1;

    if (row.length !== columns.length) {
      excludedInvalid += 1;
      continue;
    }

    const id = cleanText(col(row, 'id'));
    const lat = Number(cleanText(col(row, 'latitude')));
    const lon = Number(cleanText(col(row, 'longitude')));
    const year = parseOptionalInt(col(row, 'year'));
    const typeOfViolence = parseOptionalInt(col(row, 'type_of_violence'));
    const parsedStart = parseIsoDate(col(row, 'date_start'));

    if (
      !id ||
      year === null ||
      year < 1900 ||
      year > 2100 ||
      !VALID_VIOLENCE_TYPES.has(typeOfViolence) ||
      !parsedStart
    ) {
      excludedInvalid += 1;
      continue;
    }

    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180 ||
      !withinBounds(lat, lon, bounds)
    ) {
      excludedIncongruent += 1;
      continue;
    }

    if (seenIds.has(id)) {
      excludedDuplicate += 1;
      continue;
    }
    seenIds.add(id);

    const parsedEnd = parseIsoDate(col(row, 'date_end'));
    const raw = Object.create(null);
    for (let i = 0; i < columns.length; i += 1) {
      raw[columns[i]] = row[i];
    }

    const whereCoordinates = cleanAdminName(col(row, 'where_coordinates'));
    const whereDescription = cleanAdminName(col(row, 'where_description'));
    const adm1 = cleanAdminName(col(row, 'adm_1'));
    const adm2 = cleanAdminName(col(row, 'adm_2'));
    const country = cleanText(col(row, 'country'));
    const place =
      whereCoordinates || whereDescription || adm2 || adm1 || country || null;
    const rawSourcesCount = parseOptionalInt(col(row, 'number_of_sources'));
    const month = parsedStart.month;
    const ym = `${year}-${String(month).padStart(2, '0')}`;

    events.push({
      id,
      stableId: id,
      sourceId: 'ucdp',
      sourceLabel: 'UCDP GED',
      relid: cleanText(col(row, 'relid')) || null,
      year,
      month,
      ym,
      dateStart: parsedStart.iso,
      dateEnd: parsedEnd ? parsedEnd.iso : null,
      timeMs: parsedStart.timeMs,
      typeOfViolence,
      conflictName: cleanText(col(row, 'conflict_name')) || null,
      dyadName: cleanText(col(row, 'dyad_name')) || null,
      sideA: cleanText(col(row, 'side_a')) || null,
      sideB: cleanText(col(row, 'side_b')) || null,
      place,
      adm1: adm1 || null,
      adm2: adm2 || null,
      whereCoordinates: whereCoordinates || null,
      whereDescription: whereDescription || null,
      wherePrec: parseOptionalInt(col(row, 'where_prec')),
      datePrec: parseOptionalInt(col(row, 'date_prec')),
      eventClarity: parseOptionalInt(col(row, 'event_clarity')),
      lat,
      lon,
      coordKey: `${lat.toFixed(6)},${lon.toFixed(6)}`,
      best: parseNonNegativeInt(col(row, 'best')),
      low: parseNonNegativeInt(col(row, 'low')),
      high: parseNonNegativeInt(col(row, 'high')),
      deathsA: parseNonNegativeInt(col(row, 'deaths_a')),
      deathsB: parseNonNegativeInt(col(row, 'deaths_b')),
      deathsCivilians: parseNonNegativeInt(col(row, 'deaths_civilians')),
      deathsUnknown: parseNonNegativeInt(col(row, 'deaths_unknown')),
      numberOfSources:
        rawSourcesCount !== null && rawSourcesCount >= 0
          ? rawSourcesCount
          : null,
      sourceArticle: cleanText(col(row, 'source_article')) || null,
      sourceOffice: cleanText(col(row, 'source_office')) || null,
      sourceDate: cleanText(col(row, 'source_date')) || null,
      sourceHeadline: cleanText(col(row, 'source_headline')) || null,
      sourceOriginal: cleanText(col(row, 'source_original')) || null,
      raw: Object.freeze(raw),
    });
  }

  return {
    events,
    columns: Object.freeze(columns),
    stats: Object.freeze({
      totalRows,
      accepted: events.length,
      excludedIncongruent,
      excludedInvalid,
      excludedDuplicate,
    }),
  };
}
