import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_UCDP_COLOMBIA_URL,
  createUcdpColombiaSource,
} from './source.js';

const MINI_CSV = [
  'id,year,type_of_violence,latitude,longitude,date_start,best,adm_1,where_coordinates',
  '1,2024,1,4.711,-74.0721,2024-04-15,2,Bogotá,Bogotá',
].join('\n');

test('createUcdpColombiaSource fetches, parses and caches the snapshot', async () => {
  let calls = 0;
  const source = createUcdpColombiaSource({
    includeAuxiliary: false,
    fetchImpl: async (url) => {
      calls += 1;
      assert.equal(url, DEFAULT_UCDP_COLOMBIA_URL);
      return {
        ok: true,
        status: 200,
        text: async () => MINI_CSV,
      };
    },
  });

  const first = await source.getSnapshot();
  const second = await source.getSnapshot();
  assert.equal(calls, 1);
  assert.equal(first, second);
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].id, '1');
  assert.equal(first.events[0].sourceId, 'ucdp');

  const forced = await source.getSnapshot({ force: true });
  assert.equal(calls, 2);
  assert.equal(forced.events.length, 1);
});

test('createUcdpColombiaSource merges UCDP + MinDefensa sources and refreshes on demand', async () => {
  const divipola = {
    byCode: {
      19392: {
        lat: 2.178,
        lon: -76.762,
        municipio: 'La Sierra',
        departamento: 'Cauca',
        codDpto: '19',
      },
    },
  };
  const manifest = {
    sources: {
      ucdp: {
        updatedAt: '2026-12-07T00:00:00Z',
        latestEventDate: '2024-04-15',
      },
      'mindefensa-terrorismo': {
        updatedAt: '2026-12-07T00:00:00Z',
        latestEventDate: '2026-10-31',
      },
      'mindefensa-fuerza-publica': {
        updatedAt: '2026-12-07T00:00:00Z',
        latestEventDate: '2026-10-20',
      },
    },
  };
  const terrCsv =
    'fecha_hecho,cod_depto,departamento,cod_muni,municipio,zona,cantidad\n2026-10-31T00:00:00.000,19,CAUCA,19392,LA SIERRA,RURAL,1';
  const fpCsv =
    'fecha_hecho,cod_depto,departamento,cod_muni,municipio,accion,cantidad\n2026-10-20T00:00:00.000,19,CAUCA,19392,LA SIERRA,ASESINADO,2';
  const refreshed = [];

  const source = createUcdpColombiaSource({
    fetchImpl: async (url, opts) => {
      if (url.startsWith('/api/conflict-colombia/refresh')) {
        refreshed.push(JSON.parse(opts.body));
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      if (url.startsWith('/data/ucdp-colombia.csv'))
        return { ok: true, status: 200, text: async () => MINI_CSV };
      if (url.startsWith('/data/colombia-divipola.json'))
        return { ok: true, status: 200, json: async () => divipola };
      if (url.startsWith('/data/conflict-colombia-sources.json'))
        return { ok: true, status: 200, json: async () => manifest };
      if (url.startsWith('/data/mindefensa-terrorismo.csv'))
        return { ok: true, status: 200, text: async () => terrCsv };
      if (url.startsWith('/data/mindefensa-fuerza-publica.csv'))
        return { ok: true, status: 200, text: async () => fpCsv };
      return { ok: false, status: 404, text: async () => '' };
    },
  });

  const snap = await source.getSnapshot();
  assert.equal(snap.events.length, 3);
  assert.equal(snap.sourceMeta.ucdp.count, 1);
  assert.equal(snap.sourceMeta['mindefensa-terrorismo'].count, 1);
  assert.equal(snap.sourceMeta['mindefensa-fuerza-publica'].count, 1);
  assert.equal(
    snap.sourceMeta['mindefensa-terrorismo'].updatedAt,
    '2026-12-07T00:00:00Z',
  );

  const afterRefresh = await source.refreshSource('mindefensa-terrorismo');
  assert.deepEqual(refreshed, [{ sourceId: 'mindefensa-terrorismo' }]);
  assert.equal(afterRefresh.events.length, 3);
});

test('createUcdpColombiaSource throws on HTTP error or malformed CSV without caching failure', async () => {
  let attempt = 0;
  const source = createUcdpColombiaSource({
    url: '/custom/ucdp.csv',
    fetchImpl: async () => {
      attempt += 1;
      if (attempt === 1)
        return { ok: false, status: 404, text: async () => '' };
      if (attempt === 2)
        return { ok: true, status: 200, text: async () => 'bad,header\n1,2' };
      return { ok: true, status: 200, text: async () => MINI_CSV };
    },
  });

  await assert.rejects(() => source.getSnapshot(), /HTTP 404/);
  await assert.rejects(() => source.getSnapshot(), /Malformed/);
  const ok = await source.getSnapshot();
  assert.equal(ok.events.length, 1);
});

test('createUcdpColombiaSource respects AbortSignal', async () => {
  const controller = new AbortController();
  controller.abort();
  let fetched = false;
  const source = createUcdpColombiaSource({
    fetchImpl: async () => {
      fetched = true;
      return { ok: true, status: 200, text: async () => MINI_CSV };
    },
  });

  await assert.rejects(
    () => source.getSnapshot({ signal: controller.signal }),
    /AbortError|aborted/i,
  );
  assert.equal(fetched, false);
});
