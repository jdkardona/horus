import { h, render as renderVue } from 'vue';
import UcdpClusterList from './ucdp/UcdpClusterList.vue';
import UcdpSourcesControl from './ucdp/UcdpSourcesControl.vue';
import UcdpTimelineBar from './ucdp/UcdpTimelineBar.vue';
import { setContextListPresence } from './contextLists.js';
import { renderKey, watchContextListBody } from './contextListBody.js';

const LAYER_ID = 'ucdp-colombia';

/**
 * Armed Conflict (Colombia) UI controller:
 *  - Renders `UcdpClusterList` into `#ucdp-colombia-panel-body` (CONTEXT Lists tab).
 *  - Renders `UcdpTimelineBar` into `#ucdp-timeline-host` (floating bottom bar
 *    over the map, always kept current even while CONTEXT is folded or on Inspect).
 *  - Renders `UcdpSourcesControl` into `#ucdp-sources-panel` (lent directly
 *    underneath the layer row inside DATA LAYERS via RowPanel.vue).
 *  - Communicates exclusively through `setLayerParams`.
 */
export function createUcdpPanel({
  container,
  timelineContainer = null,
  sourcesContainer = null,
  setLayerParams = () => {},
  onPresence = (state) => setContextListPresence(LAYER_ID, state),
} = {}) {
  const doc =
    container?.ownerDocument ??
    timelineContainer?.ownerDocument ??
    sourcesContainer?.ownerDocument;
  if (!doc?.createElement) return null;

  const onParams = (params) =>
    setLayerParams(LAYER_ID, params, { origin: 'user' });

  let view = null;
  let destroyed = false;
  let shownListKey;
  let shownTimelineKey;
  let shownSourcesKey;

  const resolveTimelineHost = () =>
    timelineContainer ?? doc.getElementById?.('ucdp-timeline-host') ?? null;

  const resolveSourcesHost = () =>
    sourcesContainer ?? doc.getElementById?.('ucdp-sources-panel') ?? null;

  const body = container
    ? watchContextListBody(container, LAYER_ID, (options) =>
        renderList(options),
      )
    : null;

  function renderList({ force = false } = {}) {
    if (destroyed || !container) return;
    if (!body || !body.defer(force)) {
      const key = renderKey({ view });
      if (force || key === null || key !== shownListKey) {
        renderVue(h(UcdpClusterList, { view, onParams }), container);
      }
      shownListKey = key;
    }
  }

  function renderTimeline({ force = false } = {}) {
    if (destroyed) return;
    const host = resolveTimelineHost();
    if (!host) return;
    const key = renderKey({
      series: view?.series ?? null,
      params: view?.params ?? null,
      periodLabel: view?.periodLabel ?? null,
      years: view?.years ?? null,
      violenceTypes: view?.violenceTypes ?? null,
    });
    if (force || key === null || key !== shownTimelineKey) {
      renderVue(view ? h(UcdpTimelineBar, { view, onParams }) : null, host);
    }
    shownTimelineKey = key;
  }

  function renderSources({ force = false } = {}) {
    if (destroyed) return;
    const host = resolveSourcesHost();
    if (!host) return;
    const key = renderKey({ sources: view?.sources ?? null });
    if (force || key === null || key !== shownSourcesKey) {
      renderVue(view ? h(UcdpSourcesControl, { view, onParams }) : null, host);
    }
    shownSourcesKey = key;
  }

  function render({ force = false } = {}) {
    if (destroyed) return;
    renderList({ force });
    renderTimeline({ force });
    renderSources({ force });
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
      body?.disconnect();
      if (container) renderVue(null, container);
      const timelineHost = resolveTimelineHost();
      if (timelineHost) renderVue(null, timelineHost);
      const sourcesHost = resolveSourcesHost();
      if (sourcesHost) renderVue(null, sourcesHost);
      doc.documentElement?.classList?.remove(
        'has-ucdp-timeline',
        'has-ucdp-timeline-compact',
      );
      doc.documentElement?.style?.removeProperty('--ucdp-timeline-lift');
      onPresence(null);
    },
  };
}
