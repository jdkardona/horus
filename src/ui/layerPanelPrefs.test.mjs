import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import {
  LAYER_PANEL_PREFS_STORAGE_KEY,
  emptyLayerPanelPrefs,
  isDefaultLayerPanelPrefs,
  loadLayerPanelPrefs,
  moveLayerInGroup,
  reorderLayerInGroup,
  resolveGroupOrder,
  saveLayerPanelPrefs,
  toggleLayerHidden,
} from './layerPanelPrefs.js';
import { LayerPanel } from './layerPanel.js';
import { useLayerPrefsStore } from './stores/layerPrefs.js';
import LayerPanelsView from './views/LayerPanelsView.vue';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    _map: map,
  };
}

test('layerPanelPrefs persists, recovers from invalid JSON, and clears storage on default', () => {
  const storage = createMemoryStorage();
  assert.deepEqual(loadLayerPanelPrefs(storage), emptyLayerPanelPrefs());

  const custom = {
    hidden: ['flights', 'flights'],
    groupOrder: ['Events', 'Movement', 'Events'],
    orderByGroup: { Movement: ['military', 'flights'] },
  };
  saveLayerPanelPrefs(custom, storage);
  assert.deepEqual(loadLayerPanelPrefs(storage), {
    hidden: ['flights'],
    groupOrder: ['Events', 'Movement'],
    orderByGroup: { Movement: ['military', 'flights'] },
  });
  assert.equal(isDefaultLayerPanelPrefs(loadLayerPanelPrefs(storage)), false);

  saveLayerPanelPrefs(emptyLayerPanelPrefs(), storage);
  assert.equal(storage.getItem(LAYER_PANEL_PREFS_STORAGE_KEY), null);
  assert.equal(isDefaultLayerPanelPrefs(loadLayerPanelPrefs(storage)), true);

  storage.setItem(LAYER_PANEL_PREFS_STORAGE_KEY, '{not-valid-json');
  assert.deepEqual(loadLayerPanelPrefs(storage), emptyLayerPanelPrefs());
});

test('resolveGroupOrder preserves saved positions and appends newly added layers', () => {
  const defaults = ['satellites', 'flights', 'military', 'traffic'];
  assert.deepEqual(
    resolveGroupOrder(defaults, ['traffic', 'satellites', 'removed']),
    ['traffic', 'satellites', 'flights', 'military'],
  );
});

test('moveLayerInGroup and reorderLayerInGroup reorder within a group and clean default order', () => {
  const defaults = ['satellites', 'flights', 'military'];
  let prefs = emptyLayerPanelPrefs();

  // Moving the first item up is a no-op.
  prefs = moveLayerInGroup(prefs, 'Movement', defaults, 'satellites', -1);
  assert.equal(isDefaultLayerPanelPrefs(prefs), true);

  // Move flights up -> ['flights', 'satellites', 'military'].
  prefs = moveLayerInGroup(prefs, 'Movement', defaults, 'flights', -1);
  assert.deepEqual(prefs.orderByGroup.Movement, [
    'flights',
    'satellites',
    'military',
  ]);

  // Move military to index 0 via drag-and-drop helper.
  prefs = reorderLayerInGroup(
    prefs,
    'Movement',
    defaults,
    'military',
    'flights',
  );
  assert.deepEqual(prefs.orderByGroup.Movement, [
    'military',
    'flights',
    'satellites',
  ]);

  // Moving back to default order removes the redundant orderByGroup entry.
  prefs = reorderLayerInGroup(
    prefs,
    'Movement',
    defaults,
    'satellites',
    'military',
  );
  prefs = reorderLayerInGroup(
    prefs,
    'Movement',
    defaults,
    'military',
    'flights',
  );
  prefs = moveLayerInGroup(prefs, 'Movement', defaults, 'military', 1);
  assert.deepEqual(prefs.orderByGroup, {});

  prefs = toggleLayerHidden(prefs, 'flights');
  assert.deepEqual(prefs.hidden, ['flights']);
  prefs = toggleLayerHidden(prefs, 'flights');
  assert.deepEqual(prefs.hidden, []);
});

test('LayerPanel hides layers, reorders within each group, disables active hidden layers, and resets', async (t) => {
  localStorage.removeItem(LAYER_PANEL_PREFS_STORAGE_KEY);
  document.body.replaceChildren();

  const pinia = createPinia();
  const host = document.body.appendChild(document.createElement('div'));
  const app = createApp(LayerPanelsView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    localStorage.removeItem(LAYER_PANEL_PREFS_STORAGE_KEY);
  });

  const descriptors = [
    {
      id: 'satellites',
      name: 'Satellites',
      icon: '🛰',
      enabled: false,
      showInTogglePanel: true,
      stats: {},
    },
    {
      id: 'flights',
      name: 'Flights',
      icon: '✈',
      enabled: true,
      showInTogglePanel: true,
      stats: {},
    },
    {
      id: 'military',
      name: 'Military',
      icon: '★',
      enabled: false,
      showInTogglePanel: true,
      stats: {},
    },
    {
      id: 'earthquakes',
      name: 'Earthquakes',
      icon: '⚡',
      enabled: false,
      showInTogglePanel: true,
      stats: {},
    },
  ];
  const disableCalls = [];
  const panel = new LayerPanel({
    getLayers: () => descriptors,
    isEnabled: (id) => Boolean(descriptors.find((d) => d.id === id)?.enabled),
    setEnabled: async (id, next, meta) => {
      disableCalls.push({ id, next, meta });
      const target = descriptors.find((d) => d.id === id);
      if (target) target.enabled = next;
    },
    setLayerParams: () => {},
    getRowControls: () => null,
    hasRowControls: () => false,
  });
  t.after(() => panel.destroy());

  const list = document.getElementById('data-toggles');
  panel.mount(list);
  await nextTick();

  const visibleIds = () =>
    [...list.querySelectorAll('.data-toggle-row')].map(
      (row) => row.dataset.layerId,
    );
  const visibleGroups = () =>
    [...list.querySelectorAll('.data-layer-group-heading')].map(
      (heading) => heading.dataset.group,
    );

  assert.deepEqual(visibleIds(), [
    'satellites',
    'flights',
    'military',
    'earthquakes',
  ]);
  assert.deepEqual(visibleGroups(), ['group:Movement', 'group:Events']);

  const store = useLayerPrefsStore(pinia);

  // Reorder inside Movement only: move military above flights.
  store.moveLayer('Movement', 'military', -1);
  await nextTick();
  assert.deepEqual(visibleIds(), [
    'satellites',
    'military',
    'flights',
    'earthquakes',
  ]);

  // Reorder groups: move Events above Movement.
  store.moveGroup('Events', -1);
  await nextTick();
  assert.deepEqual(visibleGroups(), ['group:Events', 'group:Movement']);
  assert.deepEqual(visibleIds(), [
    'earthquakes',
    'satellites',
    'military',
    'flights',
  ]);
  // Move Events back down to restore default group order.
  store.moveGroup('Events', 1);
  await nextTick();
  assert.deepEqual(visibleGroups(), ['group:Movement', 'group:Events']);

  // Hide the sole layer in Events -> group heading disappears too.
  store.toggleHidden('earthquakes');
  await nextTick();
  assert.deepEqual(visibleIds(), ['satellites', 'military', 'flights']);
  assert.deepEqual(visibleGroups(), ['group:Movement']);
  assert.equal(store.hiddenCount, 1);

  // Hide an active layer (flights) -> turns it off on the globe and hides its row.
  store.toggleHidden('flights');
  await Promise.resolve();
  await nextTick();
  assert.deepEqual(disableCalls, [
    { id: 'flights', next: false, meta: { origin: 'user' } },
  ]);
  assert.deepEqual(visibleIds(), ['satellites', 'military']);
  assert.equal(store.hiddenCount, 2);

  // If a hidden layer is activated externally (e.g. share link), it reappears.
  descriptors.find((d) => d.id === 'earthquakes').enabled = true;
  panel._refreshTogglePanel();
  await nextTick();
  assert.deepEqual(visibleIds(), ['satellites', 'military', 'earthquakes']);
  assert.deepEqual(visibleGroups(), ['group:Movement', 'group:Events']);

  // Reset defaults restores original order and visibility.
  store.resetAll();
  await nextTick();
  assert.equal(store.hasCustomization, false);
  assert.deepEqual(visibleIds(), [
    'satellites',
    'flights',
    'military',
    'earthquakes',
  ]);
});
