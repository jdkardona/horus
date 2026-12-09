<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { formatNumber, getLocale, t, tn } from '../../../i18n/index.js';
import { inViewTest, recordMatches } from '../../../data/entityContext.js';
import {
  cameraMediaBadge,
  cameraPackId,
  isDefaultCameraFilters,
  matchesCameraFilter,
} from '../../../sources/cctvFilters.js';
import {
  loadCustomCameras,
  loadDisabledCameraPacks,
  saveCustomCameras,
  saveDisabledCameraPacks,
} from '../../cctvCustomPrefs.js';
import { greatCircleKm } from '../../../geoDistance.js';
import { distanceText } from '../../distanceText.js';
import { inspectorGroundDistance, inspectorScopeLabel } from '../../inspectorSpatialIndex.js';
import { inspectorScope, useEntityCardStore } from '../../stores/entityCard.js';
import { usePanelChromeStore } from '../../stores/panelChrome.js';
import { useCctvStore } from '../../stores/cctv.js';
import { useProviderSettingsStore } from '../../stores/providerSettings.js';
import { inspectorFeedLabel } from '../../layerRowState.js';
import { contextRadiusKm, setContextRadiusKm } from '../../contextRadius.js';
import { contextNeedle, contextSearchText } from '../../contextSearch.js';
import EntityCard from './EntityCard.vue';
import ContextListCard from '../../kit/ContextListCard.vue';
import CityFilterChips from './CityFilterChips.vue';
import CustomCamerasManager from './CustomCamerasManager.vue';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSelect from '../../kit/UiSelect.js';

const props = defineProps({
  shown: { type: Boolean, default: false },
  selected: { type: String, default: null },
  held: { type: String, default: null },
});

const emit = defineEmits(['has-matches']);
const store = useEntityCardStore();
const chrome = usePanelChromeStore();
const cctvView = useCctvStore();
const providerSettings = useProviderSettingsStore();
const layer = computed(() => {
  void store.layerRevision;
  return store.liveLayers().find((row) => row.id === 'cctv');
});
const layerName = computed(() => layer.value?.name ?? '');
const catalogLoading = computed(() => {
  void store.layerRevision;
  return Boolean(layer.value?.stats?.loading);
});
const catalogKey = computed(() => {
  void store.layerRevision;
  if (!layer.value) return null;
  const stats = layer.value.stats;
  return `${store.managerVersion}:${stats?.count ?? ''}:${stats?.lastUpdate ?? ''}:${stats?.recordsRevision ?? ''}:${catalogLoading.value}`;
});
const cctv = () => store.layerModule('cctv');
const center = computed(() => {
  const at = store.view?.center;
  return Number.isFinite(at?.lat) && Number.isFinite(at?.lon) ? { lat: at.lat, lon: at.lon } : null;
});
const contextOpen = computed(() => chrome.panels['global-context-panel']?.collapsed === false);
// The visible catalog's walk uses its IDs. Only a hidden walk needs a
// moving center for the geographic fallback.
const shownCenter = computed((previous) =>
  props.shown && contextOpen.value ? previous ?? center.value : null,
);
const walkCenter = computed(() => (props.shown ? shownCenter.value : center.value));

// Read the catalog in source order once per camera update. ContextListCard
// renders just the current page, and the globe pose never invalidates it.
const catalog = computed((previous) => {
  if (catalogKey.value === null) return { items: [], failed: false };
  const module = cctv();
  if (!props.shown)
    return previous?.module === module ? previous : { module, items: [], failed: false };
  if (catalogLoading.value && previous?.module === module && previous?.items.length)
    return previous;
  try {
    const source = module?.getInspectorContextPoints?.();
    const items = source ? [...source.points] : module?.getAnalystRecords?.() ?? [];
    return { module, items, failed: false };
  } catch {
    return { module, items: [], failed: true };
  }
});
const catalogState = computed(() => {
  void store.layerRevision;
  if (catalog.value.items.length) return 'ready';
  const stats = layer.value?.stats;
  if (
    catalog.value.failed || stats?.sourceUnavailable || stats?.status === 'unavailable' ||
    stats?.error || stats?.managerRefreshError
  ) return 'failed';
  return stats?.loading ? 'loading' : 'ready';
});
const catalogTone = computed(() => ({ ready: 'nominal', failed: 'unavailable', loading: 'loading' })[catalogState.value]);
// In-view cameras lead the list, nearest the centre first. The rest of the
// catalog follows, ranked from the view edge. Globe keeps the source order.
const CLOSEST_CITY_SAMPLE = 3;
const localView = computed(() => {
  const where = store.settledView;
  return where?.center && store.scopeTier && !store.scopeTier.globe ? where : null;
});
const ranked = (cameras, distanceKm) =>
  cameras
    .map((camera) => ({ ...camera, distanceKm: distanceKm(camera) }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
const fromCentre = (where) => {
  const from = inspectorScope(where).noGround ? (where.eye ?? where.center) : where.center;
  return (camera) => greatCircleKm(from, camera);
};
// The search ranks the catalog once per view, not once per keystroke.
const rankedCatalog = computed(() => {
  const where = localView.value;
  return where ? ranked(catalog.value.items, fromCentre(where)) : [];
});
const selectedCity = ref('');
const selectedMedia = ref('all'); // 'all' | 'video' | 'image'
const selectedProvider = ref('all');
const selectedCategory = ref('all');
const disabledPacks = ref(loadDisabledCameraPacks());
const managingCustom = ref(false);
const customCameras = ref(loadCustomCameras());
const nearbySearching = ref(false);
const nearbyStatus = ref('');
const nearbyNeedsKeys = ref(false);
const nearbyAreaFilter = ref(null); // { lat, lon, radiusKm, ids: Set<string>, mode: 'found' | 'radius' }

const NEARBY_RADIUS_OPTIONS = Object.freeze([25, 50, 100, 250]);

const nearbyRadiusKm = computed({
  get() {
    const raw = Number(contextRadiusKm.value) || 100;
    return NEARBY_RADIUS_OPTIONS.reduce((best, step) =>
      Math.abs(step - raw) < Math.abs(best - raw) ? step : best,
    );
  },
  set(next) {
    const value = Number(next);
    if (!Number.isFinite(value)) return;
    setContextRadiusKm(value);
    if (nearbyAreaFilter.value) {
      nearbyAreaFilter.value = {
        ...nearbyAreaFilter.value,
        radiusKm: value,
      };
    }
  },
});

function clearNearbyFilter() {
  nearbyAreaFilter.value = null;
  nearbyStatus.value = '';
  nearbyNeedsKeys.value = false;
}

function toggleNearbyScopeMode() {
  const active = nearbyAreaFilter.value;
  if (!active || !active.ids.size) return;
  nearbyAreaFilter.value = {
    ...active,
    mode: active.mode === 'found' ? 'radius' : 'found',
  };
}

const PACK_LABELS = Object.freeze({
  colombia: 'Colombia (SGC & SIATA)',
  custom: 'Mis Cámaras',
  windy: 'Windy Webcams',
  'youtube-live': 'YouTube Live',
  'custom-catalog': 'Catálogo externo',
  austin: 'Austin (EE.UU.)',
  caltrans: 'California (Caltrans)',
  tfl: 'Londres (TfL)',
  ontario: 'Ontario 511',
  fintraffic: 'Finlandia',
  drivebc: 'British Columbia',
  ottawa: 'Ottawa',
  txdot: 'Texas (TxDOT)',
  tallinn: 'Tallinn',
  tarktee: 'Estonia (TarkTee)',
  warendorf: 'Warendorf',
  nsw: 'Australia (NSW)',
  calgary: 'Calgary',
  catalonia: 'Cataluña',
  iceland: 'Islandia',
  hk: 'Hong Kong',
  deldot: 'Delaware (DelDOT)',
  kingcounty: 'King County',
  wsdot: 'Washington (WSDOT)',
  vegvesen: 'Noruega',
  nyc: 'New York City',
  toronto: 'Toronto',
  lithuania: 'Lituania',
  florida: 'Florida',
  taiwan: 'Taiwán',
  houston: 'Houston',
  quebec: 'Québec 511',
  'world-cameras': 'World (Oregon / Japón)',
  a22: 'Italia (A22)',
});

const loadedPacks = computed(() => {
  const counts = new Map();
  for (const camera of catalog.value.items) {
    const id = cameraPackId(camera);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  const priority = (id) =>
    id === 'colombia' ? 0 : id === 'custom' ? 1 : id === 'windy' ? 2 : 3;
  return [...counts.entries()]
    .map(([id, count]) => ({
      id,
      label: PACK_LABELS[id] || id,
      count,
      enabled: !disabledPacks.value.includes(id),
    }))
    .sort(
      (a, b) =>
        priority(a.id) - priority(b.id) || a.label.localeCompare(b.label),
    );
});

const activePackCount = computed(
  () => loadedPacks.value.filter((p) => p.enabled).length,
);

function togglePack(packId) {
  const current = disabledPacks.value;
  const next = current.includes(packId)
    ? current.filter((id) => id !== packId)
    : [...current, packId];
  disabledPacks.value = next;
  saveDisabledCameraPacks(next);
}

function enableAllPacks() {
  disabledPacks.value = [];
  saveDisabledCameraPacks([]);
}

function soloColombiaPacks() {
  const keep = new Set(['colombia', 'custom', 'windy', 'youtube-live', 'custom-catalog']);
  const next = loadedPacks.value
    .map((p) => p.id)
    .filter((id) => !keep.has(id));
  disabledPacks.value = next;
  saveDisabledCameraPacks(next);
}

async function searchNearbyHere() {
  const at = center.value;
  if (!at || nearbySearching.value) return;
  nearbySearching.value = true;
  nearbyStatus.value = '';
  nearbyNeedsKeys.value = false;
  try {
    const radiusKm = nearbyRadiusKm.value;
    const resp = await fetch(
      `/api/cctv/nearby?lat=${encodeURIComponent(at.lat.toFixed(5))}&lon=${encodeURIComponent(at.lon.toFixed(5))}&radiusKm=${radiusKm}`,
      { cache: 'no-store' },
    );
    const payload = await resp.json().catch(() => null);
    if (!resp.ok || !payload?.ok) {
      throw new Error(payload?.error || `HTTP ${resp.status}`);
    }
    if (!payload.configured?.windy && !payload.configured?.youtube) {
      nearbyNeedsKeys.value = true;
      nearbyStatus.value = t(
        'Add a free Windy Webcams or YouTube Data key in Provider Settings to search cameras anywhere.',
      );
      return;
    }
    const found = Array.isArray(payload.cameras) ? payload.cameras : [];
    const providerErrors = Object.values(payload.errors || {}).filter(Boolean);
    const windyCount = Number(payload.counts?.windy) || 0;
    const ytCount = Number(payload.counts?.youtube) || 0;
    const breakdownParts = [];
    if (windyCount > 0) {
      breakdownParts.push(`${formatNumber(windyCount)} Windy`);
    }
    if (ytCount > 0) {
      breakdownParts.push(`${formatNumber(ytCount)} YouTube`);
    }
    const breakdown = breakdownParts.length
      ? ` (${breakdownParts.join(' · ')})`
      : '';

    if (found.length) {
      cctv()?.mergeDiscoveredCameras?.(found);
      selectedCity.value = '';
      nearbyAreaFilter.value = {
        lat: at.lat,
        lon: at.lon,
        radiusKm,
        ids: new Set(found.map((cam) => String(cam.id))),
        mode: 'found',
      };
      const summary =
        t('{count} cameras found within {km} km', {
          count: formatNumber(found.length),
          km: formatNumber(radiusKm),
        }) + breakdown;
      nearbyStatus.value = providerErrors.length
        ? `${summary} · ${providerErrors.join(' · ')}`
        : summary;
    } else if (providerErrors.length) {
      nearbyStatus.value = providerErrors.join(' · ');
    } else {
      selectedCity.value = '';
      nearbyAreaFilter.value = {
        lat: at.lat,
        lon: at.lon,
        radiusKm,
        ids: new Set(),
        mode: 'radius',
      };
      nearbyStatus.value = t('No public cameras found within {km} km', {
        km: formatNumber(radiusKm),
      });
    }
  } catch (cause) {
    nearbyStatus.value =
      cause?.message || t('Could not search cameras in this area');
  } finally {
    nearbySearching.value = false;
  }
}

function openKeySetup() {
  providerSettings.controls?.open?.();
}

const activeCameraFilters = computed(() => ({
  media: selectedMedia.value,
  provider: selectedProvider.value,
  category: selectedCategory.value,
  disabledPacks: disabledPacks.value,
}));

const MEDIA_FILTER_OPTIONS = computed(() => [
  { id: 'all', label: t('All', { context: 'cameras' }) },
  { id: 'video', label: t('Video') },
  { id: 'image', label: t('Image') },
]);

const CATEGORY_FILTER_OPTIONS = computed(() => [
  { value: 'all', label: t('All categories') },
  { value: 'traffic', label: t('Traffic & Roads') },
  { value: 'scenic', label: t('City & Scenic') },
  { value: 'hazard', label: t('Volcanoes & Weather') },
  { value: 'custom', label: t('My Cameras') },
]);

const providerOptions = computed(() => {
  const collator = new Intl.Collator(getLocale());
  const names = new Set();
  for (const camera of catalog.value.items) {
    const provider = String(camera.provider || '').trim();
    if (provider) names.add(provider);
  }
  if (selectedProvider.value !== 'all') names.add(selectedProvider.value);
  return [
    { value: 'all', label: t('All sources') },
    ...[...names]
      .sort(collator.compare)
      .map((name) => ({ value: name, label: name })),
  ];
});

const cameraFilterSummary = computed(() => {
  const prov =
    providerOptions.value.find((o) => o.value === selectedProvider.value)
      ?.label ?? t('All sources');
  const cat =
    CATEGORY_FILTER_OPTIONS.value.find(
      (o) => o.value === selectedCategory.value,
    )?.label ?? t('All categories');
  return `${prov} · ${cat}`;
});

const enabledCustomCount = computed(
  () => customCameras.value.filter((cam) => cam.enabled !== false).length,
);

function syncCustomCamerasToLayer(list) {
  try {
    cctv()?.setCustomCameras?.(list);
  } catch {
    // Ignore if layer module doesn't support custom cameras (tests).
  }
}

function onCustomCamerasUpdate(nextList) {
  customCameras.value = nextList;
  saveCustomCameras(nextList);
  syncCustomCamerasToLayer(nextList);
}

onMounted(() => {
  if (customCameras.value.length) {
    syncCustomCamerasToLayer(customCameras.value);
  }
  if (!isDefaultCameraFilters(activeCameraFilters.value)) {
    filtersSynced = true;
    try {
      cctv()?.setCameraFilters?.(activeCameraFilters.value);
    } catch {
      // Ignore in test stubs without setCameraFilters.
    }
  }
});

let filtersSynced = false;
watch(
  activeCameraFilters,
  (next) => {
    if (!filtersSynced && isDefaultCameraFilters(next)) return;
    filtersSynced = true;
    try {
      cctv()?.setCameraFilters?.(next);
    } catch {
      // Ignore in test stubs without setCameraFilters.
    }
  },
  { deep: true },
);

const cameraCity = (camera) => camera.city?.trim() ?? '';
const cityChoices = (cameras) => new Set(
  cameras.map(cameraCity).filter((city) => city && city.toLowerCase() !== 'global'),
);
const matchesFilters = computed(() => {
  const city = selectedCity.value;
  const filters = activeCameraFilters.value;
  const hasCameraFilter = !isDefaultCameraFilters(filters);
  const area = nearbyAreaFilter.value;
  if (!city && !hasCameraFilter && !area) return null;
  return (camera) => {
    if (area) {
      if (area.mode === 'found') {
        if (!area.ids.has(String(camera.id))) return false;
      } else {
        const dist = greatCircleKm(area, camera);
        if (!Number.isFinite(dist) || dist > area.radiusKm) return false;
      }
    }
    if (city && cameraCity(camera) !== city) return false;
    if (hasCameraFilter && !matchesCameraFilter(camera, filters)) return false;
    return true;
  };
});
const searching = computed(() => Boolean(contextNeedle.value));
const scoped = computed(() => {
  const items = catalog.value.items;
  const where = localView.value;
  if (!where) return { scope: 'loaded', items };
  if (searching.value) return { scope: 'search', items: rankedCatalog.value };
  const scope = inspectorScope(where);
  const member = scope.noGround
    ? () => false
    : inViewTest(where.rect, where.center, {
        hemisphere: scope.hemisphere,
        clipViewport: true,
        heightM: where.heightM,
        eye: where.eye,
        corners: where.corners,
      });
  const centreDistance = fromCentre(where);
  const outsideDistance = scope.noGround || !where.rect
    ? centreDistance
    : inspectorGroundDistance(where, where.rect, scope.hemisphere);
  const inView = [];
  const outside = [];
  for (const camera of items) (member(camera) ? inView : outside).push(camera);
  const first = ranked(inView, centreDistance);
  const rest = ranked(outside, outsideDistance);
  return {
    scope: 'view',
    items: [...first, ...rest],
    cityItems: first.length ? first : rest.slice(0, CLOSEST_CITY_SAMPLE),
    inViewIds: new Set(first.map((camera) => String(camera.id))),
  };
});
const summaryFilter = computed(() => {
  if (nearbyAreaFilter.value) return null;
  const inView = scoped.value.inViewIds;
  return inView ? (camera) => inView.has(String(camera.id)) : null;
});
// The local count and its breakdown describe the in-view cameras. The
// pager includes the rest of the loaded catalog.
const scopeText = computed(() => {
  const { scope } = scoped.value;
  if (scope === 'loaded' || catalogState.value !== 'ready') return '';
  const loaded = t('{n} loaded', {
    context: 'Cameras list',
    n: formatNumber(catalog.value.items.length),
  });
  return scope === 'search' ? loaded : [inspectorScopeLabel(scope), loaded].join(' · ');
});
const catalogCities = computed(() => cityChoices(catalog.value.items));
watch(catalogCities, (choices) => {
  if (selectedCity.value && catalogState.value === 'ready' && !choices.has(selectedCity.value))
    selectedCity.value = '';
});
const searchedCameras = computed(() => {
  const needle = contextNeedle.value;
  const items = scoped.value.items;
  if (!needle) return items;
  const title = t('Cameras');
  const name = layerName.value.toLowerCase();
  return name.includes(needle) ? items : items.filter((camera) => recordMatches(camera, needle, title, 'cctv'));
});
const cities = computed(() => {
  const choices = cityChoices(scoped.value.cityItems ?? searchedCameras.value);
  if (selectedCity.value) choices.add(selectedCity.value);
  return [...choices].sort(new Intl.Collator(getLocale()).compare);
});
const listQuery = computed(() =>
  JSON.stringify([
    contextNeedle.value,
    selectedCity.value,
    selectedMedia.value,
    selectedProvider.value,
    selectedCategory.value,
    disabledPacks.value,
    nearbyAreaFilter.value
      ? [
          nearbyAreaFilter.value.mode,
          nearbyAreaFilter.value.lat.toFixed(3),
          nearbyAreaFilter.value.lon.toFixed(3),
          nearbyAreaFilter.value.radiusKm,
          nearbyAreaFilter.value.ids.size,
        ]
      : null,
    Boolean(localView.value),
  ]),
);
const noMatches = () => t('Nothing matches “{text}”.', { text: contextSearchText.value.trim() });
const providerOf = (camera) => camera.provider || t('Other');
const order = shallowRef([]);
const list = shallowRef(null);
watch(
  () => {
    if (!layer.value || !props.shown || props.selected !== null) return null;
    const state = catalogState.value;
    const ids = order.value;
    const inView = scoped.value.inViewIds;
    return {
      state,
      scope: scoped.value.scope,
      loadedCount: catalog.value.items.length,
      count: inView ? ids.filter((id) => inView.has(id)).length : ids.length,
      items: (list.value?.visiblePageRows ?? []).slice(0, 5).map((camera) => {
        const id = String(camera.id);
        return { id, title: camera.name, distanceKm: camera.distanceKm, inView: inView?.has(id) };
      }),
    };
  },
  (list) => store.setInspectorList('cameras', list),
  { immediate: true, flush: 'sync' },
);
onBeforeUnmount(() => store.setInspectorList('cameras', null));
// Expanding the paged catalog does not widen the layer's camera walk.
const walkOrder = computed(() => {
  const ids = order.value;
  const inView = scoped.value.inViewIds;
  if (!inView) return ids;
  return inView.size ? ids.filter((id) => inView.has(id)) : ids.slice(0, CLOSEST_CITY_SAMPLE);
});
watch(
  () => Boolean(layer.value && props.shown && contextNeedle.value && order.value.length),
  (matches) => emit('has-matches', matches),
  { immediate: true },
);

// The layer walks the local scope while Context is open; with Context closed its
// centre is not kept up to date, so they walk the cameras nearest the view.
// The list's own order counts only while it shows. A new search, the list
// showing or hiding, Context opening or closing, or a manual camera move
// starts a new walk; a fly-to does not.
const HIDDEN = Symbol('hidden list');
let walkedFor;
let walkedInput;
watch(
  [
    catalogKey,
    walkCenter,
    contextRadiusKm,
    contextOpen,
    walkOrder,
    () => props.shown,
    listQuery,
    () => store.view?.manualInputCount ?? 0,
  ],
  ([key, at, radiusKm, open, ids, shown, query, input]) => {
    const listed = key !== null && open && at;
    const listedFor = listed ? (shown ? query : HIDDEN) : null;
    const restart = walkedFor !== undefined && (listedFor !== walkedFor || input !== walkedInput);
    walkedFor = listedFor;
    walkedInput = input;
    try {
      cctv()?.setNearbyArea?.(listed ? { ...at, radiusKm, order: shown ? ids : null, restart } : restart ? { restart } : null);
    } catch {
      // The walk then goes by the view.
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => {
  try {
    cctv()?.setNearbyArea?.(walkedFor != null ? { restart: true } : null);
  } catch {
    // Nothing to let go of.
  }
});

const detail = (camera) => [camera.city, camera.provider].filter(Boolean).join(' · ');
// The open camera's dot: live while its video plays, else paused.
const openId = computed(() => cctvView.view?.activeCameraId ?? null);
const playing = computed(() => cctvView.liveState === 'playing');
const liveText = computed(() => (playing.value ? t('Live') : t('Paused')));

function openCamera(camera) {
  // Another camera picked while one's card is open steps on from that card.
  store.open({ layerId: 'cctv', id: String(camera.id), label: camera.name, lat: camera.lat, lon: camera.lon }, { fromCard: props.selected !== null });
}
</script>

<template>
  <ContextListCard
    v-if="layer"
    ref="list"
    id="cctv"
    :class="{ 'camera-list--detail': selected !== null }"
    detail-close
    collapsible
    :force-open="searching"
    allow-unlisted
    :selected="selected"
    :held-key="held"
    @back="store.clear({ dismiss: true })"
    :title="t('Cameras')"
    icon="videocam"
    :items="searchedCameras"
    :item-key="(camera) => String(camera.id)"
    :query="listQuery"
    :page-size="5"
    :filter="matchesFilters"
    :group-by="providerOf"
    :summary-filter="summaryFilter"
    :return-revision="store.view?.manualInputCount ?? 0"
    :scope-text="scopeText"
    :state="catalogState"
    :tone="catalogTone"
    :tone-text="catalogTone === 'nominal' ? '' : inspectorFeedLabel(catalogTone)"
    @order="order = $event"
    @select="openCamera"
  >
    <template #filter>
      <div class="camera-filters">
        <div class="camera-filters__bar">
          <div
            class="camera-filters__media"
            role="radiogroup"
            :aria-label="t('Stream type')"
          >
            <button
              v-for="opt in MEDIA_FILTER_OPTIONS"
              :key="opt.id"
              type="button"
              role="radio"
              class="camera-filters__chip"
              :class="{ 'is-active': selectedMedia === opt.id }"
              :aria-checked="String(selectedMedia === opt.id)"
              @click="selectedMedia = opt.id"
            >
              {{ opt.label }}
            </button>
          </div>
          <div class="camera-filters__actions">
            <select
              v-if="center"
              v-model.number="nearbyRadiusKm"
              class="camera-filters__radius"
              :aria-label="t('Search radius')"
              :title="t('Search radius')"
            >
              <option
                v-for="km in NEARBY_RADIUS_OPTIONS"
                :key="km"
                :value="km"
              >
                {{ t('{n} km', { n: formatNumber(km) }) }}
              </option>
            </select>
            <UiButton
              v-if="center"
              variant="action"
              size="compact"
              class="camera-filters__manage-btn"
              :disabled="nearbySearching"
              :title="t('Search Windy & YouTube Live cameras near map center')"
              @click="searchNearbyHere"
            >
              <UiIcon name="my_location" :size="null" />
              {{ nearbySearching ? t('Searching…') : t('Search here') }}
            </UiButton>
            <UiButton
              variant="action"
              size="compact"
              class="camera-filters__manage-btn"
              :class="{ active: managingCustom }"
              :aria-expanded="String(managingCustom)"
              :title="t('Manage my public cameras')"
              @click="managingCustom = !managingCustom"
            >
              <UiIcon name="tune" :size="null" />
              {{
                enabledCustomCount
                  ? t('My Cameras ({count})', { count: enabledCustomCount })
                  : t('My Cameras')
              }}
            </UiButton>
          </div>
        </div>
        <div v-if="nearbyStatus" class="camera-filters__notice" role="status">
          <span class="camera-filters__notice-text">{{ nearbyStatus }}</span>
          <div class="camera-filters__notice-actions">
            <UiButton
              v-if="nearbyAreaFilter && nearbyAreaFilter.ids.size"
              variant="action"
              size="compact"
              class="camera-filters__key-btn"
              @click="toggleNearbyScopeMode"
            >
              {{
                nearbyAreaFilter.mode === 'found'
                  ? t('All in {km} km', {
                      km: formatNumber(nearbyAreaFilter.radiusKm),
                    })
                  : t('Found only ({count})', {
                      count: formatNumber(nearbyAreaFilter.ids.size),
                    })
              }}
            </UiButton>
            <UiButton
              v-if="nearbyAreaFilter"
              variant="action"
              size="compact"
              class="camera-filters__key-btn"
              @click="clearNearbyFilter"
            >
              {{ t('Show all') }}
            </UiButton>
            <UiButton
              v-if="nearbyNeedsKeys && providerSettings.controls?.open"
              variant="action"
              size="compact"
              class="camera-filters__key-btn"
              @click="openKeySetup"
            >
              <UiIcon name="bolt" :size="null" />
              {{ t('Configure keys') }}
            </UiButton>
          </div>
        </div>
        <details class="camera-filters__more">
          <summary class="camera-filters__summary">
            <span class="camera-filters__label">{{ t('Filters') }}</span>
            <span class="camera-filters__chosen ui-mono" :title="cameraFilterSummary">{{
              cameraFilterSummary
            }}</span>
          </summary>
          <div class="camera-filters__fields">
            <UiSelect
              class="gev-field camera-filters__select"
              :aria-label="t('Source')"
              :model-value="selectedProvider"
              :options="providerOptions"
              @update:model-value="selectedProvider = $event"
            />
            <UiSelect
              class="gev-field camera-filters__select"
              :aria-label="t('Category')"
              :model-value="selectedCategory"
              :options="CATEGORY_FILTER_OPTIONS"
              @update:model-value="selectedCategory = $event"
            />
            <div v-if="loadedPacks.length > 1" class="camera-packs">
              <div class="camera-packs__head">
                <span class="camera-packs__title">
                  {{
                    t('Camera packs ({active}/{total})', {
                      active: activePackCount,
                      total: loadedPacks.length,
                    })
                  }}
                </span>
                <div class="camera-packs__quick">
                  <UiButton
                    v-if="loadedPacks.some((p) => p.id === 'colombia')"
                    variant="action"
                    size="compact"
                    class="camera-packs__btn"
                    @click="soloColombiaPacks"
                  >
                    {{ t('Colombia only') }}
                  </UiButton>
                  <UiButton
                    v-if="disabledPacks.length"
                    variant="action"
                    size="compact"
                    class="camera-packs__btn"
                    @click="enableAllPacks"
                  >
                    {{ t('Enable all') }}
                  </UiButton>
                </div>
              </div>
              <ul class="camera-packs__list ui-scroll">
                <li
                  v-for="pack in loadedPacks"
                  :key="pack.id"
                  class="camera-packs__row"
                  :class="{ 'is-off': !pack.enabled }"
                >
                  <label class="camera-packs__toggle">
                    <input
                      type="checkbox"
                      :checked="pack.enabled"
                      @change="togglePack(pack.id)"
                    />
                    <span class="camera-packs__name">{{ pack.label }}</span>
                    <span class="camera-packs__count">{{
                      formatNumber(pack.count)
                    }}</span>
                  </label>
                </li>
              </ul>
            </div>
          </div>
        </details>
        <CustomCamerasManager
          v-if="managingCustom"
          :cameras="customCameras"
          :map-center="center"
          @update:cameras="onCustomCamerasUpdate"
          @focus="openCamera"
        />
      </div>
      <CityFilterChips v-model="selectedCity" :cities="cities" />
    </template>
    <!-- The enlarged frame lives over the map, including while another phone sheet is open. -->
    <template #detail="{ close }"><EntityCard v-if="shown || (contextOpen && cctvView.previewPopups.includes(selected ?? held))" embedded :embedded-close="close" /></template>
    <template #row="{ item: camera }">
      <i v-if="String(camera.id) === openId" class="view-context__dot" :class="playing ? 'view-context__dot--nominal' : 'view-context__dot--stale'" role="img" :aria-label="liveText" :title="liveText"></i>
      <span class="camera-list__text">
        <span class="nearby-lists__name" :title="camera.name">{{ camera.name || camera.id }}</span>
        <span v-if="detail(camera)" class="camera-list__detail" :title="detail(camera)">{{ detail(camera) }}</span>
      </span>
      <span
        class="camera-list__media-badge"
        :data-media="cameraMediaBadge(camera).toLowerCase()"
      >{{ cameraMediaBadge(camera) }}</span>
      <span v-if="Number.isFinite(camera.distanceKm)" class="nearby-lists__meta">{{ distanceText(camera.distanceKm) }}</span>
    </template>
    <template #empty>{{ tn(0, '{n} results', '{n} results', { n: formatNumber(0) }) }}</template>
    <template #no-matches>{{ contextNeedle ? noMatches() : inspectorScopeLabel('none') }}</template>
  </ContextListCard>
</template>

<style scoped>
.camera-list--detail.nearby-lists {
  margin-top: 0;
  border: 0;
  padding: 0;
  background: transparent;
}

.camera-list--detail :deep(.context-list-card__head > :is(.view-context__dot, .entity-mark)) {
  display: none;
}

/* Keep the section named for assistive technology. The selected card has
   its own visible heading. Only the head's own name: the Near blocks below
   use the same class and keep theirs. */
.camera-list--detail :deep(.context-list-card__head > .view-context__block-name) {
  position: absolute;
  inline-size: 1px;
  block-size: 1px;
  clip-path: inset(50%);
}
</style>
