/**
 * @module layers/ucdpColombia
 * @description Historical armed conflict layer for Colombia fed by local UCDP
 * GED data. Renders a blurred Colombia-bounded heatmap via `globe.imagery`
 * underneath dynamic screen-space clusters (`src/geo/screenCluster.js`) and
 * distinct `type_of_violence` event markers via the neutral renderer draw port.
 *
 * Interaction:
 *  - Hover over a solitary event shows a compact summary via `overlayHost`
 *    (throttled, paused during camera motion; clusters do not show hover cards).
 *  - Click on a solitary event selects it in the shared Context store.
 *  - Click on a cluster (including exact duplicate coordinates) opens the
 *    selectable member list in `CONTEXT`.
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
import {
  SELECTED_CARD_SOURCE_OPTIONS,
  selectedCard,
} from '../../overlays/worldOverlayTokens.js';
import {
  isTrackingClickGesture,
  isTrackingSelectionGesture,
} from '../../data/trackingClickGesture.js';
import { analystRecordLimit } from '../../data/analystRecordLimit.js';
import { msg } from '../../i18n/marker.js';
import {
  CONFLICT_ALL_SOURCE_IDS,
  CONFLICT_SOURCES,
  UCDP_COLOMBIA_HOVER_SOURCE_ID,
  UCDP_COLOMBIA_LAYER_ID,
  UCDP_COLOMBIA_OVERLAY_SOURCE_ID,
  UCDP_COLOMBIA_PICK_PREFIX,
  UCDP_VIOLENCE_TYPES,
  buildTemporalIndex,
  buildTimelineSeries,
  describeHoverSummary,
  dominantViolenceType,
  eventHeadline,
  filterEventsForPeriod,
  groupExactCoordinates,
  latestPeriodForSources,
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
  heatZoomFactor,
} from './heatImagery.js';

export * from './model.js';
export { createUcdpColombiaSource } from './source.js';

export const UCDP_EVENT_PICK_PREFIX = `${UCDP_COLOMBIA_PICK_PREFIX}event:`;
export const UCDP_CLUSTER_PICK_PREFIX = `${UCDP_COLOMBIA_PICK_PREFIX}cluster:`;
const MARKER_PIXEL_SIZE = 24;
const CLUSTER_PIXEL_RANGE = 24;
const CLUSTER_MINIMUM_SIZE = 2;
const HOVER_PICK_THROTTLE_MS = 90;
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
 * @param {() => void} [options.showClusterList] Opens the cluster list in CONTEXT.
 * @param {() => void} [options.revealEventCard] Reveals the selected event card in CONTEXT.
 * @param {object} [options.text] Localized formatters.
 * @param {() => number} [options.now] Clock for hover throttle (injectable for tests).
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
  showClusterList = null,
  revealEventCard = null,
  text = undefined,
  now = () => Date.now(),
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
  let _cameraChangedOff = null;
  let _cameraMoveStartOff = null;
  let _cameraMoveEndOff = null;
  let _clickOff = null;
  let _moveOff = null;
  let _request = null;

  let _enabled = false;
  let _destroyed = false;
  let _loading = false;
  let _cameraMoving = false;
  let _lastHoverPickAt = -Infinity;
  let _lastUpdate = null;
  let _lastError = null;
  let _layerOpacity = 1;
  let _lastHeatOpacity = null;
  let _lastHeatShow = null;

  // Full loaded dataset & indices (O(1) Year and Year-Month lookups).
  let _columns = [];
  let _loadStats = null;
  let _sourceMeta = {};
  const _refreshingSources = new Set();
  const _sourceErrors = new Map();
  let _hasUserParams = false;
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

  // Selection and hover state.
  let _selectedEventId = null;
  let _selectedClusterId = null;
  let _selectedClusterIds = [];
  let _hoveredEventId = null;
  let _contextId = null;

  const notifyPanel = () => _panel?.invalidate?.();
  const requestRender = () =>
    _viewer && findFrame(_viewer)?.requestRender?.(UCDP_COLOMBIA_LAYER_ID);

  function syncHeatVisibility({ requestFrame = false } = {}) {
    if (!_heatImagery) return;
    const heightM = _viewer ? findCamera(_viewer)?.pose?.()?.height : null;
    const zoomFactor = heatZoomFactor(heightM);
    const effectiveOpacity =
      UCDP_HEAT_DEFAULTS.opacity * _layerOpacity * zoomFactor;
    const shouldShow = _enabled && effectiveOpacity > 0.005;
    const changed =
      _lastHeatShow !== shouldShow ||
      _lastHeatOpacity === null ||
      Math.abs(_lastHeatOpacity - effectiveOpacity) > 0.002;
    _lastHeatShow = shouldShow;
    _lastHeatOpacity = effectiveOpacity;
    _heatImagery.setOpacity(effectiveOpacity);
    _heatImagery.setShow(shouldShow);
    if (requestFrame && changed) requestRender();
  }

  function ensureHeatImagery() {
    if (!_heatImagery) {
      _heatImagery = createHeatImageryImpl({
        getHost: () => ({
          globe: _viewer ? findGlobe(_viewer) : null,
          kind: _imageryHost?.()?.kind ?? 'globe',
        }),
      });
      syncHeatVisibility();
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

  function isOwnHit(hit) {
    if (!hit || hit.surface || !_sets) return false;
    return hit.set === _sets.icons.id || hit.set === _sets.points.id;
  }

  function eventIdFromHit(hit) {
    if (!isOwnHit(hit) || typeof hit.id !== 'string') return null;
    if (!hit.id.startsWith(UCDP_EVENT_PICK_PREFIX)) return null;
    return hit.id.slice(UCDP_EVENT_PICK_PREFIX.length) || null;
  }

  function clusterIdFromHit(hit) {
    if (!isOwnHit(hit) || typeof hit.id !== 'string') return null;
    if (!hit.id.startsWith(UCDP_CLUSTER_PICK_PREFIX)) return null;
    return hit.id.slice(UCDP_CLUSTER_PICK_PREFIX.length) || null;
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
    if (_hoveredEventId && !_singleIds.includes(_hoveredEventId)) {
      clearHover({ repaint: false });
    }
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
      const id = `${UCDP_EVENT_PICK_PREFIX}${event.id}`;
      const size = isSelected
        ? MARKER_PIXEL_SIZE + 4
        : isHovered
          ? MARKER_PIXEL_SIZE + 2
          : MARKER_PIXEL_SIZE;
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
          outlineColor: isSelected
            ? [0, 0.83, 1, 1]
            : isHovered
              ? [1, 1, 1, 1]
              : [0, 0, 0, 0.85],
          outlineWidth: isSelected ? 3 : isHovered ? 2.2 : 1.5,
          disableDepthTest: OVER_TERRAIN,
          meta,
        });
      }
    }

    for (let i = 0; i < _clusters.length; i += 1) {
      const cluster = _clusters[i];
      const isSelected = cluster.id === _selectedClusterId;
      const size = clusterPixelSize(cluster.count);
      const id = `${UCDP_CLUSTER_PICK_PREFIX}${cluster.id}`;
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

  /** Publish a compact hover card over a solitary event in `overlayHost`. */
  function publishHover(event) {
    const summary = describeHoverSummary(event, text);
    const card = selectedCard({
      id: `ucdp-hover:${event.id}`,
      interactive: false,
      stateless: true,
      title: summary.title,
      details: summary.details,
      accent: summary.accent,
      position: positionOf(event),
      gapPx: 16,
    });
    overlayHost.setEntries(
      UCDP_COLOMBIA_HOVER_SOURCE_ID,
      [card],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    overlayHost.setVisible(UCDP_COLOMBIA_HOVER_SOURCE_ID, true);
  }

  function clearHover({ repaint = true } = {}) {
    if (!_hoveredEventId) return;
    _hoveredEventId = null;
    overlayHost.setEntries(
      UCDP_COLOMBIA_HOVER_SOURCE_ID,
      [],
      SELECTED_CARD_SOURCE_OPTIONS,
    );
    if (repaint && _enabled) renderMarkers();
  }

  /**
   * Throttled pointer-move handler: shows a summary card ONLY when pointing
   * at a solitary event icon. Clusters and empty space clear any hover card.
   */
  function handleHoverMove(movement) {
    if (
      !_enabled ||
      _destroyed ||
      _cameraMoving ||
      (pointer && !pointer.isPointerFree())
    ) {
      clearHover();
      return;
    }
    const pos = movement?.pickPosition ?? movement?.endPosition;
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;

    const currentMs = now();
    if (currentMs - _lastHoverPickAt < HOVER_PICK_THROTTLE_MS) return;
    _lastHoverPickAt = currentMs;

    const query = _viewer ? findQuery(_viewer) : null;
    if (!query?.pick) return;
    let hit = null;
    try {
      hit = query.pick(pos.x, pos.y);
    } catch {
      hit = null;
    }
    const eventId = eventIdFromHit(hit);
    const event = eventId ? _periodEventById.get(eventId) : null;
    if (!event) {
      clearHover();
      return;
    }
    if (_hoveredEventId === event.id) return;
    _hoveredEventId = event.id;
    publishHover(event);
    renderMarkers();
  }

  /** Sort cluster members newest first, then highest `best` fatalities first. */
  function sortClusterIds(ids) {
    return [...new Set(ids)]
      .map((id) => _periodEventById.get(id))
      .filter(Boolean)
      .sort(
        (a, b) =>
          (b.timeMs ?? 0) - (a.timeMs ?? 0) ||
          (b.best ?? 0) - (a.best ?? 0) ||
          a.id.localeCompare(b.id),
      )
      .map((ev) => ev.id);
  }

  /**
   * Handle globe clicks:
   *  - Solitary event -> select in Context and reveal its technical card.
   *  - Cluster (or exact duplicate coordinates) -> publish sorted member list
   *    and open the selectable list in `CONTEXT`.
   *  - Clean click on empty space -> clear selection.
   */
  function handleClick(click) {
    if (
      !_enabled ||
      _destroyed ||
      (pointer && !pointer.isPointerFree()) ||
      !isTrackingSelectionGesture(click?.gesture)
    ) {
      return;
    }
    const topCard = picking?.clickCard?.(click);
    if (topCard) return;

    const hit = click.topHit ?? click.hit;
    const eventId = eventIdFromHit(hit);
    if (eventId && _periodEventById.has(eventId)) {
      clearHover({ repaint: false });
      _selectedClusterId = null;
      _selectedClusterIds = [];
      selectEvent(eventId, { center: false, reveal: true });
      return;
    }

    const clusterId = clusterIdFromHit(hit);
    if (clusterId) {
      const cluster = _clusterById.get(clusterId);
      const rawIds = cluster?.ids ?? hit?.meta?.eventIds ?? [];
      const sortedIds = sortClusterIds(rawIds);
      if (!sortedIds.length) return;
      clearHover({ repaint: false });
      if (_selectedEventId && !sortedIds.includes(_selectedEventId)) {
        _selectedEventId = null;
        clearContext();
      }
      _selectedClusterId = cluster?.id ?? clusterId;
      _selectedClusterIds = sortedIds;
      renderMarkers();
      notifyPanel();
      showClusterList?.();
      return;
    }

    const pickId = picking?.resolvePickId?.(hit) ?? hit?.id ?? null;
    if (
      pickId &&
      picking?.isOwnedByOtherLayer?.(UCDP_COLOMBIA_LAYER_ID, pickId)
    ) {
      return;
    }
    if (isTrackingClickGesture(click?.gesture)) {
      clearHover({ repaint: false });
      clearSelection();
    }
  }

  /** Re-slice active period events, rebuild heatmap, re-cluster and repaint. */
  function rebuildView({ rebuildHeat = true, resetClusters = false } = {}) {
    _periodEvents = filterEventsForPeriod(_index, _params);
    _periodEventById = new Map(_periodEvents.map((ev) => [ev.id, ev]));
    _series = buildTimelineSeries(_index, _params);

    if (_selectedEventId && !_periodEventById.has(_selectedEventId)) {
      clearSelection();
    }
    if (_hoveredEventId && !_periodEventById.has(_hoveredEventId)) {
      clearHover({ repaint: false });
    }
    if (_enabled && rebuildHeat) {
      ensureHeatImagery().setEvents(_periodEvents);
      syncHeatVisibility();
    }
    if (_enabled) {
      computeClusters({ resetHistory: resetClusters });
      renderMarkers();
    }
    notifyPanel();
  }

  function installCameraListeners() {
    if (!_viewer) return;
    const camera = findCamera(_viewer);
    if (!camera?.on) return;
    if (!_cameraChangedOff) {
      _cameraChangedOff = camera.on(
        'changed',
        () => {
          if (_enabled) syncHeatVisibility({ requestFrame: true });
        },
        { threshold: 0.02 },
      );
    }
    if (!_cameraMoveStartOff) {
      _cameraMoveStartOff = camera.on('moveStart', () => {
        _cameraMoving = true;
        clearHover();
      });
    }
    if (!_cameraMoveEndOff) {
      _cameraMoveEndOff = camera.on('moveEnd', () => {
        _cameraMoving = false;
        if (!_enabled) return;
        syncHeatVisibility({ requestFrame: true });
        if (!_periodEvents.length) return;
        computeClusters();
        renderMarkers();
      });
    }
  }

  function removeCameraListeners() {
    _cameraChangedOff?.();
    _cameraChangedOff = null;
    _cameraMoveStartOff?.();
    _cameraMoveStartOff = null;
    _cameraMoveEndOff?.();
    _cameraMoveEndOff = null;
    _cameraMoving = false;
  }

  function installInputListeners() {
    if (!input || !_viewer) return;
    let dispatcher = null;
    try {
      dispatcher = input(_viewer) ?? null;
    } catch {
      dispatcher = null;
    }
    if (!dispatcher) return;
    if (!_clickOff && typeof dispatcher.onClick === 'function') {
      _clickOff = dispatcher.onClick(handleClick);
    }
    if (!_moveOff && typeof dispatcher.onPointer === 'function') {
      _moveOff = dispatcher.onPointer('move', handleHoverMove);
    }
  }

  function removeInputListeners() {
    _clickOff?.();
    _clickOff = null;
    _moveOff?.();
    _moveOff = null;
    _lastHoverPickAt = -Infinity;
  }

  function resolveEvent(id) {
    const key = String(id ?? '');
    if (_eventById.has(key)) return _eventById.get(key);
    if (key.startsWith(UCDP_EVENT_PICK_PREFIX)) {
      return _eventById.get(key.slice(UCDP_EVENT_PICK_PREFIX.length)) ?? null;
    }
    return null;
  }

  function publishContext(event, select = false) {
    if (!context || !event) return;
    const id = `${UCDP_EVENT_PICK_PREFIX}${event.id}`;
    try {
      if (_contextId && _contextId !== id) {
        context.getContextStore().entities.delete(_contextId);
      }
      const carrier = { show: true };
      context.registerEntityContext(carrier, {
        id,
        layerId: UCDP_COLOMBIA_LAYER_ID,
        layerName: layer.name,
        source: event.sourceLabel || layer.source,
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

  function selectEvent(eventId, { center = true, reveal = false } = {}) {
    const event = resolveEvent(eventId);
    if (!_enabled || !event) return false;
    _selectedEventId = event.id;
    publishContext(event, true);
    renderMarkers();
    notifyPanel();
    if (reveal) revealEventCard?.();
    if (center) {
      focus?.requestWorldFocus?.({
        kind: 'ucdp-event',
        id: `${UCDP_EVENT_PICK_PREFIX}${event.id}`,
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

  function applyLoadedSnapshot(snapshot, { resetToLatest = false } = {}) {
    const events = snapshot?.events || [];
    _columns = snapshot?.columns || [];
    _loadStats = snapshot?.stats || null;
    _sourceMeta = snapshot?.sourceMeta || {};
    _index = buildTemporalIndex(events);
    _eventById = new Map(events.map((ev) => [ev.id, ev]));
    _positionById = new Map();
    if (resetToLatest && !_hasUserParams) {
      // By default, open on the most recent month with data across active sources.
      const latest = latestPeriodForSources(_index, _params.sources);
      _params = normalizeUcdpParams(
        latest ? { mode: 'month', year: latest.year, month: latest.month } : {},
        _index,
        _params,
      );
    } else {
      _params = normalizeUcdpParams(_params, _index);
    }
    _lastUpdate = Date.now();
    _lastError = null;
  }

  async function refreshOneSource(sourceId) {
    if (
      _destroyed ||
      !Object.hasOwn(CONFLICT_SOURCES, sourceId) ||
      typeof source.refreshSource !== 'function'
    ) {
      return false;
    }
    if (_refreshingSources.has(sourceId)) return false;
    _refreshingSources.add(sourceId);
    _sourceErrors.delete(sourceId);
    notifyPanel();
    try {
      const snapshot = await source.refreshSource(sourceId);
      if (_destroyed) return false;
      applyLoadedSnapshot(snapshot, { resetToLatest: false });
      rebuildView({ rebuildHeat: true, resetClusters: true });
      return true;
    } catch (error) {
      _sourceErrors.set(sourceId, error?.message || 'Refresh failed');
      notifyPanel();
      return false;
    } finally {
      _refreshingSources.delete(sourceId);
      notifyPanel();
    }
  }

  function buildSourcesView() {
    return CONFLICT_ALL_SOURCE_IDS.map((id) => {
      const def = CONFLICT_SOURCES[id];
      const meta = _sourceMeta[id] || null;
      return {
        id,
        label: def.label,
        shortLabel: def.shortLabel,
        provider: def.provider,
        active: _params.sources.includes(id),
        available: meta ? meta.available : id === 'ucdp',
        count: meta?.count ?? 0,
        updatedAt: meta?.updatedAt ?? null,
        latestEventDate: meta?.latestEventDate ?? null,
        sourceUrl: meta?.sourceUrl ?? null,
        refreshing: _refreshingSources.has(id),
        error: _sourceErrors.get(id) ?? null,
      };
    });
  }

  const layer = {
    id: UCDP_COLOMBIA_LAYER_ID,
    name: 'Armed Conflict (Colombia)',
    icon: '✦',
    source: 'UCDP · MinDefensa',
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
      installCameraListeners();
      installInputListeners();
      if (_index.events.length > 0) {
        rebuildView({ rebuildHeat: true, resetClusters: true });
      }
    },

    disable() {
      _request?.abort();
      _request = null;
      _enabled = false;
      removeCameraListeners();
      removeInputListeners();
      picking?.unregisterPickOwner?.(UCDP_COLOMBIA_LAYER_ID);
      clearHover({ repaint: false });
      clearSelection();
      if (_sets) {
        _sets.icons.show = false;
        _sets.points.show = false;
      }
      _lastHeatShow = false;
      _lastHeatOpacity = null;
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
        applyLoadedSnapshot(snapshot, { resetToLatest: true });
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
      removeCameraListeners();
      removeInputListeners();
      _mapStackOff?.();
      _mapStackOff = null;
      picking?.unregisterPickOwner?.(UCDP_COLOMBIA_LAYER_ID);
      clearHover({ repaint: false });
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

    /**
     * Map a globe pick id to its Context record id: solitary events resolve to
     * their bare UCDP event id, while cluster badges return `null` so Context's
     * generic click bridge yields to our cluster-list workflow.
     */
    recordIdForPick(pickId) {
      if (typeof pickId !== 'string') return null;
      if (pickId.startsWith(UCDP_EVENT_PICK_PREFIX)) {
        return pickId.slice(UCDP_EVENT_PICK_PREFIX.length) || null;
      }
      return null;
    },

    /** Lookup helper used by `resolvePickedContext` for entity descriptors. */
    findByQuery(id) {
      const event = resolveEvent(id);
      if (!event) return null;
      return {
        id: event.id,
        name: eventHeadline(event),
        latitude: event.lat,
        longitude: event.lon,
      };
    },

    getParams() {
      return {
        ..._params,
        sources: [..._params.sources],
        violenceTypes: [..._params.violenceTypes],
      };
    },

    refreshSource: refreshOneSource,

    setParams(next = {}) {
      if (!next || typeof next !== 'object') return false;
      if (next.clear === true) {
        clearHover({ repaint: false });
        clearSelection();
        return true;
      }
      if (typeof next.refreshSourceId === 'string') {
        void refreshOneSource(next.refreshSourceId);
        return true;
      }
      if (typeof next.selectEventId === 'string') {
        return selectEvent(next.selectEventId, {
          center: next.focus !== false,
          reveal: next.reveal === true,
        });
      }
      if (Array.isArray(next.selectClusterIds)) {
        _selectedClusterIds = sortClusterIds(next.selectClusterIds);
        _selectedClusterId =
          typeof next.clusterId === 'string' ? next.clusterId : null;
        if (_enabled) {
          renderMarkers();
          notifyPanel();
        }
        return true;
      }

      let patch = next;
      if (typeof next.toggleSourceId === 'string') {
        const sid = next.toggleSourceId;
        if (Object.hasOwn(CONFLICT_SOURCES, sid)) {
          const exists = _params.sources.includes(sid);
          const nextSources = exists
            ? _params.sources.filter((id) => id !== sid)
            : [..._params.sources, sid];
          patch = { ...next, sources: nextSources };
        }
      }

      _hasUserParams = true;
      let updated = normalizeUcdpParams(patch, _index, _params);

      // If the user changed active sources and the current period has zero
      // events for the remaining sources, jump to their most recent period.
      const sourcesChanged =
        JSON.stringify(updated.sources) !== JSON.stringify(_params.sources);
      if (
        sourcesChanged &&
        updated.sources.length > 0 &&
        patch.year === undefined &&
        patch.month === undefined &&
        filterEventsForPeriod(_index, updated).length === 0
      ) {
        const latest = latestPeriodForSources(_index, updated.sources);
        if (latest) {
          updated = normalizeUcdpParams(
            { year: latest.year, month: latest.month },
            _index,
            updated,
          );
        }
      }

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
      syncHeatVisibility();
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
        panel: 'ucdp-sources-panel',
        ucdp: {
          params: layer.getParams(),
          periodLabel: periodLabel(),
          years: _index.years,
          departments: _index.departments,
          sources: buildSourcesView(),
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
