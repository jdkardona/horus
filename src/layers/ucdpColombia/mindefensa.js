/**
 * @module layers/ucdpColombia/mindefensa
 * @description Pure normalizers for official Ministerio de Defensa Nacional
 * CSV datasets from `datos.gov.co` (Terrorismo `yi5j-5fe9` and Afectación de
 * Miembros de la Fuerza Pública `8rpn-wpty`), geocoded offline against the
 * official DANE DIVIPOLA municipality catalog (`colombia-divipola.json`).
 *
 * Pure: no DOM, Cesium, Vue or Node imports.
 */

import {
  COLOMBIA_GEO_BOUNDS,
  cleanAdminName,
  parseCsvRows,
} from './records.js';

const ISO_DATE_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function padDaneCode(value, digits = 5) {
  const raw = String(value ?? '').replace(/\D+/g, '');
  if (!raw) return '';
  return raw.length >= digits
    ? raw.slice(0, digits)
    : raw.padStart(digits, '0');
}

function toTitleCaseSpanish(value) {
  const text = cleanText(value);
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

function parsePositiveInt(value, fallback = 0) {
  const n = Number(cleanText(value));
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function parseIsoDate(value) {
  const match = ISO_DATE_PREFIX.exec(cleanText(value));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    year < 1900 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const timeMs = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(timeMs)) return null;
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

function resolveMunicipality(divipola, codMuni, rawMunicipio, rawDepartamento) {
  const code = padDaneCode(codMuni, 5);
  const entry = code ? divipola?.byCode?.[code] : null;
  if (entry && Number.isFinite(entry.lat) && Number.isFinite(entry.lon)) {
    return {
      lat: entry.lat,
      lon: entry.lon,
      municipio:
        cleanAdminName(entry.municipio) || toTitleCaseSpanish(rawMunicipio),
      departamento:
        cleanAdminName(entry.departamento) ||
        toTitleCaseSpanish(rawDepartamento),
      daneCode: code,
    };
  }
  return null;
}

function normalizeMindefensaCommon(
  csvText,
  { divipola, bounds = COLOMBIA_GEO_BOUNDS, requiredColumns, mapRow },
) {
  if (typeof csvText !== 'string' || !csvText.trim()) return null;
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return null;

  const columns = rows[0].map((c) => c.trim());
  const indexByCol = new Map();
  for (let i = 0; i < columns.length; i += 1) {
    const key = columns[i].toLowerCase();
    if (!key || indexByCol.has(key)) return null;
    indexByCol.set(key, i);
  }
  for (const req of requiredColumns) {
    if (!indexByCol.has(req)) return null;
  }

  const col = (row, name) => {
    const idx = indexByCol.get(name);
    return idx === undefined ? '' : (row[idx] ?? '');
  };

  const events = [];
  let totalRows = 0;
  let excludedInvalid = 0;
  let excludedUngeocoded = 0;

  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    if (row.length === 1 && row[0].trim() === '') continue;
    totalRows += 1;
    if (row.length !== columns.length) {
      excludedInvalid += 1;
      continue;
    }

    const parsedDate = parseIsoDate(col(row, 'fecha_hecho'));
    if (!parsedDate) {
      excludedInvalid += 1;
      continue;
    }

    const geo = resolveMunicipality(
      divipola,
      col(row, 'cod_muni'),
      col(row, 'municipio'),
      col(row, 'departamento'),
    );
    if (!geo || !withinBounds(geo.lat, geo.lon, bounds)) {
      excludedUngeocoded += 1;
      continue;
    }

    const raw = Object.create(null);
    for (let i = 0; i < columns.length; i += 1) {
      raw[columns[i]] = row[i];
    }

    const event = mapRow({
      rowNumber: r,
      parsedDate,
      geo,
      col: (name) => col(row, name),
      raw: Object.freeze(raw),
    });
    if (event) events.push(event);
  }

  return {
    events,
    columns: Object.freeze(columns),
    stats: Object.freeze({
      totalRows,
      accepted: events.length,
      excludedInvalid,
      excludedUngeocoded,
    }),
  };
}

/**
 * Normalize MinDefensa `TERRORISMO` (`yi5j-5fe9`) CSV rows into the canonical
 * Colombia conflict event schema.
 */
export function normalizeMindefensaTerrorismoCsv(
  csvText,
  { divipola = null, bounds = COLOMBIA_GEO_BOUNDS } = {},
) {
  return normalizeMindefensaCommon(csvText, {
    divipola,
    bounds,
    requiredColumns: [
      'fecha_hecho',
      'cod_muni',
      'departamento',
      'municipio',
      'cantidad',
    ],
    mapRow({ rowNumber, parsedDate, geo, col, raw }) {
      const cantidad = parsePositiveInt(col('cantidad'), 1);
      const zonaRaw = cleanText(col('zona'));
      const zona = zonaRaw ? toTitleCaseSpanish(zonaRaw) : null;
      const ym = `${parsedDate.year}-${String(parsedDate.month).padStart(2, '0')}`;
      const id = `mdn-terr:${rowNumber}`;
      const headline = zona
        ? `Terrorismo · ${cantidad} (${zona})`
        : `Terrorismo · ${cantidad}`;

      return {
        id,
        stableId: id,
        sourceId: 'mindefensa-terrorismo',
        sourceLabel: 'MinDefensa · Terrorism',
        relid: null,
        year: parsedDate.year,
        month: parsedDate.month,
        ym,
        dateStart: parsedDate.iso,
        dateEnd: parsedDate.iso,
        timeMs: parsedDate.timeMs,
        typeOfViolence: 3,
        conflictName: 'Terrorism (MinDefensa)',
        dyadName: null,
        sideA: null,
        sideB: null,
        place: geo.municipio || geo.departamento || null,
        adm1: geo.departamento || null,
        adm2: geo.municipio || null,
        whereCoordinates: geo.municipio || null,
        whereDescription: zona ? `Zona ${zona}` : null,
        wherePrec: null,
        datePrec: null,
        eventClarity: null,
        lat: geo.lat,
        lon: geo.lon,
        coordKey: `${geo.lat.toFixed(6)},${geo.lon.toFixed(6)}`,
        best: 0,
        low: null,
        high: null,
        deathsA: 0,
        deathsB: 0,
        deathsCivilians: 0,
        deathsUnknown: 0,
        reportedQuantity: cantidad,
        woundedCount: 0,
        numberOfSources: 1,
        sourceArticle:
          'Ministerio de Defensa Nacional — TERRORISMO (datos.gov.co/d/yi5j-5fe9)',
        sourceOffice: 'Ministerio de Defensa Nacional',
        sourceDate: parsedDate.iso,
        sourceHeadline: headline,
        sourceOriginal: 'datos.gov.co (yi5j-5fe9)',
        raw,
      };
    },
  });
}

/**
 * Normalize MinDefensa `AFECTACIÓN DE MIEMBROS DE LA FUERZA PÚBLICA` (`8rpn-wpty`)
 * CSV rows into the canonical Colombia conflict event schema.
 *
 * Rows with `accion === 'ASESINADO'` contribute to `best` and `deathsA`
 * (military fatalities), whereas `HERIDO` rows record `woundedCount` with
 * `best: 0` so fatalities charts are never inflated with non-lethal injuries.
 */
export function normalizeMindefensaFuerzaPublicaCsv(
  csvText,
  { divipola = null, bounds = COLOMBIA_GEO_BOUNDS } = {},
) {
  return normalizeMindefensaCommon(csvText, {
    divipola,
    bounds,
    requiredColumns: [
      'fecha_hecho',
      'cod_muni',
      'departamento',
      'municipio',
      'accion',
      'cantidad',
    ],
    mapRow({ rowNumber, parsedDate, geo, col, raw }) {
      const cantidad = parsePositiveInt(col('cantidad'), 1);
      const accionRaw = cleanText(col('accion'));
      const accionUpper = accionRaw.toUpperCase();
      const isKilled =
        accionUpper.includes('ASESIN') ||
        accionUpper.includes('MUERT') ||
        accionUpper.includes('FALLEC');
      const ym = `${parsedDate.year}-${String(parsedDate.month).padStart(2, '0')}`;
      const id = `mdn-fp:${rowNumber}`;
      const accionLabel = toTitleCaseSpanish(accionRaw || 'Afectación');
      const deaths = isKilled ? cantidad : 0;
      const wounded = isKilled ? 0 : cantidad;

      return {
        id,
        stableId: id,
        sourceId: 'mindefensa-fuerza-publica',
        sourceLabel: 'MinDefensa · Public Force',
        relid: null,
        year: parsedDate.year,
        month: parsedDate.month,
        ym,
        dateStart: parsedDate.iso,
        dateEnd: parsedDate.iso,
        timeMs: parsedDate.timeMs,
        typeOfViolence: 1,
        conflictName: isKilled
          ? 'Public Force — Killed in action'
          : 'Public Force — Wounded in action',
        dyadName: null,
        sideA: 'Government of Colombia',
        sideB: null,
        place: geo.municipio || geo.departamento || null,
        adm1: geo.departamento || null,
        adm2: geo.municipio || null,
        whereCoordinates: geo.municipio || null,
        whereDescription: accionLabel,
        wherePrec: null,
        datePrec: null,
        eventClarity: null,
        lat: geo.lat,
        lon: geo.lon,
        coordKey: `${geo.lat.toFixed(6)},${geo.lon.toFixed(6)}`,
        best: deaths,
        low: isKilled ? deaths : null,
        high: isKilled ? deaths : null,
        deathsA: deaths,
        deathsB: 0,
        deathsCivilians: 0,
        deathsUnknown: 0,
        reportedQuantity: cantidad,
        woundedCount: wounded,
        numberOfSources: 1,
        sourceArticle:
          'Ministerio de Defensa Nacional — AFECTACIÓN DE MIEMBROS DE LA FUERZA PÚBLICA (datos.gov.co/d/8rpn-wpty)',
        sourceOffice: 'Ministerio de Defensa Nacional',
        sourceDate: parsedDate.iso,
        sourceHeadline: `${accionLabel} · ${cantidad} (Fuerza Pública)`,
        sourceOriginal: 'datos.gov.co (8rpn-wpty)',
        raw,
      };
    },
  });
}
