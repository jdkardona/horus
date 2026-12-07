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
        militaryDeaths: deaths,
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

/**
 * Normalize MinDefensa `MASACRES` (`u8eq-92tb`) CSV rows into the canonical
 * Colombia conflict event schema.
 */
export function normalizeMindefensaMasacresCsv(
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
      'casos',
      'victimas',
    ],
    mapRow({ rowNumber, parsedDate, geo, col, raw }) {
      const casos = parsePositiveInt(col('casos'), 1);
      const victimas = parsePositiveInt(col('victimas'), 0);
      const zonaRaw = cleanText(col('zona'));
      const zona = zonaRaw ? toTitleCaseSpanish(zonaRaw) : null;
      const ym = `${parsedDate.year}-${String(parsedDate.month).padStart(2, '0')}`;
      const id = `mdn-mas:${rowNumber}`;

      return {
        id,
        stableId: id,
        sourceId: 'mindefensa-masacres',
        sourceLabel: 'MinDefensa · Massacres',
        relid: null,
        year: parsedDate.year,
        month: parsedDate.month,
        ym,
        dateStart: parsedDate.iso,
        dateEnd: parsedDate.iso,
        timeMs: parsedDate.timeMs,
        typeOfViolence: 3,
        conflictName: 'Massacre (MinDefensa)',
        dyadName: null,
        sideA: null,
        sideB: 'Civilians',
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
        best: victimas,
        low: victimas,
        high: victimas,
        deathsA: 0,
        deathsB: 0,
        deathsCivilians: victimas,
        deathsUnknown: 0,
        militaryDeaths: 0,
        reportedQuantity: casos,
        woundedCount: 0,
        numberOfSources: 1,
        sourceArticle:
          'Ministerio de Defensa Nacional — MASACRES (datos.gov.co/d/u8eq-92tb)',
        sourceOffice: 'Ministerio de Defensa Nacional',
        sourceDate: parsedDate.iso,
        sourceHeadline: `Masacre · ${victimas} víctimas`,
        sourceOriginal: 'datos.gov.co (u8eq-92tb)',
        raw,
      };
    },
  });
}

const WKT_POINT =
  /POINT\s*\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)/i;

function parseCountFloat(value) {
  const s = cleanText(value);
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function cleanActorLabel(desc, group) {
  const isBlank = (v) =>
    !v || /^(?:sin informaci[oó]n|no aplica|no identificado|ninguno)$/i.test(v);
  const d = cleanText(desc);
  const g = cleanText(group);
  if (!isBlank(d)) return toTitleCaseSpanish(d);
  if (!isBlank(g)) return toTitleCaseSpanish(g);
  return null;
}

/**
 * Normalize CNMH `SIEVCAC - Casos AB Acciones Bélicas` (`39qq-a72j`) CSV rows
 * into the canonical Colombia conflict event schema. Uses WKT `latitud_longitud`
 * directly with DIVIPOLA municipality fallback when missing or out of bounds.
 */
export function normalizeCnmhSievcacCsv(
  csvText,
  { divipola = null, bounds = COLOMBIA_GEO_BOUNDS } = {},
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
  for (const req of ['id_caso', 'a_o', 'mes', 'municipio', 'departamento']) {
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

    const year = Math.trunc(Number(cleanText(col(row, 'a_o'))));
    const month = Math.trunc(Number(cleanText(col(row, 'mes'))));
    const rawDay = Math.trunc(Number(cleanText(col(row, 'd_a'))));
    if (
      !Number.isInteger(year) ||
      year < 1950 ||
      year > 2100 ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12
    ) {
      excludedInvalid += 1;
      continue;
    }
    const day =
      Number.isInteger(rawDay) && rawDay >= 1 && rawDay <= 31 ? rawDay : 1;
    const dateStart = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const ym = `${year}-${String(month).padStart(2, '0')}`;
    const timeMs = Date.UTC(year, month - 1, day);

    const wkt = WKT_POINT.exec(col(row, 'latitud_longitud'));
    const divGeo = resolveMunicipality(
      divipola,
      col(row, 'c_digo_dane_de_municipio'),
      col(row, 'municipio'),
      col(row, 'departamento'),
    );
    let lat = wkt ? Number(wkt[2]) : NaN;
    let lon = wkt ? Number(wkt[1]) : NaN;
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      !withinBounds(lat, lon, bounds)
    ) {
      if (divGeo && withinBounds(divGeo.lat, divGeo.lon, bounds)) {
        lat = divGeo.lat;
        lon = divGeo.lon;
      } else {
        excludedUngeocoded += 1;
        continue;
      }
    }

    const municipio =
      divGeo?.municipio ||
      cleanAdminName(toTitleCaseSpanish(col(row, 'municipio'))) ||
      null;
    const departamento =
      divGeo?.departamento ||
      cleanAdminName(toTitleCaseSpanish(col(row, 'departamento'))) ||
      null;

    const g1 = cleanText(col(row, 'grupo_armado_1'));
    const g2 = cleanText(col(row, 'grupo_armado_2'));
    const isState1 =
      /agente del estado|fuerza p[uú]blica|ej[eé]rcito|polic[ií]a|armada/i.test(
        `${g1} ${col(row, 'descripci_n_grupo_armado')}`,
      );
    const isState2 =
      /agente del estado|fuerza p[uú]blica|ej[eé]rcito|polic[ií]a|armada/i.test(
        `${g2} ${col(row, 'descripci_n_grupo_armado_1')}`,
      );
    const actor1 = cleanActorLabel(col(row, 'descripci_n_grupo_armado'), g1);
    const actor2 = cleanActorLabel(col(row, 'descripci_n_grupo_armado_1'), g2);

    const stateInvolved = isState1 || isState2;
    const sideA = isState2 && !isState1 ? actor2 : actor1;
    const sideB = isState2 && !isState1 ? actor1 : actor2;
    const typeOfViolence = stateInvolved ? 1 : sideA && sideB ? 2 : 3;

    const stateDeaths = parseCountFloat(col(row, 'total_agentes_del_estado'));
    const groupDeaths = parseCountFloat(
      col(row, 'total_combatientes_de_grupos'),
    );
    const civilianDeaths = parseCountFloat(col(row, 'total_civiles'));
    const unknownDeaths = parseCountFloat(col(row, 'personas_sin_informaci_n'));
    const totalReported = parseCountFloat(
      col(row, 'total_de_v_ctimas_del_caso'),
    );
    const best =
      totalReported ||
      stateDeaths + groupDeaths + civilianDeaths + unknownDeaths;
    const woundedCount =
      parseCountFloat(col(row, 'lesionados_civiles')) +
      parseCountFloat(col(row, 'lesionados_combatientes'));

    const modalidadRaw = cleanText(col(row, 'modalidad'));
    const modalidad = modalidadRaw ? toTitleCaseSpanish(modalidadRaw) : null;
    const regionRaw = cleanText(col(row, 'regi_n'));
    const region = regionRaw ? toTitleCaseSpanish(regionRaw) : null;
    const caseId = cleanText(col(row, 'id_caso')) || String(r);
    const id = `cnmh-ab:${caseId}`;

    const raw = Object.create(null);
    for (let i = 0; i < columns.length; i += 1) {
      raw[columns[i]] = row[i];
    }

    events.push({
      id,
      stableId: id,
      sourceId: 'cnmh-sievcac',
      sourceLabel: 'CNMH · SIEVCAC Armed Actions',
      relid: cleanText(col(row, 'id_caso_relacionado')) || null,
      year,
      month,
      ym,
      dateStart,
      dateEnd: dateStart,
      timeMs,
      typeOfViolence,
      conflictName: modalidad || 'CNMH · SIEVCAC Armed Actions',
      dyadName: null,
      sideA: sideA || null,
      sideB: sideB || null,
      place: municipio || departamento || null,
      adm1: departamento,
      adm2: municipio,
      whereCoordinates: municipio,
      whereDescription: region ? `Región ${region}` : null,
      wherePrec: null,
      datePrec: rawDay >= 1 && rawDay <= 31 ? 1 : 3,
      eventClarity: null,
      lat,
      lon,
      coordKey: `${lat.toFixed(6)},${lon.toFixed(6)}`,
      best,
      low: best,
      high: best,
      deathsA: stateInvolved ? stateDeaths : groupDeaths,
      deathsB: stateInvolved ? groupDeaths : 0,
      deathsCivilians: civilianDeaths,
      deathsUnknown: unknownDeaths,
      militaryDeaths: stateDeaths,
      reportedQuantity: 1,
      woundedCount,
      numberOfSources: 1,
      sourceArticle:
        'Centro Nacional de Memoria Histórica — SIEVCAC Acciones Bélicas (datos.gov.co/d/39qq-a72j)',
      sourceOffice: 'Centro Nacional de Memoria Histórica (CNMH)',
      sourceDate: dateStart,
      sourceHeadline: modalidad || 'Acción Bélica (SIEVCAC)',
      sourceOriginal: 'datos.gov.co (39qq-a72j)',
      raw: Object.freeze(raw),
    });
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
