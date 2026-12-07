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

  const forced = await source.getSnapshot({ force: true });
  assert.equal(calls, 2);
  assert.equal(forced.events.length, 1);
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
