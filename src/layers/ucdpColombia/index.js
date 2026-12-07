/**
 * @module layers/ucdpColombia
 * @description Historical armed conflict layer for Colombia fed by local UCDP
 * GED data. Renders a blurred Colombia-bounded heatmap via `globe.imagery`
 * underneath dynamic screen-space clusters (`src/geo/screenCluster.js`) and
 * distinct `type_of_violence` event markers via the neutral renderer draw port.
 */

import { fromDegrees } from '../../geo/ellipsoid.js';
import { horizonFrom } from '../../geo/horizon.js';
import { clusterScreenPoints } from '../../geo/screenCluster.js';
import {
  canvasOf,
  findCamera,
  findDraw,
  findFrame,
  findGlobe,
  findQuery,
} from '../../render/rendererOf.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { msg } from '../../i18n/marker.js';
import {
  UCDP_COLOMBIA_HOVER_SOURCE_ID,
  UCDP_COLOMBIA_LAYER_ID,
  UCDP_COLOMBIA_OVERLAY_SOURCE_ID,
  UCDP_COLOMBIA_PICK_PREFIX,
  UCDP_VIOLENCE_TYPES,
  buildTemporalIndex,
  buildTimelineSeries,
  dominantViolenceType,
  eventHeadline,
  filterEventsForPeriod,
  groupExactCoordinates,
  mapAnalystRecord,
  normalizeUcdpParams,
  violenceTypeInfo,
  yearMonthKey,
} from './model.js';
import {
  SPRITE_SCALE,
  clusterBadgeSprite,
  clusterPixelSize,
  eventMarkerSprite,
} from './sprites.js';
import {
  UCDP_HEAT_DEFAULTS,
  createColombiaHeatImagery,
} from './heatImagery.js';

export * from './model.js';
export { createUcdpColombiaSource } from './source.js';

const EVENT_PICK_PREFIX = `${UCDP_COLOMBIA_PICK_PREFIX}event:`;
const CLUSTER_PICK_PREFIX = `${UCDP_COLOMBIA_PICK_PREFIX}cluster:`;
const MARKER_PIXEL_SIZE = 24;
const CLUSTER_PIXEL_RANGE = 24;
const CLUSTER_MINIMUM_SIZE = 2;
const OVER_TERRAIN = Number.POSITIVE_INFINITY;

let instances = 0;

/**
 * Create one UCDP Colombia armed conflict layer instance.
 * @param {object} options
 * @param {{getSnapshot: Function}} options.source Portable UCDP CSV source.
 * @param {object} options.overlayHost World-overlay host for hover/labels.
 * @param {(viewer: object) => object} [options.input] Viewer input dispatcher.
 * @param {object} [options.picking] Shared pick registry.
 * @param {object} [options.context] Shared entity context store.
 * @param {{isPointerFree: () => boolean}} [options.pointer]
 * @param {{requestWorldFocus?: Function}} [options.focus]
 * @param {object} [options.text] Localized formatters.
 * @param {typeof createColombiaHeatImagery} [options.createHeatImageryImpl]
 */
export function createUcdpColombiaLayer({
  source,
  overlayHost,
  input = null,
  picking = null,
  context = null,
  pointer = null,
  focus = null,
  text = undefined,
  createHeatImageryImpl = createColombiaHeatImagery,
} = {}) {
  if (typeof source?.getSnapshot !== 'function') {
    throw new TypeError('UCDP Colombia requires a snapshot source');
  }
  if (!overlayHost) {
    throw new TypeError('UCDP Colombia requires an overlay host');
  }

  let _viewer = null;
  let _sets = null;
  let _heatImagery = null;
  let _panel = null;
  let _imageryHost = null;
  let _mapStackOff = null;
  let _cameraMoveEndOff = null;
  let _request = null;

  let _enabled = false;
  let _destroyed = false;
  let _loading = false;
  let _lastUpdate = null;
  let _lastError = null;
  let _layerOpacity = 1;

  // Full loaded dataset & indices (O(1) Year and Year-Month lookups).
  let _columns = [];
  let _loadStats = null;
  let _index = buildTemporalIndex([]);
  let _eventById = new Map();
  let _positionById = new Map();

  // Active temporal/filter parameters and sliced view.
  let _params = normalizeUcdpParams();
  let _periodEvents = [];
  let _periodEventById = new Map();
  let _series = buildTimelineSeries(_index, _params);

  // Screen-space clustering state (recomputed on period change and moveEnd).
  let _clusterState = null;
  let _clusters = [];
  let _clusterById = new Map();
  let _singleIds = [];

  // Selection state (wired to full hover/click/CONTEXT flows in Phases 3-4).
  let _selectedEventId = null;
  let _selectedClusterId = null;
  let _selectedClusterIds = [];
  let _hoveredEventId = null;
  let _contextId = null;

  const notifyPanel = () => _panel?.invalidate?.();
  const requestRender = () =>
    _viewer && findFrame(_viewer)?.requestRender?.(UCDP_COLOMBIA_LAYER_ID);

  function ensureHeatImagery() {
    if (!_heatImagery) {
      _heatImagery = createHeatImageryImpl({
        getHost: () => ({
          globe: _viewer ? findGlobe(_viewer) : null,
          kind: _imageryHost?.()?.kind ?? 'globe',
        }),
      });
      _heatImagery.setOpacity(UCDP_HEAT_DEFAULTS.opacity * _layerOpacity);
      _heatImagery.setShow(_enabled);
    }
    return _heatImagery;
  }

  function positionOf(event) {
    let pos = _positionById.get(event.id);
    if (!pos) {
      pos = fromDegrees(event.lon, event.lat);
      _positionById.set(event.id, pos);
    }
    return pos;
  }

  /**
   * Compute clusters and solitary events for the current `_periodEvents` and
   * camera pose using `clusterScreenPoints` (`src/geo/screenCluster.js`).
   * Co-located events (exact same lat/lon) always stay clustered at any zoom.
   */
  function computeClusters({ resetHistory = false } = {}) {
    if (resetHistory) _clusterState = null;
    if (!_periodEvents.length) {
      _clusters = [];
      _clusterById = new Map();
      _singleIds = [];
      return;
    }

    const query = _viewer ? findQuery(_viewer) : null;
    const camera = _viewer ? findCamera(_viewer) : null;
    const eye = camera?.pose?.() ?? null;
    const viewHeight = (_viewer && canvasOf(_viewer)?.clientHeight) || 0;

    if (query?.project && eye?.position && viewHeight > 0) {
      const horizon = horizonFrom(eye.position);
      const points = [];
      for (let i = 0; i < _periodEvents.length; i += 1) {
        const ev = _periodEvents[i];
        const position = positionOf(ev);
        if (!horizon.isPointVisible(position)) continue;
        const screen = query.project(position);
        if (!screen) continue;
        points.push({
          id: ev.id,
          position,
          screen,
          pixelSize: MARKER_PIXEL_SIZE,
        });
      }

      const result = clusterScreenPoints({
        points,
        pixelRange: CLUSTER_PIXEL_RANGE,
        minimumClusterSize: CLUSTER_MINIMUM_SIZE,
        viewHeight,
        eyeHeight: Number.isFinite(eye.height)
          ? eye.height
          : Number.POSITIVE_INFINITY,
        previous: _clusterState,
        project: (position) => query.project(position),
        isOccluded: (position) => !horizon.isPointVisible(position),
      });

      _clusterState = result.state;
      _singleIds = result.single;
      _clusters = result.clusters.map((cluster, idx) => {
        const members = cluster.ids
          .map((id) => _periodEventById.get(id))
          .filter(Boolean);
        return {
          id: `${cluster.ids[0]}:${cluster.ids.length}:${idx}`,
          position: cluster.position,
          ids: cluster.ids,
          count: cluster.ids.length,
          dominantType: dominantViolenceType(members),
          fatalities: members.reduce((sum, ev) => sum + (ev.best || 0), 0),
        };
      });
    } else {
      // Headless/no-camera fallback: group only exact duplicate coordinates so
      // tests and non-projected environments still produce deterministic sets.
      const groups = groupExactCoordinates(_periodEvents);
      const singles = [];
      const clusters = [];
      let idx = 0;
      for (const members of groups.values()) {
        if (members.length >= CLUSTER_MINIMUM_SIZE) {
          const ids = members.map((ev) => ev.id);
          clusters.push({
            id: `${ids[0]}:${ids.length}:${idx++}`,
            position: positionOf(members[0]),
            ids,
            count: ids.length,
            dominantType: dominantViolenceType(members),
            fatalities: members.reduce((sum, ev) => sum + (ev.best || 0), 0),
          });
        } else {
          singles.push(members[0].id);
        }
      }
      _clusters = clusters;
      _singleIds = singles;
    }

    _clusterById = new Map(_clusters.map((cluster) => [cluster.id, cluster]));
  }

  /** Push clustered badges and solitary event markers to the renderer draw sets. */
  function renderMarkers() {
    if (!_sets) return;
    const icons = [];
    const points = [];

    for (let i = 0; i < _singleIds.length; i += 1) {
      const event = _periodEventById.get(_singleIds[i]);
      if (!event) continue;
      const isSelected = event.id === _selectedEventId;
      const isHovered = event.id === _hoveredEventId;
      const pos = positionOf(event);
      const id = `${EVENT_PICK_PREFIX}${event.id}`;
      const size = isSelected ? MARKER_PIXEL_SIZE + 4 : MARKER_PIXEL_SIZE;
      const sprite = eventMarkerSprite({
        typeOfViolence: event.typeOfViolence,
        selected: isSelected,
        hovered: isHovered,
      });
      const meta = {
        kind: 'event',
        eventId: event.id,
        typeOfViolence: event.typeOfViolence,
      };
      if (sprite) {
        icons.push({
          id,
          pos,
          height: 'clampGround',
          image: sprite,
          size: [
            Math.round(size * SPRITE_SCALE),
            Math.round(size * SPRITE_SCALE),
          ],
          alpha: _layerOpacity,
          disableDepthTest: OVER_TERRAIN,
          meta,
        });
      } else {
        const type = violenceTypeInfo(event.typeOfViolence);
        points.push({
          id,
          pos,
          height: 'clampGround',
          pixelSize: size,
          color: [...type.rgba.slice(0, 3), _layerOpacity],
          outlineColor: isSelected ? [0, 0.83, 1, 1] : [0, 0, 0, 0.85],
          outlineWidth: isSelected ? 3 : 1.5,
          disableDepthTest: OVER_TERRAIN,
          meta,
        });
      }
    }

    for (let i = 0; i < _clusters.length; i += 1) {
      const cluster = _clusters[i];
      const isSelected = cluster.id === _selectedClusterId;
      const size = clusterPixelSize(cluster.count);
      const id = `${CLUSTER_PICK_PREFIX}${cluster.id}`;
      const sprite = clusterBadgeSprite({
        count: cluster.count,
        dominantType: cluster.dominantType,
        selected: isSelected,
      });
      const meta = {
        kind: 'cluster',
        clusterId: cluster.id,
        eventIds: cluster.ids,
        count: cluster.count,
        dominantType: cluster.dominantType,
      };
      if (sprite) {
        icons.push({
          id,
          pos: cluster.position,
          height: 'clampGround',
          image: sprite,
          size: [
            Math.round(size * SPRITE_SCALE),
            Math.round(size * SPRITE_SCALE),
          ],
          alpha: _layerOpacity,
          disableDepthTest: OVER_TERRAIN,
          meta,
        });
      } else {
        const type = violenceTypeInfo(cluster.dominantType);
        points.push({
          id,
          pos: cluster.position,
          height: 'clampGround',
          pixelSize: size,
          color: [...type.rgba.slice(0, 3), _layerOpacity],
          outlineColor: isSelected ? [0, 0.83, 1, 1] : [0, 0, 0, 0.9],
          outlineWidth: isSelected ? 3 : 2,
          disableDepthTest: OVER_TERRAIN,
          meta,
        });
      }
    }

    _sets.icons.set(icons);
    _sets.points.set(points);
    requestRender();
  }

  /** Re-slice active period events, rebuild heatmap, re-cluster and repaint. */
  function rebuildView({ rebuildHeat = true, resetClusters = false } = {}) {
    _periodEvents = filterEventsForPeriod(_index, _params);
    _periodEventById = new Map(_periodEvents.map((ev) => [ev.id, ev]));
    _series = buildTimelineSeries(_index, _params);

    if (_selectedEventId && !_periodEventById.has(_selectedEventId)) {
      clearSelection();
    }
    if (_enabled && rebuildHeat) {
      ensureHeatImagery().setEvents(_periodEvents);
      ensureHeatImagery().setShow(true);
    }
    if (_enabled) {
      computeClusters({ resetHistory: resetClusters });
      renderMarkers();
    }
    notifyPanel();
  }

  function installCameraListener() {
    if (_cameraMoveEndOff || !_viewer) return;
    const camera = findCamera(_viewer);
    if (!camera?.on) return;
    _cameraMoveEndOff = camera.on('moveEnd', () => {
      if (!_enabled || !_periodEvents.length) return;
      computeClusters();
      renderMarkers();
    });
  }

  function removeCameraListener() {
    _cameraMoveEndOff?.();
    _cameraMoveEndOff = null;
  }

  function resolveEvent(id) {
    const key = String(id ?? '');
    if (_eventById.has(key)) return _eventById.get(key);
    if (key.startsWith(EVENT_PICK_PREFIX)) {
      return _eventById.get(key.slice(EVENT_PICK_PREFIX.length)) ?? null;
    }
    return null;
  }

  function publishContext(event, select = false) {
    if (!context || !event) return;
    const id = `${EVENT_PICK_PREFIX}${event.id}`;
    try {
      if (_contextId && _contextId !== id) {
        context.getContextStore().entities.delete(_contextId);
      }
      const carrier = { show: true };
      context.registerEntityContext(carrier, {
        id,
        layerId: UCDP_COLOMBIA_LAYER_ID,
        layerName: layer.name,
        source: layer.source,
        dataSource: {
          get show() {
            return _enabled;
          },
        },
        targetPosition: positionOf(event),
        label: eventHeadline(event),
        latitude: event.lat,
        longitude: event.lon,
        properties: mapAnalystRecord(event),
      });
      _contextId = id;
      if (select) context.selectEntityContext(carrier);
    } catch {
      // Context store unavailable (e.g. headless test).
    }
  }

  function clearContext() {
    if (!context || !_contextId) return;
    try {
      context.clearSelectedEntityContextForLayer(UCDP_COLOMBIA_LAYER_ID);
      context.getContextStore().entities.delete(_contextId);
    } catch {
      // Ignore cleanup errors when store is unavailable.
    }
    _contextId = null;
  }

  function clearSelection() {
    const changed = Boolean(_selectedEventId || _selectedClusterId);
    _selectedEventId = null;
    _selectedClusterId = null;
    _selectedClusterIds = [];
    clearContext();
    if (changed && _enabled) {
      renderMarkers();
      notifyPanel();
    }
  }

  function selectEvent(eventId, { center = true } = {}) {
    const event = resolveEvent(eventId);
    if (!_enabled || !event) return false;
    _selectedEventId = event.id;
    publishContext(event, true);
    renderMarkers();
    notifyPanel();
    if (center) {
      focus?.requestWorldFocus?.({
        kind: 'ucdp-event',
        id: `${EVENT_PICK_PREFIX}${event.id}`,
        label: eventHeadline(event),
        position: positionOf(event),
        rangeM: 35_000,
      });
    }
    return true;
  }

  function periodLabel() {
    return _params.mode === 'month'
      ? yearMonthKey(_params.year, _params.month)
      : String(_params.year);
  }

  const layer = {
    id: UCDP_COLOMBIA_LAYER_ID,
    name: 'Colombia Conflict (UCDP)',
    icon: '✦',
    source: 'UCDP GED',
    // Historical static dataset: loads once on enable, never polls on a timer.
    updateInterval: 0,

    init(viewer, { panel = null } = {}) {
      if (_viewer) {
        throw new Error('UCDP Colombia layer is already initialized');
      }
      _viewer = viewer;
      _panel = panel;
      const draw = viewer ? findDraw(viewer) : null;
      if (draw) {
        const base = `${UCDP_COLOMBIA_LAYER_ID}:${++instances}`;
        _sets = {
          points: draw.points({
            id: `${base}:points`,
            clampTo: 'both',
            show: false,
          }),
          icons: draw.icons({
            id: `${base}:icons`,
            clampTo: 'both',
            show: false,
          }),
        };
      }
      overlayHost.setVisible(UCDP_COLOMBIA_OVERLAY_SOURCE_ID, false);
      overlayHost.setVisible(UCDP_COLOMBIA_HOVER_SOURCE_ID, false);
    },

    attachShellServices(services) {
      _mapStackOff?.();
      _mapStackOff = null;
      _imageryHost =
        typeof services?.imageryHost === 'function'
          ? services.imageryHost
          : null;
      if (typeof services?.onMapStackChanged === 'function') {
        _mapStackOff = services.onMapStackChanged(() => {
          if (_enabled) _heatImagery?.rehome?.();
        });
      }
      if (_enabled) _heatImagery?.rehome?.();
    },

    enable() {
      if (_destroyed || _enabled) return;
      _enabled = true;
      if (_sets) {
        _sets.icons.show = true;
        _sets.points.show = true;
      }
      overlayHost.setVisible(UCDP_COLOMBIA_OVERLAY_SOURCE_ID, true);
      overlayHost.setVisible(UCDP_COLOMBIA_HOVER_SOURCE_ID, true);
      picking?.registerPickOwner?.(
        UCDP_COLOMBIA_LAYER_ID,
        (id) => _enabled && String(id).startsWith(UCDP_COLOMBIA_PICK_PREFIX),
      );
      installCameraListener();
      if (_index.events.length > 0) {
        rebuildView({ rebuildHeat: true, resetClusters: true });
      }
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      removeCameraListener();
      picking?.unregisterPickOwner?.(UCDP_COLOMBIA_LAYER_ID);
      clearSelection();
      _hoveredEventId = null;
      if (_sets) {
        _sets.icons.show = false;
        _sets.points.show = false;
      }
      _heatImagery?.setShow(false);
      overlayHost.clearSource(UCDP_COLOMBIA_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(UCDP_COLOMBIA_OVERLAY_SOURCE_ID, false);
      overlayHost.clearSource(UCDP_COLOMBIA_HOVER_SOURCE_ID);
      overlayHost.setVisible(UCDP_COLOMBIA_HOVER_SOURCE_ID, false);
      notifyPanel();
      requestRender();
    },

    async update() {
      if (!_enabled || _destroyed) return false;
      // Already loaded in memory: just make sure visuals are synced.
      if (_index.events.length > 0) {
        rebuildView({ rebuildHeat: true, resetClusters: true });
        return true;
      }
      _request?.abort();
      const controller = new AbortController();
      _request = controller;
      _loading = true;
      _lastError = null;
      notifyPanel();
      try {
        const snapshot = await source.getSnapshot({
          signal: controller.signal,
        });
        if (controller.signal.aborted || _request !== controller || !_enabled) {
          return false;
        }
        const events = snapshot?.events || [];
        _columns = snapshot?.columns || [];
        _loadStats = snapshot?.stats || null;
        _index = buildTemporalIndex(events);
        _eventById = new Map(events.map((ev) => [ev.id, ev]));
        _positionById = new Map();
        _params = normalizeUcdpParams(_params, _index);
        _lastUpdate = Date.now();
        _lastError = null;
        _loading = false;
        rebuildView({ rebuildHeat: true, resetClusters: true });
        return true;
      } catch (error) {
        if (controller.signal.aborted || _request !== controller || !_enabled) {
          return false;
        }
        _loading = false;
        _lastError = error?.message || msg('UCDP Colombia dataset unavailable');
        notifyPanel();
        return false;
      } finally {
        if (_request === controller) _request = null;
      }
    },

    destroy() {
      if (_destroyed) return;
      _destroyed = true;
      _request?.abort();
      _request = null;
      _enabled = false;
      removeCameraListener();
      _mapStackOff?.();
      _mapStackOff = null;
      picking?.unregisterPickOwner?.(UCDP_COLOMBIA_LAYER_ID);
      clearSelection();
      _heatImagery?.destroy();
      _heatImagery = null;
      overlayHost.clearSource(UCDP_COLOMBIA_OVERLAY_SOURCE_ID);
      overlayHost.setVisible(UCDP_COLOMBIA_OVERLAY_SOURCE_ID, false);
      overlayHost.clearSource(UCDP_COLOMBIA_HOVER_SOURCE_ID);
      overlayHost.setVisible(UCDP_COLOMBIA_HOVER_SOURCE_ID, false);
      _sets?.icons?.dispose?.();
      _sets?.points?.dispose?.();
      _sets = null;
      _viewer = null;
      _panel = null;
      _index = buildTemporalIndex([]);
      _eventById = new Map();
      _positionById = new Map();
      _periodEvents = [];
      _periodEventById = new Map();
      _clusters = [];
      _clusterById = new Map();
      _singleIds = [];
      _clusterState = null;
      _lastUpdate = null;
      _lastError = null;
    },

    getParams() {
      return {
        ..._params,
        violenceTypes: [..._params.violenceTypes],
      };
    },

    setParams(next = {}) {
      if (!next || typeof next !== 'object') return false;
      if (next.clear === true) {
        clearSelection();
        return true;
      }
      if (typeof next.selectEventId === 'string') {
        return selectEvent(next.selectEventId, {
          center: next.focus !== false,
        });
      }
      if (Array.isArray(next.selectClusterIds)) {
        _selectedClusterIds = next.selectClusterIds.filter((id) =>
          _periodEventById.has(id),
        );
        _selectedClusterId =
          typeof next.clusterId === 'string' ? next.clusterId : null;
        if (_enabled) {
          renderMarkers();
          notifyPanel();
        }
        return true;
      }

      const updated = normalizeUcdpParams(next, _index, _params);
      const changed = JSON.stringify(updated) !== JSON.stringify(_params);
      _params = updated;
      if (changed) {
        _selectedClusterId = null;
        _selectedClusterIds = [];
        rebuildView({ rebuildHeat: true, resetClusters: true });
      }
      return changed;
    },

    setLayerOpacity(alpha) {
      const next = Number.isFinite(alpha) ? Math.min(1, Math.max(0, alpha)) : 1;
      if (next === _layerOpacity) return;
      _layerOpacity = next;
      _heatImagery?.setOpacity(UCDP_HEAT_DEFAULTS.opacity * _layerOpacity);
      if (_enabled) renderMarkers();
    },

    pickById(id, options) {
      return selectEvent(id, options);
    },

    isSelected(id) {
      const event = resolveEvent(id);
      return Boolean(event && event.id === _selectedEventId);
    },

    clearSelection,

    getContextRecord(id) {
      const event = _enabled ? resolveEvent(id) : null;
      return event ? mapAnalystRecord(event) : null;
    },

    listsSeen: true,

    getAnalystRecords(maxCount = 2000) {
      if (!_enabled || !_periodEvents.length) return [];
      const limit = analystRecordLimit(maxCount, { fallback: 2000, min: 1 });
      return _periodEvents.slice(0, limit).map(mapAnalystRecord);
    },

    getRowControls() {
      if (!_enabled) return null;
      return {
        ucdp: {
          params: layer.getParams(),
          periodLabel: periodLabel(),
          years: _index.years,
          departments: _index.departments,
          violenceTypes: Object.values(UCDP_VIOLENCE_TYPES),
          series: _series,
          stats: layer.getStats(),
          selectedEventId: _selectedEventId,
          selectedClusterId: _selectedClusterId,
          clusterEvents: _selectedClusterIds
            .map((id) => _periodEventById.get(id))
            .filter(Boolean)
            .map(mapAnalystRecord),
        },
      };
    },

    getStats() {
      let fatalities = 0;
      for (let i = 0; i < _periodEvents.length; i += 1) {
        fatalities += _periodEvents[i].best || 0;
      }
      return {
        count: _periodEvents.length,
        totalCount: _index.totalEvents,
        fatalities,
        clusters: _clusters.length,
        singles: _singleIds.length,
        periodLabel: periodLabel(),
        columnsCount: _columns.length,
        excludedIncongruent: _loadStats?.excludedIncongruent ?? 0,
        loading: _loading,
        lastUpdate: _lastUpdate,
        lastError: _lastError,
      };
    },

    /** Expose read-only cluster/testing introspection without leaking internals. */
    getClusters() {
      return _clusters.map((cluster) => ({
        id: cluster.id,
        count: cluster.count,
        dominantType: cluster.dominantType,
        fatalities: cluster.fatalities,
        ids: [...cluster.ids],
      }));
    },
  };

  return layer;
}
