import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextTick } from 'vue';
import { createUcdpPanel } from './ucdpPanel.js';

const YEAR_SERIES = {
  mode: 'year',
  metric: 'events',
  year: 2003,
  month: 5,
  activeIndex: 1,
  maxValue: 2264,
  totalEvents: 4172,
  totalFatalities: 9000,
  buckets: [
    {
      key: '2002',
      index: 0,
      year: 2002,
      month: null,
      label: '2002',
      events: 1908,
      fatalities: 4100,
      value: 1908,
      active: false,
    },
    {
      key: '2003',
      index: 1,
      year: 2003,
      month: null,
      label: '2003',
      events: 2264,
      fatalities: 4900,
      value: 2264,
      active: true,
    },
  ],
};

const MONTH_SERIES = {
  mode: 'month',
  metric: 'fatalities',
  year: 2003,
  month: 5,
  activeIndex: 4,
  maxValue: 500,
  totalEvents: 2264,
  totalFatalities: 4900,
  buckets: Array.from({ length: 12 }, (_, idx) => ({
    key: `2003-${String(idx + 1).padStart(2, '0')}`,
    index: idx,
    year: 2003,
    month: idx + 1,
    label: [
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
    ][idx],
    events: (idx + 1) * 10,
    fatalities: (idx + 1) * 40,
    value: (idx + 1) * 40,
    active: idx === 4,
  })),
};

const SAMPLE_VIEW = {
  periodLabel: '2003',
  years: [2002, 2003],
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
  series: YEAR_SERIES,
  departments: ['Antioquia', 'Valle del Cauca'],
  sources: [
    {
      id: 'ucdp',
      label: 'UCDP GED',
      shortLabel: 'UCDP',
      active: true,
      available: true,
      count: 14619,
      updatedAt: '2026-12-07T17:42:48Z',
      latestEventDate: '2024-12-31',
      refreshing: false,
      error: null,
    },
    {
      id: 'mindefensa-terrorismo',
      label: 'MinDefensa · Terrorism',
      shortLabel: 'MDN Terrorism',
      active: true,
      available: true,
      count: 15981,
      updatedAt: '2026-12-07T17:42:48Z',
      latestEventDate: '2026-10-31',
      refreshing: false,
      error: null,
    },
  ],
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

  rows[0].click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { selectEventId: '2', focus: true, reveal: true },
  });

  const deptSelect = host.querySelector('.ucdp-panel__select');
  assert.ok(deptSelect);
  deptSelect.value = 'Antioquia';
  deptSelect.dispatchEvent(new window.Event('change'));
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { department: 'Antioquia' },
  });

  panel.destroy();
  assert.equal(presence.at(-1), null);
});

test('createUcdpPanel mounts Data Layers source toggles, last-updated dates and refresh button', async () => {
  document.body.innerHTML =
    '<div id="ucdp-colombia-panel-body"></div><div id="ucdp-sources-panel"></div>';
  const listHost = document.getElementById('ucdp-colombia-panel-body');
  const sourcesHost = document.getElementById('ucdp-sources-panel');
  const paramsCalls = [];

  const panel = createUcdpPanel({
    container: listHost,
    sourcesContainer: sourcesHost,
    setLayerParams: (id, params) => paramsCalls.push({ id, params }),
    onPresence: () => {},
  });

  panel.update(SAMPLE_VIEW);
  await nextTick();

  const items = sourcesHost.querySelectorAll('.ucdp-source-item');
  assert.equal(items.length, 2);
  assert.match(items[0].textContent, /2026-12-07/);
  assert.match(items[1].textContent, /2026-10-31/);

  const checkbox = sourcesHost.querySelector(
    '[data-ucdp-source-toggle="mindefensa-terrorismo"]',
  );
  checkbox.dispatchEvent(new window.Event('change'));
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { toggleSourceId: 'mindefensa-terrorismo' },
  });

  const refreshBtn = sourcesHost.querySelector(
    '[data-ucdp-source-refresh="mindefensa-terrorismo"]',
  );
  refreshBtn.click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { refreshSourceId: 'mindefensa-terrorismo' },
  });

  panel.destroy();
  assert.equal(sourcesHost.querySelectorAll('.ucdp-source-item').length, 0);
});

test('createUcdpPanel mounts floating UcdpTimelineBar with bar chart, slider, mode/metric toggles and collapse', async () => {
  document.body.innerHTML =
    '<div id="ucdp-colombia-panel-body"></div><div id="ucdp-timeline-host"></div>';
  const listHost = document.getElementById('ucdp-colombia-panel-body');
  const timelineHost = document.getElementById('ucdp-timeline-host');
  const paramsCalls = [];

  const panel = createUcdpPanel({
    container: listHost,
    timelineContainer: timelineHost,
    setLayerParams: (id, params) => paramsCalls.push({ id, params }),
    onPresence: () => {},
  });

  // Year mode: 2 annual bars, sets root lift class.
  panel.update(SAMPLE_VIEW);
  await nextTick();
  assert.equal(
    document.documentElement.classList.contains('has-ucdp-timeline'),
    true,
  );
  assert.equal(timelineHost.querySelectorAll('[data-ucdp-bar]').length, 2);
  const legendItems = timelineHost.querySelectorAll(
    '.ucdp-timeline__legend-item',
  );
  assert.equal(legendItems.length, 3);
  legendItems[0].click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { violenceTypes: [2, 3] },
  });

  // Clicking bar 2002 selects year 2002.
  timelineHost.querySelector('[data-ucdp-bar="2002"]').click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { mode: 'year', year: 2002 },
  });

  // Switching to Month mode & Fatalities metric.
  timelineHost.querySelector('[data-ucdp-mode="month"]').click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { mode: 'month' },
  });
  timelineHost.querySelector('[data-ucdp-metric="fatalities"]').click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { metric: 'fatalities' },
  });
  timelineHost.querySelector('[data-ucdp-metric="military"]').click();
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { metric: 'military' },
  });

  // Update into Month mode: 12 monthly bars + year select + slider 0..11.
  panel.update({
    ...SAMPLE_VIEW,
    periodLabel: '2003-05',
    params: { ...SAMPLE_VIEW.params, mode: 'month', metric: 'fatalities' },
    series: MONTH_SERIES,
  });
  await nextTick();
  assert.equal(timelineHost.querySelectorAll('[data-ucdp-bar]').length, 12);
  assert.ok(timelineHost.querySelector('[data-ucdp-year-select]'));

  // Sliding to index 0 selects January 2003.
  const slider = timelineHost.querySelector('[data-ucdp-slider]');
  slider.value = '0';
  slider.dispatchEvent(new window.Event('input'));
  assert.deepEqual(paramsCalls.at(-1), {
    id: 'ucdp-colombia',
    params: { mode: 'month', year: 2003, month: 1 },
  });

  // Toggling chart collapse sets compact root class, hides the bar chart
  // rectangle, and updates the measured `--ucdp-timeline-lift` CSS variable.
  const timelineNode = timelineHost.querySelector('#ucdp-timeline');
  timelineNode.getBoundingClientRect = () => ({ height: 82 });
  timelineHost.querySelector('[data-ucdp-toggle-chart]').click();
  await nextTick();
  await nextTick();
  assert.equal(
    document.documentElement.classList.contains('has-ucdp-timeline-compact'),
    true,
  );
  assert.equal(timelineHost.querySelector('.ucdp-timeline__chart'), null);
  assert.equal(
    document.documentElement.style.getPropertyValue('--ucdp-timeline-lift'),
    '100px',
  );

  // Destroying removes timeline and clears root lift classes and inline var.
  panel.destroy();
  await nextTick();
  assert.equal(
    document.documentElement.classList.contains('has-ucdp-timeline'),
    false,
  );
  assert.equal(
    document.documentElement.classList.contains('has-ucdp-timeline-compact'),
    false,
  );
  assert.equal(
    document.documentElement.style.getPropertyValue('--ucdp-timeline-lift'),
    '',
  );
});
