import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  COLOMBIA_GEO_BOUNDS,
  normalizeUcdpColombiaCsv,
  parseCsvRows,
} from './records.js';

const HEADER =
  'id,relid,year,type_of_violence,conflict_name,dyad_name,side_a,side_b,number_of_sources,source_article,source_office,source_date,source_headline,source_original,where_prec,where_coordinates,where_description,adm_1,adm_2,latitude,longitude,country,event_clarity,date_prec,date_start,date_end,deaths_a,deaths_b,deaths_civilians,deaths_unknown,best,high,low,extra_col';

test('parseCsvRows handles quoted commas, escaped quotes, CRLF, BOM and embedded newlines', () => {
  const csv =
    '\uFEFFid,text,note\r\n' +
    '1,"Line 1\nLine ""2"", still quoted",ok\r\n' +
    '2,"Simple",done\n';

  const rows = parseCsvRows(csv);
  assert.deepEqual(rows, [
    ['id', 'text', 'note'],
    ['1', 'Line 1\nLine "2", still quoted', 'ok'],
    ['2', 'Simple', 'done'],
  ]);
});

test('normalizeUcdpColombiaCsv parses valid events and preserves all original columns in raw', () => {
  const csv = [
    HEADER,
    '101,COL-2003-1-1,2003,1,Colombia: Government,Gov - FARC,Government of Colombia,FARC,2,"Reuters 2003-05-10\nEl Tiempo 2003-05-11",Reuters,2003-05-10,Clash in Antioquia,Army report,1,Medellín,Medellín town,Antioquia department,Medellín municipality,6.2442,-75.5812,Colombia,1,1,2003-05-10 00:00:00.000,2003-05-10 00:00:00.000,1,2,0,0,3,5,2,custom-val',
  ].join('\n');

  const result = normalizeUcdpColombiaCsv(csv);
  assert.ok(result);
  assert.equal(result.stats.totalRows, 1);
  assert.equal(result.stats.accepted, 1);
  assert.equal(result.stats.excludedIncongruent, 0);
  assert.equal(result.events.length, 1);

  const event = result.events[0];
  assert.equal(event.id, '101');
  assert.equal(event.year, 2003);
  assert.equal(event.month, 5);
  assert.equal(event.ym, '2003-05');
  assert.equal(event.dateStart, '2003-05-10');
  assert.equal(event.typeOfViolence, 1);
  assert.equal(event.lat, 6.2442);
  assert.equal(event.lon, -75.5812);
  assert.equal(event.best, 3);
  assert.equal(event.low, 2);
  assert.equal(event.high, 5);
  assert.equal(event.adm1, 'Antioquia');
  assert.equal(event.adm2, 'Medellín');
  assert.equal(event.place, 'Medellín');
  assert.equal(event.raw.adm_1, 'Antioquia department');
  assert.equal(event.raw.adm_2, 'Medellín municipality');
  assert.equal(event.numberOfSources, 2);
  assert.equal(event.raw.extra_col, 'custom-val');
  assert.equal(
    event.raw.source_article,
    'Reuters 2003-05-10\nEl Tiempo 2003-05-11',
  );
  assert.equal(Object.keys(event.raw).length, result.columns.length);
});

test('normalizeUcdpColombiaCsv skips optional HDX HXL hashtag row', () => {
  const csv = [
    HEADER,
    '#event+id,#event+relid,#date+year,#event+type,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
    '201,COL-2020-3-1,2020,3,AUC - Civilians,AUC - Civilians,AUC,Civilians,-1,Article,,,,Orig,2,Cali,Cali,Valle del Cauca,Cali,3.4516,-76.532,Colombia,1,1,2020-08-14,2020-08-14,0,0,4,0,4,4,4,v',
  ].join('\n');

  const result = normalizeUcdpColombiaCsv(csv);
  assert.ok(result);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].id, '201');
  assert.equal(result.events[0].numberOfSources, null);
});

test('normalizeUcdpColombiaCsv excludes geographically incongruent coordinates outside Colombia bounds (Option B)', () => {
  const csv = [
    HEADER,
    '301,R1,2006,1,C,D,A,B,1,Src,,,,Orig,1,Ibagué,Ibagué,Tolima,Ibagué,4.458453,-75.053647,Colombia,1,1,2006-03-01,2006-03-01,0,1,0,0,1,1,1,ok',
    '561808,R2,2006,1,C,D,A,B,1,Src,,,,Orig,1,Chucuní village,Chucuní,Tolima,Ibagué,4.458453,75.053647,Colombia,1,1,2006-03-02,2006-03-02,0,1,0,0,1,1,1,bad-sign',
    '302,R3,2006,2,C,D,A,B,1,Src,,,,Orig,1,Invalid,Invalid,Tolima,Ibagué,NaN,-75.0,Colombia,1,1,2006-03-03,2006-03-03,0,1,0,0,1,1,1,nan',
  ].join('\n');

  const result = normalizeUcdpColombiaCsv(csv, { bounds: COLOMBIA_GEO_BOUNDS });
  assert.ok(result);
  assert.equal(result.stats.totalRows, 3);
  assert.equal(result.stats.accepted, 1);
  assert.equal(result.stats.excludedIncongruent, 2);
  assert.deepEqual(
    result.events.map((e) => e.id),
    ['301'],
  );
});

test('normalizeUcdpColombiaCsv rejects empty or structurally malformed CSVs', () => {
  assert.equal(normalizeUcdpColombiaCsv(''), null);
  assert.equal(normalizeUcdpColombiaCsv(null), null);
  assert.equal(normalizeUcdpColombiaCsv('id,year\n1,2020'), null);
});

test('normalizeUcdpColombiaCsv parses the local public/data/ucdp-colombia.csv cleanly', () => {
  const csv = readFileSync(
    new URL('../../../public/data/ucdp-colombia.csv', import.meta.url),
    'utf8',
  );
  const result = normalizeUcdpColombiaCsv(csv);
  assert.ok(result);
  assert.equal(result.columns.length, 50);
  assert.equal(result.stats.totalRows, 14620);
  assert.equal(result.stats.accepted, 14619);
  assert.equal(result.stats.excludedIncongruent, 1);
  assert.equal(result.stats.excludedInvalid, 0);
  assert.equal(result.stats.excludedDuplicate, 0);
  assert.equal(
    result.events.some((e) => e.id === '561808'),
    false,
    'Chucuní sign-error row (+75.05 lon) is excluded',
  );
  assert.equal(Object.keys(result.events[0].raw).length, 50);
});
