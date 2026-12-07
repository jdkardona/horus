import { h, render as renderVue } from 'vue';
import UcdpClusterList from './ucdp/UcdpClusterList.vue';
import { setContextListPresence } from './contextLists.js';
import { renderKey, watchContextListBody } from './contextListBody.js';

const LAYER_ID = 'ucdp-colombia';

/**
 * UCDP Colombia's list in CONTEXT: renders the `ucdp` view snapshot published
 * through `getRowControls()`, reports presence while the layer is enabled so
 * CONTEXT shows the tab, and forwards every user action via `setLayerParams`.
 */
export function createUcdpPanel({
  container,
  setLayerParams = () => {},
  onPresence = (state) => setContextListPresence(LAYER_ID, state),
} = {}) {
  const doc = container?.ownerDocument;
  if (!doc?.createElement) return null;

  const onParams = (params) =>
    setLayerParams(LAYER_ID, params, { origin: 'user' });

  let view = null;
  let destroyed = false;
  let shownKey;

  const body = watchContextListBody(container, LAYER_ID, (options) =>
    render(options),
  );

  function render({ force = false } = {}) {
    if (destroyed) return;
    if (!body.defer(force)) {
      const key = renderKey({ view });
      if (force || key === null || key !== shownKey) {
        renderVue(h(UcdpClusterList, { view, onParams }), container);
      }
      shownKey = key;
    }
    const count = view
      ? view.clusterEvents?.length || view.stats?.count || 0
      : null;
    onPresence(view ? { count } : null);
  }

  return {
    update(next) {
      view = next || null;
      render();
    },
    destroy() {
      destroyed = true;
      body.disconnect();
      renderVue(null, container);
      onPresence(null);
    },
  };
}
