import { shallowRef, watch } from 'vue';

export const LAYER_PANEL_PREFS_STORAGE_KEY = 'horus.layerPanelPrefs.v1';

const prefsByContainer = new WeakMap();

/** Pair the Data Layers row container with its view's preferences controller. */
export function bindLayerPrefs(container, controller) {
  if (!container || !controller) return () => {};
  const binding = { controller };
  prefsByContainer.set(container, binding);
  return () => {
    if (prefsByContainer.get(container) === binding)
      prefsByContainer.delete(container);
  };
}

/** Look up the preferences controller bound to a mounted Data Layers list. */
export function layerPrefsFor(container) {
  return prefsByContainer.get(container)?.controller ?? null;
}

/** Return an empty default preferences object. */
export function emptyLayerPanelPrefs() {
  return { hidden: [], groupOrder: [], orderByGroup: {} };
}

function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function sanitizeIdList(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Normalize raw persisted data into a valid preferences structure. */
export function normalizeLayerPanelPrefs(raw) {
  if (!raw || typeof raw !== 'object') return emptyLayerPanelPrefs();
  const hidden = sanitizeIdList(raw.hidden);
  const groupOrder = sanitizeIdList(raw.groupOrder);
  const orderByGroup = {};
  if (raw.orderByGroup && typeof raw.orderByGroup === 'object') {
    for (const [groupKey, ids] of Object.entries(raw.orderByGroup)) {
      if (typeof groupKey !== 'string' || !groupKey.trim()) continue;
      const clean = sanitizeIdList(ids);
      if (clean.length > 0) orderByGroup[groupKey] = clean;
    }
  }
  return { hidden, groupOrder, orderByGroup };
}

/** Load persisted layer panel preferences safely. */
export function loadLayerPanelPrefs(storage = defaultStorage()) {
  if (!storage || typeof storage.getItem !== 'function')
    return emptyLayerPanelPrefs();
  try {
    const raw = storage.getItem(LAYER_PANEL_PREFS_STORAGE_KEY);
    if (!raw) return emptyLayerPanelPrefs();
    return normalizeLayerPanelPrefs(JSON.parse(raw));
  } catch {
    return emptyLayerPanelPrefs();
  }
}

/** Persist layer panel preferences safely (ignoring storage quota errors). */
export function saveLayerPanelPrefs(prefs, storage = defaultStorage()) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    const normalized = normalizeLayerPanelPrefs(prefs);
    if (isDefaultLayerPanelPrefs(normalized)) {
      storage.removeItem?.(LAYER_PANEL_PREFS_STORAGE_KEY);
      return;
    }
    storage.setItem(LAYER_PANEL_PREFS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Private browsing or full quota: keep working in-memory without failing.
  }
}

/** Whether no layers are hidden and neither groups nor layers have custom order. */
export function isDefaultLayerPanelPrefs(prefs) {
  if (!prefs) return true;
  return (
    (!Array.isArray(prefs.hidden) || prefs.hidden.length === 0) &&
    (!Array.isArray(prefs.groupOrder) || prefs.groupOrder.length === 0) &&
    (!prefs.orderByGroup || Object.keys(prefs.orderByGroup).length === 0)
  );
}

/**
 * Reconcile a group's default layer IDs with a saved custom order.
 * Preserves saved order for existing layers and appends newly added layers
 * at the end in their default order.
 */
export function resolveGroupOrder(defaultIds, savedIds) {
  const defaults = sanitizeIdList(defaultIds);
  if (!Array.isArray(savedIds) || savedIds.length === 0) return defaults;
  const present = new Set(defaults);
  const ordered = [];
  const placed = new Set();
  for (const id of savedIds) {
    if (present.has(id) && !placed.has(id)) {
      ordered.push(id);
      placed.add(id);
    }
  }
  for (const id of defaults) {
    if (!placed.has(id)) {
      ordered.push(id);
      placed.add(id);
    }
  }
  return ordered;
}

function arraysEqual(a, b) {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function withGroupOrder(prefs, groupKey, defaultIds, nextOrder) {
  const orderByGroup = { ...(prefs?.orderByGroup || {}) };
  if (arraysEqual(nextOrder, defaultIds)) delete orderByGroup[groupKey];
  else orderByGroup[groupKey] = nextOrder;
  return {
    hidden: [...(prefs?.hidden || [])],
    groupOrder: [...(prefs?.groupOrder || [])],
    orderByGroup,
  };
}

function withGroupsOrder(prefs, defaultGroupKeys, nextGroupOrder) {
  return {
    hidden: [...(prefs?.hidden || [])],
    groupOrder: arraysEqual(nextGroupOrder, defaultGroupKeys)
      ? []
      : nextGroupOrder,
    orderByGroup: { ...(prefs?.orderByGroup || {}) },
  };
}

/** Move a group up (-1) or down (+1) in the Data Layers list. */
export function moveGroupInPanel(prefs, defaultGroupKeys, groupKey, delta) {
  const step = delta < 0 ? -1 : delta > 0 ? 1 : 0;
  if (!step) return prefs;
  const defaults = sanitizeIdList(defaultGroupKeys);
  const current = resolveGroupOrder(defaults, prefs?.groupOrder);
  const index = current.indexOf(groupKey);
  if (index === -1) return prefs;
  const target = index + step;
  if (target < 0 || target >= current.length) return prefs;
  const next = current.slice();
  [next[index], next[target]] = [next[target], next[index]];
  return withGroupsOrder(prefs, defaults, next);
}

/** Move `fromKey` to the position of `toKey` among Data Layers groups. */
export function reorderGroupInPanel(prefs, defaultGroupKeys, fromKey, toKey) {
  if (!fromKey || !toKey || fromKey === toKey) return prefs;
  const defaults = sanitizeIdList(defaultGroupKeys);
  const current = resolveGroupOrder(defaults, prefs?.groupOrder);
  const fromIndex = current.indexOf(fromKey);
  const toIndex = current.indexOf(toKey);
  if (fromIndex === -1 || toIndex === -1) return prefs;
  const next = current.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return withGroupsOrder(prefs, defaults, next);
}

/** Move a layer up (-1) or down (+1) within its group. */
export function moveLayerInGroup(prefs, groupKey, defaultIds, layerId, delta) {
  const step = delta < 0 ? -1 : delta > 0 ? 1 : 0;
  if (!step) return prefs;
  const current = resolveGroupOrder(
    defaultIds,
    prefs?.orderByGroup?.[groupKey],
  );
  const index = current.indexOf(layerId);
  if (index === -1) return prefs;
  const target = index + step;
  if (target < 0 || target >= current.length) return prefs;
  const next = current.slice();
  [next[index], next[target]] = [next[target], next[index]];
  return withGroupOrder(prefs, groupKey, sanitizeIdList(defaultIds), next);
}

/** Move `fromId` to the position of `toId` within the same group. */
export function reorderLayerInGroup(prefs, groupKey, defaultIds, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return prefs;
  const current = resolveGroupOrder(
    defaultIds,
    prefs?.orderByGroup?.[groupKey],
  );
  const fromIndex = current.indexOf(fromId);
  const toIndex = current.indexOf(toId);
  if (fromIndex === -1 || toIndex === -1) return prefs;
  const next = current.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return withGroupOrder(prefs, groupKey, sanitizeIdList(defaultIds), next);
}

/** Toggle whether `layerId` is hidden in Data Layers. */
export function toggleLayerHidden(prefs, layerId) {
  if (typeof layerId !== 'string' || !layerId.trim()) return prefs;
  const hidden = new Set(prefs?.hidden || []);
  if (hidden.has(layerId)) hidden.delete(layerId);
  else hidden.add(layerId);
  return {
    hidden: [...hidden],
    groupOrder: [...(prefs?.groupOrder || [])],
    orderByGroup: { ...(prefs?.orderByGroup || {}) },
  };
}

/**
 * Create a standalone reactive preferences controller (shared by the Pinia
 * store and unit tests).
 */
export function createLayerPrefsController({
  storage = defaultStorage(),
} = {}) {
  const prefs = shallowRef(loadLayerPanelPrefs(storage));
  const catalogGroups = shallowRef([]);
  let disableLayerHandler = null;

  function commit(next) {
    prefs.value = normalizeLayerPanelPrefs(next);
    saveLayerPanelPrefs(prefs.value, storage);
  }

  function defaultIdsFor(groupKey) {
    const group = catalogGroups.value.find((item) => item.key === groupKey);
    return group ? group.items.map((item) => item.id) : [];
  }

  function setLayerHidden(layerId, shouldHide) {
    const hidden = new Set(prefs.value.hidden);
    const currentlyHidden = hidden.has(layerId);
    if (currentlyHidden === Boolean(shouldHide)) return;
    if (shouldHide) hidden.add(layerId);
    else hidden.delete(layerId);
    commit({
      hidden: [...hidden],
      groupOrder: prefs.value.groupOrder,
      orderByGroup: prefs.value.orderByGroup,
    });
    if (shouldHide) disableLayerHandler?.(layerId);
  }

  function toggleHidden(layerId) {
    setLayerHidden(layerId, !prefs.value.hidden.includes(layerId));
  }

  function moveLayer(groupKey, layerId, delta) {
    const defaultIds = defaultIdsFor(groupKey);
    if (defaultIds.length < 2) return;
    commit(moveLayerInGroup(prefs.value, groupKey, defaultIds, layerId, delta));
  }

  function reorderLayer(groupKey, fromId, toId) {
    const defaultIds = defaultIdsFor(groupKey);
    if (defaultIds.length < 2) return;
    commit(
      reorderLayerInGroup(prefs.value, groupKey, defaultIds, fromId, toId),
    );
  }

  function defaultGroupKeys() {
    return catalogGroups.value.map((item) => item.key);
  }

  function moveGroup(groupKey, delta) {
    const keys = defaultGroupKeys();
    if (keys.length < 2) return;
    commit(moveGroupInPanel(prefs.value, keys, groupKey, delta));
  }

  function reorderGroup(fromKey, toKey) {
    const keys = defaultGroupKeys();
    if (keys.length < 2) return;
    commit(reorderGroupInPanel(prefs.value, keys, fromKey, toKey));
  }

  function resetAll() {
    commit(emptyLayerPanelPrefs());
  }

  function publishCatalog(groups, { disableLayer = null } = {}) {
    catalogGroups.value = Array.isArray(groups) ? groups : [];
    if (typeof disableLayer === 'function') disableLayerHandler = disableLayer;
  }

  return {
    prefs,
    catalogGroups,
    snapshot: () => prefs.value,
    isHidden: (layerId) => prefs.value.hidden.includes(layerId),
    orderForGroups: (keys) => resolveGroupOrder(keys, prefs.value.groupOrder),
    orderForGroup: (groupKey, defaultIds) =>
      resolveGroupOrder(defaultIds, prefs.value.orderByGroup[groupKey]),
    toggleHidden,
    setLayerHidden,
    moveLayer,
    reorderLayer,
    moveGroup,
    reorderGroup,
    resetAll,
    publishCatalog,
    onChange: (listener) => watch(prefs, listener, { flush: 'sync' }),
  };
}
