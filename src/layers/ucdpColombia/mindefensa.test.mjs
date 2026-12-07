import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  normalizeCnmhSievcacCsv,
  normalizeMindefensaFuerzaPublicaCsv,
  normalizeMindefensaMasacresCsv,
  normalizeMindefensaTerrorismoCsv,
} from './mindefensa.js';
import { militaryFatalitiesOf } from './model.js';

const DIVIPOLA = {
  byCode: {
    19392: {
      lat: 2.178056,
      lon: -76.762222,
      municipio: 'La Sierra',
      departamento: 'Cauca',
      codDpto: '19',
    },
    27660: {
      lat: 4.896389,
      lon: -76.228611,
      municipio: 'San José del Palmar',
      departamento: 'Chocó',
      codDpto: '27',
    },
  },
};

test('normalizeMindefensaTerrorismoCsv geocodes via DIVIPOLA and preserves raw columns', () => {
  const csv = [
    'fecha_hecho,cod_depto,departamento,cod_muni,municipio,zona,cantidad',
    '2026-10-31T00:00:00.000,19,CAUCA,19392,LA SIERRA,RURAL,2',
    '2026-10-15T00:00:00.000,99,DESCONOCIDO,99999,NOEXISTE,URBANA,1',
  ].join('\n');

  const res = normalizeMindefensaTerrorismoCsv(csv, { divipola: DIVIPOLA });
  assert.ok(res);
  assert.equal(res.stats.totalRows, 2);
  assert.equal(res.stats.accepted, 1);
  assert.equal(res.stats.excludedUngeocoded, 1);

  const ev = res.events[0];
  assert.equal(ev.sourceId, 'mindefensa-terrorismo');
  assert.equal(ev.year, 2026);
  assert.equal(ev.month, 10);
  assert.equal(ev.dateStart, '2026-10-31');
  assert.equal(ev.adm1, 'Cauca');
  assert.equal(ev.adm2, 'La Sierra');
  assert.equal(ev.sideA, null);
  assert.equal(ev.sideB, null);
  assert.equal(ev.best, 0);
  assert.equal(ev.reportedQuantity, 2);
  assert.equal(ev.raw.zona, 'RURAL');
});

test('normalizeMindefensaFuerzaPublicaCsv counts ASESINADO as military fatalities and HERIDO as wounded', () => {
  const csv = [
    'fecha_hecho,cod_depto,departamento,cod_muni,municipio,accion,cantidad',
    '2026-10-31T00:00:00.000,27,CHOCO,27660,SAN JOSE DEL PALMAR,HERIDO,11',
    '2026-10-20T00:00:00.000,19,CAUCA,19392,LA SIERRA,ASESINADO,3',
  ].join('\n');

  const res = normalizeMindefensaFuerzaPublicaCsv(csv, { divipola: DIVIPOLA });
  assert.ok(res);
  assert.equal(res.events.length, 2);

  const wounded = res.events[0];
  assert.equal(wounded.sourceId, 'mindefensa-fuerza-publica');
  assert.equal(wounded.best, 0);
  assert.equal(wounded.deathsA, 0);
  assert.equal(wounded.woundedCount, 11);
  assert.equal(militaryFatalitiesOf(wounded), 0);

  const killed = res.events[1];
  assert.equal(killed.best, 3);
  assert.equal(killed.deathsA, 3);
  assert.equal(killed.woundedCount, 0);
  assert.equal(militaryFatalitiesOf(killed), 3);
  assert.equal(killed.sideA, 'Government of Colombia');
  assert.equal(killed.sideB, null);
});

test('real local MinDefensa CSVs geocode 100% against public/data/colombia-divipola.json', () => {
  const divipola = JSON.parse(
    readFileSync(
      new URL('../../../public/data/colombia-divipola.json', import.meta.url),
      'utf8',
    ),
  );
  const terrCsv = readFileSync(
    new URL('../../../public/data/mindefensa-terrorismo.csv', import.meta.url),
    'utf8',
  );
  const fpCsv = readFileSync(
    new URL(
      '../../../public/data/mindefensa-fuerza-publica.csv',
      import.meta.url,
    ),
    'utf8',
  );

  const terr = normalizeMindefensaTerrorismoCsv(terrCsv, { divipola });
  const fp = normalizeMindefensaFuerzaPublicaCsv(fpCsv, { divipola });
  assert.equal(terr.stats.accepted, 15981);
  assert.equal(terr.stats.excludedUngeocoded, 0);
  assert.equal(fp.stats.accepted, 17998);
  assert.equal(fp.stats.excludedUngeocoded, 0);

  const masacresCsv = readFileSync(
    new URL('../../../public/data/mindefensa-masacres.csv', import.meta.url),
    'utf8',
  );
  const masacres = normalizeMindefensaMasacresCsv(masacresCsv, { divipola });
  assert.equal(masacres.stats.accepted, 456);
  assert.equal(masacres.stats.excludedUngeocoded, 0);
  assert.ok(masacres.events[0].best > 0);
  assert.equal(masacres.events[0].sourceId, 'mindefensa-masacres');

  const cnmhCsv = readFileSync(
    new URL(
      '../../../public/data/cnmh-sievcac-acciones-belicas.csv',
      import.meta.url,
    ),
    'utf8',
  );
  const cnmh = normalizeCnmhSievcacCsv(cnmhCsv, { divipola });
  assert.ok(cnmh.stats.accepted > 38000);
  assert.equal(cnmh.events[0].sourceId, 'cnmh-sievcac');
  assert.ok(cnmh.events.some((e) => militaryFatalitiesOf(e) > 0));
});
