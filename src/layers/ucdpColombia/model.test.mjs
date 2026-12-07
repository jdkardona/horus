import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTemporalIndex,
  buildTimelineSeries,
  describeHoverSummary,
  dominantViolenceType,
  filterEventsForPeriod,
  groupExactCoordinates,
  mapAnalystRecord,
  normalizeUcdpParams,
} from './model.js';

function makeEvent(overrides = {}) {
  const year = overrides.year ?? 2003;
  const month = overrides.month ?? 5;
  const lat = overrides.lat ?? 6.2442;
  const lon = overrides.lon ?? -75.5812;
  const typeOfViolence = overrides.typeOfViolence ?? 1;
  return {
    id: String(overrides.id ?? '1'),
    stableId: String(overrides.id ?? '1'),
    relid: 'COL-TEST',
    year,
    month,
    ym: `${year}-${String(month).padStart(2, '0')}`,
    dateStart: `${year}-${String(month).padStart(2, '0')}-10`,
    dateEnd: `${year}-${String(month).padStart(2, '0')}-10`,
    timeMs: Date.UTC(year, month - 1, 10),
    typeOfViolence,
    conflictName: 'Colombia: Government',
    dyadName: 'Government of Colombia - FARC',
    sideA:
      overrides.sideA ??
      (typeOfViolence === 1 ? 'Government of Colombia' : 'AUC'),
    sideB: overrides.sideB ?? (typeOfViolence === 3 ? 'Civilians' : 'FARC'),
    place: overrides.place ?? 'Medellín',
    adm1: overrides.adm1 ?? 'Antioquia department',
    adm2: 'Medellín municipality',
    whereCoordinates: overrides.place ?? 'Medellín',
    whereDescription: 'Medellín town',
    wherePrec: 1,
    datePrec: 1,
    eventClarity: 1,
    lat,
    lon,
    coordKey: `${lat.toFixed(6)},${lon.toFixed(6)}`,
    best: overrides.best ?? 3,
    low: overrides.low ?? 2,
    high: overrides.high ?? 5,
    deathsA: overrides.deathsA ?? (typeOfViolence === 1 ? 1 : 0),
    deathsB: overrides.deathsB ?? 2,
    deathsCivilians: 0,
    deathsUnknown: 0,
    numberOfSources: 2,
    sourceArticle: 'Reuters 2003-05-10\nEl Tiempo 2003-05-11',
    sourceOffice: 'Reuters',
    sourceDate: '2003-05-10',
    sourceHeadline: 'Clash in Antioquia',
    sourceOriginal: 'Army report',
    raw: { id: String(overrides.id ?? '1'), extra_ucdp: 'kept' },
  };
}

const SAMPLE_EVENTS = [
  makeEvent({
    id: '1',
    year: 2002,
    month: 3,
    typeOfViolence: 1,
    best: 4,
    adm1: 'Antioquia department',
  }),
  makeEvent({
    id: '2',
    year: 2003,
    month: 1,
    typeOfViolence: 3,
    best: 10,
    adm1: 'Cauca department',
  }),
  makeEvent({
    id: '3',
    year: 2003,
    month: 5,
    typeOfViolence: 1,
    best: 2,
    adm1: 'Antioquia department',
  }),
  makeEvent({
    id: '4',
    year: 2003,
    month: 5,
    typeOfViolence: 2,
    best: 7,
    adm1: 'Antioquia department',
  }),
  makeEvent({
    id: '5',
    year: 2004,
    month: 11,
    typeOfViolence: 3,
    best: 1,
    adm1: 'Cauca department',
  }),
];

test('buildTemporalIndex creates contiguous years, departments and O(1) lookup maps', () => {
  const index = buildTemporalIndex(SAMPLE_EVENTS);
  assert.equal(index.minYear, 2002);
  assert.equal(index.maxYear, 2004);
  assert.deepEqual(index.years, [2002, 2003, 2004]);
  assert.deepEqual(index.departments, [
    'Antioquia department',
    'Cauca department',
  ]);
  assert.equal(index.totalEvents, 5);
  assert.equal(index.totalFatalities, 24);
});

test('filterEventsForPeriod slices accurately in Month and Year modes with attribute filters', () => {
  const index = buildTemporalIndex(SAMPLE_EVENTS);

  const monthParams = normalizeUcdpParams(
    { mode: 'month', year: 2003, month: 5 },
    index,
  );
  assert.deepEqual(
    filterEventsForPeriod(index, monthParams).map((e) => e.id),
    ['3', '4'],
  );

  const yearParams = normalizeUcdpParams({ mode: 'year', year: 2003 }, index);
  assert.deepEqual(
    filterEventsForPeriod(index, yearParams).map((e) => e.id),
    ['2', '3', '4'],
  );

  const filtered = normalizeUcdpParams(
    {
      mode: 'year',
      year: 2003,
      violenceTypes: [2, 3],
      department: 'Cauca department',
    },
    index,
  );
  assert.deepEqual(
    filterEventsForPeriod(index, filtered).map((e) => e.id),
    ['2'],
  );
});

test('buildTimelineSeries produces 12-month bars in Month mode and full-history annual bars in Year mode', () => {
  const index = buildTemporalIndex(SAMPLE_EVENTS);

  const monthEvents = buildTimelineSeries(
    index,
    normalizeUcdpParams(
      { mode: 'month', year: 2003, month: 5, metric: 'events' },
      index,
    ),
  );
  assert.equal(monthEvents.buckets.length, 12);
  assert.equal(monthEvents.activeIndex, 4);
  assert.equal(monthEvents.buckets[0].events, 1); // Jan
  assert.equal(monthEvents.buckets[4].events, 2); // May
  assert.equal(monthEvents.buckets[4].active, true);
  assert.equal(monthEvents.maxValue, 2);
  assert.equal(monthEvents.totalEvents, 3);
  assert.equal(monthEvents.totalFatalities, 19);

  const yearFatalities = buildTimelineSeries(
    index,
    normalizeUcdpParams(
      { mode: 'year', year: 2003, metric: 'fatalities' },
      index,
    ),
  );
  assert.equal(yearFatalities.buckets.length, 3);
  assert.equal(yearFatalities.activeIndex, 1);
  assert.deepEqual(
    yearFatalities.buckets.map((b) => ({
      label: b.label,
      value: b.value,
      active: b.active,
    })),
    [
      { label: '2002', value: 4, active: false },
      { label: '2003', value: 19, active: true },
      { label: '2004', value: 1, active: false },
    ],
  );
  assert.equal(yearFatalities.maxValue, 19);

  const yearMilitary = buildTimelineSeries(
    index,
    normalizeUcdpParams(
      { mode: 'year', year: 2003, metric: 'military' },
      index,
    ),
  );
  assert.equal(yearMilitary.metric, 'military');
  assert.equal(yearMilitary.totalMilitary, 2);
  assert.deepEqual(
    yearMilitary.buckets.map((b) => ({
      label: b.label,
      value: b.value,
      military: b.military,
    })),
    [
      { label: '2002', value: 1, military: 1 },
      { label: '2003', value: 1, military: 1 },
      { label: '2004', value: 0, military: 0 },
    ],
  );
});

test('groupExactCoordinates and dominantViolenceType handle co-located events', () => {
  const groups = groupExactCoordinates(SAMPLE_EVENTS);
  assert.equal(groups.size, 1);
  assert.equal(groups.get('6.244200,-75.581200').length, 5);
  // 2 events of type 1 (6 deaths) vs 2 events of type 3 (11 deaths) -> tie broken by fatalities -> type 3
  assert.equal(dominantViolenceType(SAMPLE_EVENTS), 3);
});

test('describeHoverSummary and mapAnalystRecord expose concise hover and full UCDP sheet', () => {
  const event = SAMPLE_EVENTS[2];
  const hover = describeHoverSummary(event);
  assert.equal(hover.title, 'Medellín, Antioquia');
  assert.equal(hover.accent, '#e07a68');
  assert.equal(hover.details.length, 3);

  const record = mapAnalystRecord(event);
  assert.equal(record.id, '3');
  assert.equal(
    record.title,
    'Medellín, Antioquia · Government of Colombia vs. FARC',
  );
  assert.deepEqual(record.sources, [
    'Reuters 2003-05-10',
    'El Tiempo 2003-05-11',
  ]);
  assert.equal(record.raw.extra_ucdp, 'kept');
});
