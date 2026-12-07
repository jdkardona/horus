import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createUcdpPanel } from './ucdpPanel.js';

const SAMPLE_VIEW = {
  periodLabel: '2003',
  stats: { count: 3, fatalities: 11 },
  params: {
    mode: 'year',
    year: 2003,
    month: 5,
    metric: 'events',
    violenceTypes: [1, 2, 3],
    department: 'all',
    minFatalities: 0,
  },
  departments: ['Antioquia', 'Valle del Cauca'],
  violenceTypes: [
    {
      code: 1,
      shortLabel: 'State-based',
      label: 'State-based conflict',
      color: '#ff5a36',
      icon: 'M3 13 L13 3',
    },
    {
      code: 2,
      shortLabel: 'Non-state',
      label: 'Non-state conflict',
      color: '#ffb800',
      icon: 'M2 8 H14',
    },
    {
      code: 3,
      shortLabel: 'One-sided',
      label: 'One-sided violence',
      color: '#c06cff',
      icon: 'M8 2 L14 14 H2 Z',
    },
  ],
  selectedEventId: null,
  selectedClusterId: '1:2:0',
  clusterEvents: [
    {
      id: '2',
      dateStart: '2003-05-04',
      year: 2003,
      typeOfViolence: 3,
      violenceType: 'One-sided violence',
      place: 'Medellín',
      adm1: 'Antioquia',
      sideA: 'AUC',
      sideB: 'Civilians',
      best: 5,
      sourceHeadline: 'Headline 2',
      sources: ['Reuters 2003-05-04'],
    },
    {
      id: '1',
      dateStart: '2003-05-01',
      year: 2003,
      typeOfViolence: 1,
      violenceType: 'State-based conflict',
      place: 'Medellín',
      adm1: 'Antioquia',
      sideA: 'Government of Colombia',
      sideB: 'FARC',
      best: 3,
      sourceHeadline: 'Headline 1',
      sources: ['El Tiempo 2003-05-01'],
    },
  ],
};

test('createUcdpPanel renders cluster events, reports presence and dispatches setLayerParams on clicks', () => {
  document.body.innerHTML = '<div id="ucdp-colombia-panel-body"></div>';
  const host = document.getElementById('ucdp-colombia-panel-body');
  const presence = [];
  const paramsCalls = [];

  const panel = createUcdpPanel({
    container: host,
    setLayerParams: (id, params) => paramsCalls.push({ id, params }),
    onPresence: (state) => presence.push(state),
  });

  panel.update(SAMPLE_VIEW);
  assert.deepEqual(presence.at(-1), { count: 2 });

  const rows = host.querySelectorAll('.ucdp-event-row');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].dataset.ucdpEventId, '2');

  // Clicking a cluster row selects that event and reveals its Context sheet.
  rows[0].click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { selectEventId: '2', focus: true, reveal: true },
  });

  // Clicking a violence-type chip toggles that code.
  const chips = host.querySelectorAll('.ucdp-type-chip');
  assert.equal(chips.length, 3);
  chips[1].click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { violenceTypes: [1, 3] },
  });

  panel.destroy();
  assert.equal(presence.at(-1), null);
});
