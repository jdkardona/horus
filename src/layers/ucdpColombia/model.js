/**
 * @module layers/ucdpColombia/model
 * @description Pure domain and presentation model for the UCDP Colombia
 * historical armed conflict layer: violence-type taxonomy, temporal indexing,
 * Month/Year filtering, synchronized bar-chart series, hover summary and
 * full technical record mapping.
 *
 * Pure: no DOM, Cesium or Vue imports.
 */

import { englishText } from '../../i18n/marker.js';
import { cleanAdminName } from './records.js';
export {
  COLOMBIA_GEO_BOUNDS,
  REQUIRED_UCDP_COLUMNS,
  cleanAdminName,
  normalizeUcdpColombiaCsv,
  parseCsvRows,
} from './records.js';

export const UCDP_COLOMBIA_LAYER_ID = 'ucdp-colombia';
export const UCDP_COLOMBIA_OVERLAY_SOURCE_ID = 'ucdp-colombia';
export const UCDP_COLOMBIA_HOVER_SOURCE_ID = 'ucdp-colombia-hover';
export const UCDP_COLOMBIA_PICK_PREFIX = 'ucdp-colombia:';

export const UCDP_TIME_MODES = Object.freeze(['month', 'year']);
export const UCDP_CHART_METRICS = Object.freeze([
  'events',
  'fatalities',
  'military',
]);
export const UCDP_ALL_VIOLENCE_TYPES = Object.freeze([1, 2, 3]);

/**
 * Multi-source registry for the Armed Conflict (Colombia) layer.
 * Every normalized event tags `sourceId` so the timeline, heatmap, clusters
 * and Data Layers source toggles stay 100% synchronized.
 */
export const CONFLICT_SOURCES = Object.freeze({
  ucdp: Object.freeze({
    id: 'ucdp',
    label: 'UCDP GED',
    shortLabel: 'UCDP',
    provider: 'Uppsala Conflict Data Program',
  }),
  'mindefensa-terrorismo': Object.freeze({
    id: 'mindefensa-terrorismo',
    label: 'MinDefensa · Terrorism',
    shortLabel: 'MDN Terrorism',
    provider: 'Ministerio de Defensa Nacional',
  }),
  'mindefensa-fuerza-publica': Object.freeze({
    id: 'mindefensa-fuerza-publica',
    label: 'MinDefensa · Public Force',
    shortLabel: 'MDN Forces',
    provider: 'Ministerio de Defensa Nacional',
  }),
  'mindefensa-masacres': Object.freeze({
    id: 'mindefensa-masacres',
    label: 'MinDefensa · Massacres',
    shortLabel: 'MDN Massacres',
    provider: 'Ministerio de Defensa Nacional',
  }),
  'cnmh-sievcac': Object.freeze({
    id: 'cnmh-sievcac',
    label: 'CNMH · SIEVCAC Armed Actions',
    shortLabel: 'CNMH SIEVCAC',
    provider: 'Centro Nacional de Memoria Histórica',
  }),
});

export const CONFLICT_ALL_SOURCE_IDS = Object.freeze(
  Object.keys(CONFLICT_SOURCES),
);

/** Return registry metadata for a conflict source id. */
export function conflictSourceInfo(sourceId) {
  return CONFLICT_SOURCES[sourceId] || CONFLICT_SOURCES.ucdp;
}

/**
 * UCDP GED `type_of_violence` taxonomy:
 *  - 1: State-based armed conflict (crossed blades, muted terracotta coral)
 *  - 2: Non-state armed conflict (opposing arrows, muted warm ochre)
 *  - 3: One-sided violence against civilians (alert triangle, muted lavender)
 *
 * Each type has both a distinct hue and a distinct 16x16 SVG silhouette so the
 * map remains readable under colour-vision deficiency.
 */
export const UCDP_VIOLENCE_TYPES = Object.freeze({
  1: Object.freeze({
    code: 1,
    key: 'state-based',
    label: 'State-based conflict',
    shortLabel: 'State-based',
    color: '#e07a68',
    rgba: Object.freeze([224 / 255, 122 / 255, 104 / 255, 1]),
    icon: 'M3 13 L12.5 3.5 M9 3.5 H12.5 V7 M13 13 L3.5 3.5 M7 3.5 H3.5 V7',
    solid: false,
  }),
  2: Object.freeze({
    code: 2,
    key: 'non-state',
    label: 'Non-state conflict',
    shortLabel: 'Non-state',
    color: '#e2b765',
    rgba: Object.freeze([226 / 255, 183 / 255, 101 / 255, 1]),
    icon: 'M2 5.5 H12 M9.5 3 L12.5 5.5 L9.5 8 M14 10.5 H4 M6.5 8 L3.5 10.5 L6.5 13',
    solid: false,
  }),
  3: Object.freeze({
    code: 3,
    key: 'one-sided',
    label: 'One-sided violence',
    shortLabel: 'One-sided',
    color: '#a88ce0',
    rgba: Object.freeze([168 / 255, 140 / 255, 224 / 255, 1]),
    icon: 'M8 2.2 L14.4 13.4 H1.6 Z M8 6 V9.4 M8 11.4 V11.9',
    solid: false,
  }),
});

/** Short English month codes (`1..12`), localized at the UI boundary. */
export const MONTH_SHORT_LABELS = Object.freeze([
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]);

/** Return taxonomy metadata for a UCDP `type_of_violence` code. */
export function violenceTypeInfo(typeOfViolence) {
  return UCDP_VIOLENCE_TYPES[Number(typeOfViolence)] || UCDP_VIOLENCE_TYPES[1];
}

/** Build a `YYYY-MM` key from numeric year and 1-based month. */
export function yearMonthKey(year, month) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/**
 * Index normalized events once in O(N) for fast Month/Year slicing and bar
 * chart aggregation.
 * @param {Array<object>} events
 */
export function buildTemporalIndex(events = []) {
  const byYear = new Map();
  const byYearMonth = new Map();
  const departmentSet = new Set();
  let minYear = Infinity;
  let maxYear = -Infinity;
  let totalFatalities = 0;

  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    const { year, ym, adm1, best } = event;
    if (year < minYear) minYear = year;
    if (year > maxYear) maxYear = year;
    totalFatalities += best || 0;
    if (adm1) departmentSet.add(adm1);

    let yearList = byYear.get(year);
    if (!yearList) {
      yearList = [];
      byYear.set(year, yearList);
    }
    yearList.push(event);

    let ymList = byYearMonth.get(ym);
    if (!ymList) {
      ymList = [];
      byYearMonth.set(ym, ymList);
    }
    ymList.push(event);
  }

  const years = [];
  if (Number.isFinite(minYear) && Number.isFinite(maxYear)) {
    for (let y = minYear; y <= maxYear; y += 1) years.push(y);
  } else {
    minYear = null;
    maxYear = null;
  }

  const departments = [...departmentSet].sort((a, b) => a.localeCompare(b));

  return {
    events,
    byYear,
    byYearMonth,
    years,
    minYear,
    maxYear,
    departments,
    totalEvents: events.length,
    totalFatalities,
  };
}

/** Return the latest month (1..12) with events in `year`, or 1 if empty. */
function latestMonthInYear(index, year) {
  const list = index?.byYear?.get(year);
  if (!list?.length) return 1;
  let maxMonth = 1;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].month > maxMonth) maxMonth = list[i].month;
  }
  return maxMonth;
}

function normalizeViolenceTypes(candidate) {
  if (!Array.isArray(candidate)) return [...UCDP_ALL_VIOLENCE_TYPES];
  const valid = [];
  for (const item of candidate) {
    const code = Number(item);
    if (Object.hasOwn(UCDP_VIOLENCE_TYPES, code) && !valid.includes(code)) {
      valid.push(code);
    }
  }
  valid.sort((a, b) => a - b);
  return valid.length ? valid : [...UCDP_ALL_VIOLENCE_TYPES];
}

function normalizeSources(candidate) {
  if (!Array.isArray(candidate)) return [...CONFLICT_ALL_SOURCE_IDS];
  const valid = [];
  for (const item of candidate) {
    const id = String(item || '').trim();
    if (Object.hasOwn(CONFLICT_SOURCES, id) && !valid.includes(id)) {
      valid.push(id);
    }
  }
  return valid;
}

/**
 * Find the most recent `{ year, month }` containing at least one event from
 * `sources`, or `null` when none match.
 */
export function latestPeriodForSources(index, sources) {
  if (!index?.events?.length) return null;
  const allowed = Array.isArray(sources) ? new Set(sources) : null;
  let bestYear = -Infinity;
  let bestMonth = -Infinity;
  for (let i = 0; i < index.events.length; i += 1) {
    const ev = index.events[i];
    const sid = ev.sourceId || 'ucdp';
    if (allowed && !allowed.has(sid)) continue;
    if (ev.year > bestYear || (ev.year === bestYear && ev.month > bestMonth)) {
      bestYear = ev.year;
      bestMonth = ev.month;
    }
  }
  if (!Number.isFinite(bestYear) || !Number.isFinite(bestMonth)) return null;
  return { year: bestYear, month: bestMonth };
}

/**
 * Normalize layer parameters (time mode, year, month, bar-chart metric,
 * active sources and attribute filters) against the loaded temporal index.
 * Defaults to `'month'` mode on the most recent month with data.
 * @param {object} [next]
 * @param {ReturnType<typeof buildTemporalIndex>|null} [index]
 * @param {object} [previous]
 */
export function normalizeUcdpParams(next = {}, index = null, previous = {}) {
  const merged = { ...previous, ...next };
  const mode = UCDP_TIME_MODES.includes(merged.mode) ? merged.mode : 'month';
  const metric = UCDP_CHART_METRICS.includes(merged.metric)
    ? merged.metric
    : 'events';
  const sources = normalizeSources(merged.sources);

  const hasExplicitYear =
    merged.year !== undefined &&
    merged.year !== null &&
    Number.isInteger(Number(merged.year));
  const defaultYear = index?.maxYear ?? 2026;
  let year = hasExplicitYear ? Math.trunc(Number(merged.year)) : defaultYear;
  if (index?.minYear !== null && index?.maxYear !== null && index) {
    year = Math.min(index.maxYear, Math.max(index.minYear, year));
  }

  const hasExplicitMonth =
    merged.month !== undefined &&
    merged.month !== null &&
    Number.isInteger(Number(merged.month));
  const rawMonth = hasExplicitMonth
    ? Number(merged.month)
    : latestMonthInYear(index, year);
  const month =
    Number.isInteger(rawMonth) && rawMonth >= 1 && rawMonth <= 12
      ? rawMonth
      : 1;

  const violenceTypes = normalizeViolenceTypes(merged.violenceTypes);
  const department =
    typeof merged.department === 'string' &&
    merged.department !== 'all' &&
    (!index || index.departments.includes(merged.department))
      ? merged.department
      : 'all';

  const parsedMinFat = Number(merged.minFatalities);
  const minFatalities =
    Number.isFinite(parsedMinFat) && parsedMinFat > 0
      ? Math.floor(parsedMinFat)
      : 0;

  return {
    mode,
    year,
    month,
    metric,
    sources,
    violenceTypes,
    department,
    minFatalities,
  };
}

/** Whether a single event passes the non-temporal attribute filters. */
export function passesAttributeFilters(event, params) {
  if (!event) return false;
  if (Array.isArray(params.sources)) {
    const sid = event.sourceId || 'ucdp';
    if (!params.sources.includes(sid)) return false;
  }
  if (
    params.violenceTypes?.length &&
    !params.violenceTypes.includes(event.typeOfViolence)
  ) {
    return false;
  }
  if (
    params.department &&
    params.department !== 'all' &&
    event.adm1 !== params.department
  ) {
    return false;
  }
  if (params.minFatalities > 0 && (event.best || 0) < params.minFatalities) {
    return false;
  }
  return true;
}

/**
 * Filter events for the active period (`mode === 'month'` -> chosen month of
 * `year`; `mode === 'year'` -> entire `year`) and active attribute filters.
 * @param {ReturnType<typeof buildTemporalIndex>} index
 * @param {ReturnType<typeof normalizeUcdpParams>} params
 * @returns {Array<object>}
 */
export function filterEventsForPeriod(index, params) {
  if (!index?.events?.length) return [];
  const source =
    params.mode === 'month'
      ? index.byYearMonth.get(yearMonthKey(params.year, params.month)) || []
      : index.byYear.get(params.year) || [];
  if (!source.length) return [];
  const out = [];
  for (let i = 0; i < source.length; i += 1) {
    if (passesAttributeFilters(source[i], params)) out.push(source[i]);
  }
  return out;
}

/**
 * Estimate military / state-force fatalities for a UCDP event. In UCDP GED
 * Colombia, the Government of Colombia (Armed Forces / Police) is always
 * coded on Side A in state-based conflicts (`deaths_a`).
 * @param {object} event
 * @returns {number}
 */
export function militaryFatalitiesOf(event) {
  if (!event) return 0;
  if (Number.isFinite(event.militaryDeaths)) return event.militaryDeaths;
  if (/^government of\b/i.test(event.sideA || '')) return event.deathsA || 0;
  if (/^government of\b/i.test(event.sideB || '')) return event.deathsB || 0;
  return event.typeOfViolence === 1 ? event.deathsA || 0 : 0;
}

function summarizeBucket(list, params) {
  let events = 0;
  let fatalities = 0;
  let military = 0;
  if (!list?.length) return { events, fatalities, military };
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!passesAttributeFilters(item, params)) continue;
    events += 1;
    fatalities += item.best || 0;
    military += militaryFatalitiesOf(item);
  }
  return { events, fatalities, military };
}

function metricValue(summary, metric) {
  if (metric === 'fatalities') return summary.fatalities;
  if (metric === 'military') return summary.military;
  return summary.events;
}

/**
 * Build the synchronized bar-chart series for the floating timeline bar:
 *  - Mode `'month'`: 12 buckets (Jan..Dec of `params.year`), highlighting `params.month`.
 *  - Mode `'year'`: 1 bucket per year across the entire available history, highlighting `params.year`.
 *
 * Each bucket carries `events`, `fatalities` (`best`) and `military` counts,
 * plus `value` set to the active `params.metric` so the bar chart renders directly.
 *
 * @param {ReturnType<typeof buildTemporalIndex>} index
 * @param {ReturnType<typeof normalizeUcdpParams>} params
 */
export function buildTimelineSeries(index, params) {
  const metric = UCDP_CHART_METRICS.includes(params.metric)
    ? params.metric
    : 'events';
  const buckets = [];
  let maxValue = 0;
  let totalEvents = 0;
  let totalFatalities = 0;
  let totalMilitary = 0;

  if (params.mode === 'month') {
    for (let m = 1; m <= 12; m += 1) {
      const key = yearMonthKey(params.year, m);
      const summary = summarizeBucket(index?.byYearMonth?.get(key), params);
      const value = metricValue(summary, metric);
      if (value > maxValue) maxValue = value;
      totalEvents += summary.events;
      totalFatalities += summary.fatalities;
      totalMilitary += summary.military;
      buckets.push({
        key,
        index: m - 1,
        year: params.year,
        month: m,
        label: MONTH_SHORT_LABELS[m - 1],
        events: summary.events,
        fatalities: summary.fatalities,
        military: summary.military,
        value,
        active: m === params.month,
      });
    }
    return {
      mode: 'month',
      metric,
      year: params.year,
      month: params.month,
      activeIndex: params.month - 1,
      buckets,
      maxValue,
      totalEvents,
      totalFatalities,
      totalMilitary,
    };
  }

  const years = index?.years || [];
  let activeIndex = -1;
  for (let i = 0; i < years.length; i += 1) {
    const y = years[i];
    const summary = summarizeBucket(index?.byYear?.get(y), params);
    const value = metricValue(summary, metric);
    if (value > maxValue) maxValue = value;
    totalEvents += summary.events;
    totalFatalities += summary.fatalities;
    totalMilitary += summary.military;
    const active = y === params.year;
    if (active) activeIndex = i;
    buckets.push({
      key: String(y),
      index: i,
      year: y,
      month: null,
      label: String(y),
      events: summary.events,
      fatalities: summary.fatalities,
      military: summary.military,
      value,
      active,
    });
  }

  return {
    mode: 'year',
    metric,
    year: params.year,
    month: params.month,
    activeIndex,
    buckets,
    maxValue,
    totalEvents,
    totalFatalities,
    totalMilitary,
  };
}

/**
 * Group events that share the exact same coordinate key (`lat,lon`).
 * @param {Array<object>} events
 * @returns {Map<string, Array<object>>}
 */
export function groupExactCoordinates(events = []) {
  const groups = new Map();
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    let list = groups.get(event.coordKey);
    if (!list) {
      list = [];
      groups.set(event.coordKey, list);
    }
    list.push(event);
  }
  return groups;
}

/**
 * Choose the dominant `type_of_violence` code (`1 | 2 | 3`) for a cluster's
 * member events (by count, breaking ties by total `best` fatalities, then code).
 * @param {Array<object>} members
 * @returns {1|2|3}
 */
export function dominantViolenceType(members = []) {
  const counts = { 1: 0, 2: 0, 3: 0 };
  const deaths = { 1: 0, 2: 0, 3: 0 };
  for (let i = 0; i < members.length; i += 1) {
    const code = members[i]?.typeOfViolence;
    if (Object.hasOwn(counts, code)) {
      counts[code] += 1;
      deaths[code] += members[i].best || 0;
    }
  }
  let bestCode = 1;
  for (const code of UCDP_ALL_VIOLENCE_TYPES) {
    if (
      counts[code] > counts[bestCode] ||
      (counts[code] === counts[bestCode] && deaths[code] > deaths[bestCode])
    ) {
      bestCode = code;
    }
  }
  return bestCode;
}

/** Build a clean deduplicated `Municipality, Department` location label. */
export function eventLocationLabel(event) {
  const parts = [];
  for (const rawPart of [event?.place, event?.adm2, event?.adm1]) {
    const text = cleanAdminName(rawPart);
    if (!text) continue;
    const lower = text.toLowerCase();
    if (
      parts.some(
        (existing) =>
          existing.toLowerCase() === lower ||
          existing.toLowerCase().includes(lower),
      )
    ) {
      continue;
    }
    parts.push(text);
  }
  return parts.join(', ');
}

/** Build a readable event headline with municipality + department and actors. */
export function eventHeadline(event) {
  const location = eventLocationLabel(event);
  const actors = [event?.sideA, event?.sideB].filter(Boolean).join(' vs. ');
  if (location && actors) return `${location} · ${actors}`;
  return location || actors || event?.conflictName || `UCDP #${event?.id}`;
}

/**
 * Compact hover summary shown over solitary events via `overlayHost`.
 * @param {object} event
 * @param {{t?: (text: string, values?: object) => string}} [text]
 * @returns {{title: string, details: string[], accent: string}}
 */
export function describeHoverSummary(event, { t = englishText } = {}) {
  const type = violenceTypeInfo(event?.typeOfViolence);
  const src = conflictSourceInfo(event?.sourceId);
  const place = eventLocationLabel(event) || 'Colombia';
  const actors = [event?.sideA, event?.sideB].filter(Boolean).join(' vs. ');
  const hasRange =
    event?.low !== null &&
    event?.low !== undefined &&
    event?.high !== null &&
    event?.high !== undefined &&
    event.low !== event.high;
  const metricLine =
    event?.sourceId === 'mindefensa-terrorismo'
      ? t('Reported acts: {count}', { count: event?.reportedQuantity ?? 1 })
      : event?.woundedCount > 0 && !(event?.best > 0)
        ? t('Wounded: {count}', { count: event.woundedCount })
        : hasRange
          ? t('Fatalities (best): {best} ({low}–{high})', {
              best: event?.best ?? 0,
              low: event?.low ?? 0,
              high: event?.high ?? 0,
            })
          : t('Fatalities (best): {best}', { best: event?.best ?? 0 });

  const details = [
    `${t(type.label)} · ${event?.dateStart || event?.year || ''}`,
    actors || event?.conflictName || t(src.label),
    metricLine,
  ].filter(Boolean);

  return {
    title: place,
    details,
    accent: type.color,
  };
}

/**
 * Split multi-line UCDP `source_article` / `source_headline` text into clean
 * individual lines for the technical sheet in `CONTEXT`.
 * @param {string|null|undefined} text
 * @returns {string[]}
 */
export function splitSourceEntries(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  return text
    .split(/\r?\n+/)
    .map((line) => line.replace(/^;\s*/, '').trim())
    .filter(Boolean);
}

/**
 * Map a normalized conflict event to a JSON-safe analyst / Context record
 * while preserving all original source columns in `raw`.
 * @param {object} event
 */
export function mapAnalystRecord(event) {
  const type = violenceTypeInfo(event?.typeOfViolence);
  const src = conflictSourceInfo(event?.sourceId);
  return {
    id: String(event?.id ?? ''),
    source: event?.sourceLabel ?? src.label,
    sourceId: event?.sourceId ?? src.id,
    sourceLabel: event?.sourceLabel ?? src.label,
    relid: event?.relid ?? null,
    title: eventHeadline(event),
    place: event?.place ?? null,
    adm1: event?.adm1 ?? null,
    adm2: event?.adm2 ?? null,
    whereDescription: event?.whereDescription ?? null,
    whereCoordinates: event?.whereCoordinates ?? null,
    wherePrec: event?.wherePrec ?? null,
    dateStart: event?.dateStart ?? null,
    dateEnd: event?.dateEnd ?? null,
    datePrec: event?.datePrec ?? null,
    eventClarity: event?.eventClarity ?? null,
    year: event?.year ?? null,
    month: event?.month ?? null,
    timeMs: event?.timeMs ?? null,
    typeOfViolence: event?.typeOfViolence ?? null,
    violenceType: type.label,
    conflictName: event?.conflictName ?? null,
    dyadName: event?.dyadName ?? null,
    sideA: event?.sideA ?? null,
    sideB: event?.sideB ?? null,
    best: event?.best ?? 0,
    low: event?.low ?? null,
    high: event?.high ?? null,
    deathsA: event?.deathsA ?? 0,
    deathsB: event?.deathsB ?? 0,
    deathsCivilians: event?.deathsCivilians ?? 0,
    deathsUnknown: event?.deathsUnknown ?? 0,
    reportedQuantity: event?.reportedQuantity ?? null,
    woundedCount: event?.woundedCount ?? 0,
    numberOfSources: event?.numberOfSources ?? null,
    sourceOffice: event?.sourceOffice ?? null,
    sourceDate: event?.sourceDate ?? null,
    sourceHeadline: event?.sourceHeadline ?? null,
    sourceOriginal: event?.sourceOriginal ?? null,
    sourceArticle: event?.sourceArticle ?? null,
    sources: splitSourceEntries(event?.sourceArticle),
    lat: Number.isFinite(event?.lat) ? event.lat : null,
    lon: Number.isFinite(event?.lon) ? event.lon : null,
    raw: event?.raw ? { ...event.raw } : {},
  };
}
