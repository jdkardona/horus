<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import { formatNumber, msg, t } from '../../i18n/index.js';
import {
  DEFAULT_SIGNAL_MAX_AGE_HOURS,
  matchesSignalQuery,
} from '../../osint/signalContract.js';
import { normalizeNewsRssFeed } from '../../osint/newsRssCatalog.js';
import {
  loadNewsRssExcludes,
  loadNewsRssFeeds,
  parseNewsRssExcludes,
  resetNewsRssFeeds,
  saveNewsRssExcludes,
  saveNewsRssFeeds,
} from '../newsRssPrefs.js';
import UiButton from '../kit/UiButton.vue';
import UiIcon from '../kit/UiIcon.vue';
import UiSelect from '../kit/UiSelect.js';
import UiSlider from '../kit/UiSlider.js';

const props = defineProps({
  /** Signal id selected directly on the globe (if any). */
  selectedSignalId: { type: String, default: null },
  /** Triggered when the user clicks the floating summary card on the globe. */
  openRequest: { type: Object, default: null },
  /** Forward RSS markers, selection, zone ring, and camera commands to the News layer. */
  onParams: { type: Function, default: () => {} },
});

const feeds = ref(loadNewsRssFeeds());
const signals = ref([]);
const feedStatuses = ref([]);
const xConfigured = ref(false);
const cacheTtlSec = ref(300);
const loading = ref(false);
const error = ref('');
const fetchedAt = ref('');
const query = ref('');
const activeQuery = ref('');
const maxAgeHours = ref(DEFAULT_SIGNAL_MAX_AGE_HOURS);
const managing = ref(false);
const selectedSeverities = ref([]); // empty = All severities
const excludeInput = ref(loadNewsRssExcludes());
const excludeTerms = computed(() => parseNewsRssExcludes(excludeInput.value));

watch(excludeInput, (value) => {
  saveNewsRssExcludes(value);
});

// Selection + Geographic zone radius state (matches Horus ContextRadius slider)
const selectedId = ref(null);
const zoneCenter = ref(null); // { lat, lon, label } | null
const zoneRadiusKm = ref(null); // number | null
const zoneFilterActive = ref(true);
const RADIUS_STEPS = Object.freeze([25, 50, 100, 250, 500, 1000]);
const zoneRadiusIndex = computed(() => {
  const idx = RADIUS_STEPS.indexOf(zoneRadiusKm.value);
  return idx >= 0 ? idx : 2;
});
const zoneRadiusText = computed(() => {
  if (!zoneFilterActive.value) return t('All areas');
  return zoneRadiusKm.value
    ? t('{n} km', { n: formatNumber(zoneRadiusKm.value) })
    : '';
});

// Pagination for the results list (header filters remain pinned on top)
const PAGE_SIZE = 10;
const page = ref(1);
const listTopRef = ref(null);

// Add-feed form state
const newType = ref('rss');
const newName = ref('');
const newTarget = ref('');
const formError = ref('');

// Inline edit-feed state
const editingFeedId = ref(null);
const editType = ref('rss');
const editName = ref('');
const editTarget = ref('');
const editError = ref('');

// In-app article reader popup modal state
const modalRef = ref(null);
const modalSignal = ref(null);
const articleLoading = ref(false);
const articleError = ref('');
const articlePreview = ref(null);

const DEPTH_OPTIONS = computed(() => [
  { value: '24', label: t('Last 24 h') },
  { value: '72', label: t('Last 3 days') },
  { value: '168', label: t('Last 7 days') },
  { value: '720', label: t('Last 30 days') },
]);

const FEED_TYPE_OPTIONS = computed(() => [
  { value: 'rss', label: t('RSS / Atom URL') },
  { value: 'google-news', label: t('Google News topic') },
  { value: 'bluesky', label: t('Bluesky account') },
  { value: 'x', label: t('X (Twitter) account') },
]);

const SEVERITY_COLORS = Object.freeze({
  1: '#6c7a89',
  2: '#36dcff',
  3: '#f5b942',
  4: '#ff7b3b',
  5: '#ff3b5c',
});

const SEVERITY_LABELS = Object.freeze({
  1: msg('Info'),
  2: msg('Low'),
  3: msg('Medium'),
  4: msg('High'),
  5: msg('Critical'),
});

const SEVERITY_LEGEND = Object.freeze([
  { level: 5, color: SEVERITY_COLORS[5], label: SEVERITY_LABELS[5] },
  { level: 4, color: SEVERITY_COLORS[4], label: SEVERITY_LABELS[4] },
  { level: 3, color: SEVERITY_COLORS[3], label: SEVERITY_LABELS[3] },
  { level: 2, color: SEVERITY_COLORS[2], label: SEVERITY_LABELS[2] },
]);

function toggleSeverity(level) {
  const current = selectedSeverities.value;
  const next = current.includes(level)
    ? current.filter((item) => item !== level)
    : [...current, level];
  selectedSeverities.value = next.length >= SEVERITY_LEGEND.length ? [] : next;
}

function clearSeverities() {
  selectedSeverities.value = [];
}

const enabledCount = computed(
  () => feeds.value.filter((feed) => feed.enabled).length,
);

const statusByFeedId = computed(
  () => new Map(feedStatuses.value.map((item) => [item.id, item])),
);

const filteredSignals = computed(() => {
  const maxAgeMs = maxAgeHours.value * 3_600_000;
  const nowMs = Date.now();
  // When a live topic search already ran on the backend for the current input,
  // avoid stripping related Google News hits that don't repeat the exact word.
  const localFilter =
    activeQuery.value &&
    query.value.trim().toLowerCase() === activeQuery.value.toLowerCase()
      ? ''
      : query.value;
  return signals.value.filter((signal) =>
    matchesSignalQuery(signal, {
      query: localFilter,
      excludeTerms: excludeTerms.value,
      maxAgeMs,
      nowMs,
      center: zoneFilterActive.value ? zoneCenter.value : null,
      radiusKm: zoneFilterActive.value ? zoneRadiusKm.value : null,
      severities: selectedSeverities.value,
    }),
  );
});

const mappedCount = computed(
  () =>
    filteredSignals.value.filter(
      (s) => Number.isFinite(s.lat) && Number.isFinite(s.lon),
    ).length,
);

const totalPages = computed(() =>
  Math.max(1, Math.ceil(filteredSignals.value.length / PAGE_SIZE)),
);

const pagedSignals = computed(() => {
  const safePage = Math.min(Math.max(1, page.value), totalPages.value);
  const start = (safePage - 1) * PAGE_SIZE;
  return filteredSignals.value.slice(start, start + PAGE_SIZE);
});

function goToPage(nextPage) {
  const clamped = Math.min(Math.max(1, nextPage), totalPages.value);
  if (clamped === page.value) return;
  page.value = clamped;
  void nextTick(() => {
    if (listTopRef.value) {
      listTopRef.value.scrollTop = 0;
    }
  });
}

function placeholderForType(type) {
  if (type === 'bluesky') return t('@handle.bsky.social');
  if (type === 'x') return t('@username');
  if (type === 'google-news') return t('e.g. Seguridad Cali or Bitcoin');
  return 'https://www.infobae.com/.../rss/';
}

const targetPlaceholder = computed(() => placeholderForType(newType.value));

function relativeAge(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffMin = Math.max(0, Math.floor((Date.now() - ms) / 60_000));
  if (diffMin < 2) return t('just now');
  if (diffMin < 60) return t('{count}m ago', { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t('{count}h ago', { count: diffHr });
  const diffDays = Math.floor(diffHr / 24);
  return t('{count}d ago', { count: diffDays });
}

function typeBadge(type) {
  if (type === 'bluesky') return 'BSKY';
  if (type === 'google-news') return 'GNEWS';
  if (type === 'x') return 'X';
  return 'RSS';
}

function statusTextFor(feedId) {
  const status = statusByFeedId.value.get(feedId);
  if (!status) return '';
  if (status.ok) return t('{count} items', { count: status.count });
  if (status.error === 'missing_x_token')
    return t('Needs X_BEARER_TOKEN in .env');
  return status.error || t('Unavailable');
}

function syncGlobeState() {
  props.onParams({
    rssActive: true,
    rssSignals: filteredSignals.value,
    rssSelectedId: selectedId.value,
    rssZone:
      zoneCenter.value && zoneRadiusKm.value && zoneFilterActive.value
        ? {
            lat: zoneCenter.value.lat,
            lon: zoneCenter.value.lon,
            radiusKm: zoneRadiusKm.value,
          }
        : null,
  });
}

watch(filteredSignals, () => {
  if (page.value > totalPages.value) page.value = 1;
  syncGlobeState();
});

watch(
  [
    query,
    activeQuery,
    maxAgeHours,
    zoneCenter,
    zoneRadiusKm,
    zoneFilterActive,
    selectedSeverities,
    excludeTerms,
  ],
  () => {
    page.value = 1;
  },
);

watch(
  () => props.selectedSignalId,
  (nextId) => {
    if (nextId !== selectedId.value) {
      selectedId.value = nextId;
    }
    if (nextId) {
      const idx = filteredSignals.value.findIndex((s) => s.id === nextId);
      if (idx >= 0) {
        page.value = Math.floor(idx / PAGE_SIZE) + 1;
      }
    }
  },
);

watch(
  () => props.openRequest?.seq,
  (seq) => {
    if (!seq || !props.openRequest?.id) return;
    const match =
      signals.value.find((s) => s.id === props.openRequest.id) ||
      filteredSignals.value.find((s) => s.id === props.openRequest.id);
    if (match) void openArticleModal(match);
  },
);

async function fetchFeeds({
  forceRefresh = false,
  topic = activeQuery.value,
} = {}) {
  loading.value = true;
  error.value = '';
  const trimmedTopic = String(topic ?? '').trim();
  try {
    const response = await fetch('/api/news-rss/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        feeds: feeds.value,
        maxAgeHours: maxAgeHours.value,
        query: trimmedTopic,
        liveSearch: Boolean(trimmedTopic),
        forceRefresh,
      }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.ok) {
      throw new Error(payload?.error || `HTTP ${response.status}`);
    }
    signals.value = Array.isArray(payload.signals) ? payload.signals : [];
    feedStatuses.value = Array.isArray(payload.feedStatuses)
      ? payload.feedStatuses
      : [];
    xConfigured.value = Boolean(payload.xConfigured);
    if (Number.isFinite(payload.cacheTtlSec)) {
      cacheTtlSec.value = payload.cacheTtlSec;
    }
    fetchedAt.value = payload.fetchedAt || '';
    activeQuery.value = trimmedTopic;
    syncGlobeState();
  } catch (cause) {
    error.value = cause?.message || t('Could not load RSS feeds');
  } finally {
    loading.value = false;
  }
}

function submitSearch() {
  const trimmed = query.value.trim();
  if (!trimmed) {
    if (activeQuery.value) {
      activeQuery.value = '';
      void fetchFeeds({ topic: '' });
    }
    return;
  }
  void fetchFeeds({ topic: trimmed, forceRefresh: true });
}

function clearTopicSearch() {
  query.value = '';
  activeQuery.value = '';
  void fetchFeeds({ topic: '' });
}

function saveTopicAsFeed() {
  const topic = activeQuery.value.trim();
  if (!topic) return;
  const normalized = normalizeNewsRssFeed(
    {
      type: 'google-news',
      query: topic,
      name: `Google News · ${topic}`,
      enabled: true,
      builtin: false,
    },
    feeds.value.length,
  );
  if (!normalized) return;
  if (
    !feeds.value.some(
      (f) => f.url === normalized.url && f.type === normalized.type,
    )
  ) {
    feeds.value = [...feeds.value, normalized];
    saveNewsRssFeeds(feeds.value);
  }
}

function toggleFeed(id) {
  feeds.value = feeds.value.map((feed) =>
    feed.id === id ? { ...feed, enabled: !feed.enabled } : feed,
  );
  saveNewsRssFeeds(feeds.value);
  void fetchFeeds();
}

function removeFeed(id) {
  if (editingFeedId.value === id) editingFeedId.value = null;
  feeds.value = feeds.value.filter((feed) => feed.id !== id);
  saveNewsRssFeeds(feeds.value);
  void fetchFeeds();
}

function startEditFeed(feed) {
  editingFeedId.value = feed.id;
  editType.value = feed.type;
  editName.value = feed.name;
  editTarget.value =
    feed.type === 'google-news'
      ? feed.query || feed.url
      : feed.type === 'bluesky' || feed.type === 'x'
        ? feed.handle || feed.url
        : feed.url;
  editError.value = '';
}

function cancelEditFeed() {
  editingFeedId.value = null;
  editError.value = '';
}

function saveEditFeed(feed) {
  editError.value = '';
  const target = editTarget.value.trim();
  if (!target) {
    editError.value = t('Enter a URL, handle, or topic');
    return;
  }
  const raw = {
    id: feed.id,
    type: editType.value,
    name: editName.value.trim(),
    enabled: feed.enabled,
    builtin: false,
    ...(editType.value === 'google-news'
      ? { query: target }
      : editType.value === 'bluesky' || editType.value === 'x'
        ? { handle: target }
        : { url: target }),
  };
  const normalized = normalizeNewsRssFeed(raw, 0);
  if (!normalized) {
    editError.value = t('Invalid source format for the selected type');
    return;
  }
  feeds.value = feeds.value.map((item) =>
    item.id === feed.id ? normalized : item,
  );
  saveNewsRssFeeds(feeds.value);
  editingFeedId.value = null;
  void fetchFeeds({ forceRefresh: true });
}

function addFeed() {
  formError.value = '';
  const target = newTarget.value.trim();
  if (!target) {
    formError.value = t('Enter a URL, handle, or topic');
    return;
  }
  const raw = {
    type: newType.value,
    name: newName.value.trim(),
    enabled: true,
    builtin: false,
    ...(newType.value === 'google-news'
      ? { query: target }
      : newType.value === 'bluesky' || newType.value === 'x'
        ? { handle: target }
        : { url: target }),
  };
  const normalized = normalizeNewsRssFeed(raw, feeds.value.length);
  if (!normalized) {
    formError.value = t('Invalid source format for the selected type');
    return;
  }
  if (
    feeds.value.some(
      (f) => f.url === normalized.url && f.type === normalized.type,
    )
  ) {
    formError.value = t('That source is already in your list');
    return;
  }
  feeds.value = [...feeds.value, normalized];
  saveNewsRssFeeds(feeds.value);
  newName.value = '';
  newTarget.value = '';
  void fetchFeeds({ forceRefresh: true });
}

function restoreDefaults() {
  feeds.value = resetNewsRssFeeds();
  editingFeedId.value = null;
  formError.value = '';
  editError.value = '';
  void fetchFeeds({ forceRefresh: true });
}

function onDepthChange(value) {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours <= 0) return;
  maxAgeHours.value = hours;
  void fetchFeeds({ forceRefresh: Boolean(activeQuery.value) });
}

/** Clicking anywhere on a news card selects it and pans the globe to its spot. */
function selectCard(signal) {
  selectedId.value = signal.id;
  props.onParams({ rssSelectedId: signal.id });
  if (Number.isFinite(signal.lat) && Number.isFinite(signal.lon)) {
    props.onParams({
      focusPoint: {
        lat: signal.lat,
        lon: signal.lon,
        mode: 'pan',
        ...(zoneRadiusKm.value ? { radiusKm: zoneRadiusKm.value } : {}),
      },
    });
  }
}

/** "Fly to" zooms in closely and activates the search radius around the news spot. */
function flyToSignal(signal) {
  if (!Number.isFinite(signal.lat) || !Number.isFinite(signal.lon)) return;
  selectedId.value = signal.id;
  const radius = zoneRadiusKm.value || 100;
  zoneCenter.value = {
    lat: signal.lat,
    lon: signal.lon,
    label: signal.region || signal.title,
  };
  zoneRadiusKm.value = radius;
  zoneFilterActive.value = true;
  syncGlobeState();
  props.onParams({
    focusPoint: {
      lat: signal.lat,
      lon: signal.lon,
      radiusKm: radius,
    },
  });
}

/** Changing the search radius slider updates the globe ring, camera zoom, and filtered list. */
function setZoneRadius(km) {
  if (!zoneCenter.value) return;
  if (!km) {
    zoneFilterActive.value = false;
    syncGlobeState();
    return;
  }
  zoneRadiusKm.value = km;
  zoneFilterActive.value = true;
  syncGlobeState();
  props.onParams({
    focusPoint: {
      lat: zoneCenter.value.lat,
      lon: zoneCenter.value.lon,
      radiusKm: km,
    },
  });
}

function pickZoneRadiusIndex(index) {
  const step = RADIUS_STEPS[Number(index)];
  if (step) setZoneRadius(step);
}

/** Circular toggle next to radius switches between active zone halo and "All areas". */
function toggleZoneFilter() {
  zoneFilterActive.value = !zoneFilterActive.value;
  syncGlobeState();
  if (zoneFilterActive.value && zoneCenter.value && zoneRadiusKm.value) {
    props.onParams({
      focusPoint: {
        lat: zoneCenter.value.lat,
        lon: zoneCenter.value.lon,
        radiusKm: zoneRadiusKm.value,
      },
    });
  }
}

/** Open article reader popup modal inside Horus without leaving the app. */
async function openArticleModal(signal) {
  modalSignal.value = signal;
  articlePreview.value = null;
  articleError.value = '';
  articleLoading.value = Boolean(signal?.url);
  await nextTick();
  const dialog = modalRef.value;
  if (dialog && !dialog.open) {
    dialog.showModal?.();
  }
  if (!signal?.url) return;
  try {
    const response = await fetch(
      `/api/news-rss/article?url=${encodeURIComponent(signal.url)}`,
    );
    const payload = await response.json().catch(() => null);
    if (modalSignal.value?.id !== signal.id) return;
    if (!response.ok || !payload?.ok) {
      throw new Error(payload?.error || `HTTP ${response.status}`);
    }
    articlePreview.value = payload.article || null;
  } catch (cause) {
    if (modalSignal.value?.id !== signal.id) return;
    articleError.value = cause?.message || t('Preview unavailable');
  } finally {
    if (modalSignal.value?.id === signal.id) {
      articleLoading.value = false;
    }
  }
}

function closeArticleModal() {
  const dialog = modalRef.value;
  if (dialog?.open) dialog.close();
  modalSignal.value = null;
  articlePreview.value = null;
  articleError.value = '';
  articleLoading.value = false;
}

function onModalBackdropClick(event) {
  if (event.target === event.currentTarget) closeArticleModal();
}

function openExternalPopup(url) {
  if (!url) return;
  globalThis.open?.(
    url,
    'horus_article_popup',
    'popup,width=980,height=740,noopener,noreferrer',
  );
}

onMounted(() => {
  props.onParams({ rssActive: true });
  void fetchFeeds();
});

onBeforeUnmount(() => {
  if (modalRef.value?.open) modalRef.value.close();
  props.onParams({ rssActive: false });
});
</script>

<template>
  <div class="news-rss" role="region" :aria-label="t('RSS & Social feeds')">
    <div class="news-rss__sticky-head">
      <div class="news-rss__toolbar">
        <form class="news-rss__search-row" @submit.prevent="submitSearch">
          <input
            v-model="query"
            class="gev-field news-rss__search"
            type="search"
            autocomplete="off"
            :aria-label="t('Search topic or filter RSS news')"
            :placeholder="t('Topic or city (e.g. Bitcoin, Trump, Cali)…')"
          />
          <UiButton
            type="submit"
            variant="action"
            size="compact"
            class="news-rss__btn news-rss__search-btn"
            :disabled="loading"
            :title="t('Search live news for this topic')"
          >
            <UiIcon name="search" :size="null" />
            {{ t('Search') }}
          </UiButton>
        </form>
        <div class="news-rss__controls">
          <UiSelect
            class="gev-field news-rss__depth"
            :aria-label="t('Time depth')"
            :model-value="String(maxAgeHours)"
            :options="DEPTH_OPTIONS"
            @update:model-value="onDepthChange($event)"
          />
          <UiButton
            variant="action"
            size="compact"
            class="news-rss__btn"
            :class="{ active: managing }"
            :pressed="managing"
            :title="t('Configure RSS & social sources')"
            @click="managing = !managing"
          >
            <UiIcon name="tune" :size="null" />
            {{ t('Sources ({count})', { count: enabledCount }) }}
          </UiButton>
          <UiButton
            variant="action"
            size="compact"
            class="news-rss__btn news-rss__btn--icon"
            :disabled="loading"
            :aria-label="t('Refresh RSS feeds')"
            :title="t('Refresh RSS feeds')"
            @click="fetchFeeds({ forceRefresh: true })"
          >
            <UiIcon name="restart_alt" :size="null" />
          </UiButton>
        </div>
        <div class="news-rss__meta-bar">
          <span v-if="fetchedAt">
            {{ t('Updated {age}', { age: relativeAge(fetchedAt) }) }} ·
            {{ t('Cache {min}m', { min: Math.round(cacheTtlSec / 60) }) }}
          </span>
          <span>
            {{ t('{count} on map', { count: mappedCount }) }}
          </span>
        </div>
      </div>

      <div v-if="activeQuery" class="news-rss__topic-bar">
        <span class="news-rss__topic-label">
          {{ t('Live search: "{topic}"', { topic: activeQuery }) }}
        </span>
        <div class="news-rss__topic-actions">
          <UiButton
            variant="action"
            size="compact"
            class="news-rss__link-btn"
            @click="saveTopicAsFeed"
          >
            <UiIcon name="add" :size="null" />
            {{ t('Save source') }}
          </UiButton>
          <UiButton
            variant="action"
            size="compact"
            class="news-rss__link-btn"
            :aria-label="t('Clear search')"
            @click="clearTopicSearch"
          >
            <UiIcon name="close" :size="null" />
          </UiButton>
        </div>
      </div>

      <div v-if="zoneCenter" class="view-context__radius news-rss__radius">
        <div class="view-context__radius-head">
          <span class="view-context__radius-label" :title="zoneCenter.label">
            {{
              zoneFilterActive
                ? `${t('Search radius')} · ${zoneCenter.label}`
                : t('Search radius')
            }}
          </span>
          <output class="view-context__radius-value">{{
            zoneRadiusText
          }}</output>
          <UiButton
            class="view-context__radius-toggle"
            :label="
              zoneFilterActive
                ? t('Show all areas (turn off radius)')
                : t('Filter by radius around {place}', {
                    place: zoneCenter.label,
                  })
            "
            :title="
              zoneFilterActive
                ? t('Show all areas (turn off radius)')
                : t('Filter by radius around {place}', {
                    place: zoneCenter.label,
                  })
            "
            :pressed="zoneFilterActive"
            pressed-class="is-on"
            @click="toggleZoneFilter"
          >
            <UiIcon
              :name="
                zoneFilterActive
                  ? 'radio_button_checked'
                  : 'radio_button_unchecked'
              "
              :size="null"
            />
          </UiButton>
        </div>
        <UiSlider
          class="view-context__radius-slider"
          min="0"
          :max="RADIUS_STEPS.length - 1"
          step="1"
          :model-value="zoneRadiusIndex"
          :aria-label="t('Search radius')"
          :aria-valuetext="zoneRadiusText"
          :title="t('Search radius')"
          @update:model-value="pickZoneRadiusIndex"
        />
        <div class="view-context__radius-steps" aria-hidden="true">
          <span
            v-for="step in RADIUS_STEPS"
            :key="step"
            :class="{ 'is-on': zoneFilterActive && step === zoneRadiusKm }"
            >{{ formatNumber(step) }}</span
          >
        </div>
      </div>

      <div
        class="news-rss__legend"
        role="group"
        :aria-label="t('Filter by severity')"
      >
        <button
          type="button"
          class="news-rss__legend-btn"
          :class="{ 'is-active': selectedSeverities.length === 0 }"
          :aria-pressed="String(selectedSeverities.length === 0)"
          :title="t('Show all severities')"
          @click="clearSeverities"
        >
          {{ t('All', { context: 'severities' }) }}
        </button>
        <button
          v-for="entry in SEVERITY_LEGEND"
          :key="entry.level"
          type="button"
          class="news-rss__legend-btn"
          :class="{
            'is-active': selectedSeverities.includes(entry.level),
            'is-dim':
              selectedSeverities.length > 0 &&
              !selectedSeverities.includes(entry.level),
          }"
          :style="{ '--legend-color': entry.color }"
          :aria-pressed="String(selectedSeverities.includes(entry.level))"
          @click="toggleSeverity(entry.level)"
        >
          <span
            class="news-rss__legend-dot"
            :style="{ backgroundColor: entry.color }"
            aria-hidden="true"
          />
          <span>{{ t(entry.label) }}</span>
        </button>
      </div>
    </div>

    <div ref="listTopRef" class="news-rss__scroll ui-scroll">
      <div v-if="managing" class="news-rss__manager">
        <div class="news-rss__manager-head">
          <span class="news-rss__manager-title">{{
            t('RSS & SOCIAL SOURCES')
          }}</span>
          <UiButton
            variant="action"
            size="compact"
            class="news-rss__link-btn"
            @click="restoreDefaults"
          >
            {{ t('Reset defaults') }}
          </UiButton>
        </div>

        <ul class="news-rss__feed-list">
          <li
            v-for="feed in feeds"
            :key="feed.id"
            class="news-rss__feed-item"
            :class="{ 'is-off': !feed.enabled }"
          >
            <div class="news-rss__feed-row">
              <label class="news-rss__feed-toggle">
                <input
                  type="checkbox"
                  :checked="feed.enabled"
                  @change="toggleFeed(feed.id)"
                />
                <span class="news-rss__badge">{{ typeBadge(feed.type) }}</span>
                <span class="news-rss__feed-info">
                  <span class="news-rss__feed-name">{{ feed.name }}</span>
                  <span
                    v-if="statusTextFor(feed.id)"
                    class="news-rss__feed-status"
                    :class="{
                      'is-error':
                        statusByFeedId.get(feed.id) &&
                        !statusByFeedId.get(feed.id).ok,
                    }"
                  >
                    {{ statusTextFor(feed.id) }}
                  </span>
                </span>
              </label>
              <div class="news-rss__feed-btns">
                <UiButton
                  variant="action"
                  size="compact"
                  class="news-rss__del-btn"
                  :aria-label="t('Edit {name}', { name: feed.name })"
                  :title="t('Edit')"
                  @click="startEditFeed(feed)"
                >
                  <UiIcon name="settings" :size="null" />
                </UiButton>
                <UiButton
                  variant="action"
                  size="compact"
                  tone="danger"
                  class="news-rss__del-btn"
                  :aria-label="t('Remove {name}', { name: feed.name })"
                  :title="t('Remove')"
                  @click="removeFeed(feed.id)"
                >
                  <UiIcon name="delete" :size="null" />
                </UiButton>
              </div>
            </div>

            <form
              v-if="editingFeedId === feed.id"
              class="news-rss__edit-form"
              @submit.prevent="saveEditFeed(feed)"
            >
              <UiSelect
                class="gev-field news-rss__type-select"
                :aria-label="t('Source type')"
                :model-value="editType"
                :options="FEED_TYPE_OPTIONS"
                @update:model-value="editType = $event"
              />
              <input
                v-model="editTarget"
                class="gev-field news-rss__input"
                type="text"
                autocomplete="off"
                :placeholder="placeholderForType(editType)"
              />
              <input
                v-model="editName"
                class="gev-field news-rss__input"
                type="text"
                autocomplete="off"
                :placeholder="t('Display name (optional)')"
              />
              <div class="news-rss__edit-actions">
                <UiButton
                  type="submit"
                  variant="primary"
                  size="compact"
                  class="news-rss__add-btn"
                >
                  {{ t('Save') }}
                </UiButton>
                <UiButton
                  type="button"
                  variant="action"
                  size="compact"
                  class="news-rss__link-btn"
                  @click="cancelEditFeed"
                >
                  {{ t('Cancel') }}
                </UiButton>
              </div>
              <p v-if="editError" class="news-rss__error" role="alert">
                {{ editError }}
              </p>
            </form>
          </li>
        </ul>

        <form class="news-rss__add-form" @submit.prevent="addFeed">
          <UiSelect
            class="gev-field news-rss__type-select"
            :aria-label="t('Source type')"
            :model-value="newType"
            :options="FEED_TYPE_OPTIONS"
            @update:model-value="newType = $event"
          />
          <input
            v-model="newTarget"
            class="gev-field news-rss__input"
            type="text"
            autocomplete="off"
            :placeholder="targetPlaceholder"
          />
          <div class="news-rss__add-row">
            <input
              v-model="newName"
              class="gev-field news-rss__input"
              type="text"
              autocomplete="off"
              :placeholder="t('Display name (optional)')"
            />
            <UiButton
              type="submit"
              variant="primary"
              size="compact"
              class="news-rss__add-btn"
            >
              <UiIcon name="add" :size="null" />
              {{ t('Add') }}
            </UiButton>
          </div>
          <p v-if="newType === 'x' && !xConfigured" class="news-rss__note">
            {{
              t(
                'Reading X accounts directly requires X_BEARER_TOKEN in your server .env file.',
              )
            }}
          </p>
          <p v-if="formError" class="news-rss__error" role="alert">
            {{ formError }}
          </p>
        </form>

        <div class="news-rss__exclude-box">
          <label class="news-rss__manager-title" for="news-rss-exclude-input">
            {{ t('Exclude keywords (comma-separated)') }}
          </label>
          <input
            id="news-rss-exclude-input"
            v-model="excludeInput"
            class="gev-field news-rss__input"
            type="text"
            autocomplete="off"
            :placeholder="t('e.g. soccer, sports, horoscope')"
          />
        </div>
      </div>

      <p v-if="error" class="news-rss__error" role="alert">{{ error }}</p>
      <p v-else-if="loading && !filteredSignals.length" class="news-rss__state">
        {{ t('Loading RSS & social feeds…') }}
      </p>
      <p v-else-if="!filteredSignals.length" class="news-rss__state">
        {{
          query.trim() && !activeQuery
            ? t('No matches in loaded feeds. Press Search to query live news.')
            : t('No items match your active sources and filters.')
        }}
      </p>

      <ul v-else class="news-rss__signals">
        <li
          v-for="signal in pagedSignals"
          :key="signal.id"
          class="news-rss__card"
          :class="{
            'is-selected': signal.id === selectedId,
            'is-mapped': signal.lat !== null && signal.lon !== null,
          }"
          :style="{
            '--signal-color': SEVERITY_COLORS[signal.severity] || '#36dcff',
          }"
          @click="selectCard(signal)"
        >
          <div class="news-rss__card-meta">
            <span class="news-rss__source">{{ signal.source }}</span>
            <span class="news-rss__age">{{
              relativeAge(signal.publishedAt)
            }}</span>
          </div>
          <h4 class="news-rss__card-title">{{ signal.title }}</h4>
          <p v-if="signal.summary" class="news-rss__card-summary">
            {{ signal.summary }}
          </p>
          <div class="news-rss__card-foot">
            <span class="news-rss__sev">
              {{ t(SEVERITY_LABELS[signal.severity] || 'Low') }}
            </span>
            <span v-if="signal.region" class="news-rss__region">
              {{ signal.region }}
            </span>
            <div class="news-rss__card-actions">
              <UiButton
                v-if="signal.lat !== null && signal.lon !== null"
                variant="primary"
                size="compact"
                class="news-rss__action-btn"
                :title="t('Zoom in and filter news around this location')"
                @click.stop="flyToSignal(signal)"
              >
                <UiIcon name="navigation" :size="null" />
                {{ t('Fly to') }}
              </UiButton>
              <UiButton
                v-if="signal.url"
                variant="action"
                size="compact"
                class="news-rss__action-btn news-rss__action-btn--open"
                :title="t('Read article inside Horus')"
                @click.stop="openArticleModal(signal)"
              >
                <UiIcon name="open_in_full" :size="null" />
                {{ t('Open') }}
              </UiButton>
            </div>
          </div>
        </li>
      </ul>
    </div>

    <nav
      v-if="filteredSignals.length > 0"
      class="news-rss__pager"
      :aria-label="t('News pages')"
    >
      <UiButton
        variant="action"
        size="compact"
        class="news-rss__btn news-rss__btn--icon"
        :disabled="page <= 1"
        :aria-label="t('Previous page')"
        @click="goToPage(page - 1)"
      >
        <UiIcon name="chevron_left" :size="null" />
      </UiButton>
      <span class="news-rss__pager-info">
        {{
          t('Page {page} / {total} ({count})', {
            page,
            total: totalPages,
            count: filteredSignals.length,
          })
        }}
      </span>
      <UiButton
        variant="action"
        size="compact"
        class="news-rss__btn news-rss__btn--icon"
        :disabled="page >= totalPages"
        :aria-label="t('Next page')"
        @click="goToPage(page + 1)"
      >
        <UiIcon name="chevron_right" :size="null" />
      </UiButton>
    </nav>

    <dialog
      ref="modalRef"
      class="news-rss-modal"
      :aria-label="modalSignal?.title || t('Article preview')"
      @cancel.prevent="closeArticleModal"
      @click="onModalBackdropClick"
    >
      <div v-if="modalSignal" class="news-rss-modal__panel">
        <header class="news-rss-modal__head">
          <div class="news-rss-modal__kicker">
            <span>{{ articlePreview?.siteName || modalSignal.source }}</span>
            <span v-if="modalSignal.region"> · {{ modalSignal.region }}</span>
            <span> · {{ relativeAge(modalSignal.publishedAt) }}</span>
          </div>
          <UiButton
            variant="action"
            size="compact"
            class="news-rss-modal__close"
            :aria-label="t('Close')"
            :title="t('Close')"
            @click="closeArticleModal"
          >
            <UiIcon name="close" :size="null" />
          </UiButton>
        </header>

        <div class="news-rss-modal__body">
          <h3 class="news-rss-modal__title">
            {{ modalSignal.title || articlePreview?.title }}
          </h3>
          <img
            v-if="articlePreview?.imageUrl || modalSignal.imageUrl"
            class="news-rss-modal__img"
            :src="articlePreview?.imageUrl || modalSignal.imageUrl"
            alt=""
            referrerpolicy="no-referrer"
          />
          <p v-if="articleLoading" class="news-rss-modal__status">
            {{ t('Loading article preview…') }}
          </p>
          <template v-else-if="articlePreview?.paragraphs?.length">
            <p
              v-for="(paragraph, idx) in articlePreview.paragraphs"
              :key="idx"
              class="news-rss-modal__p"
            >
              {{ paragraph }}
            </p>
          </template>
          <template v-else>
            <p
              v-if="articlePreview?.description || modalSignal.summary"
              class="news-rss-modal__p"
            >
              {{ articlePreview?.description || modalSignal.summary }}
            </p>
            <p class="news-rss-modal__hint">
              {{
                articlePreview?.wrapperOnly
                  ? t(
                      'This link redirects through Google News. Click Full article to read the original source.',
                    )
                  : articleError
                    ? t(
                        'This publisher restricts full preview. Click Full article to read the original page.',
                      )
                    : t(
                        'Showing RSS summary. Click Full article to read the original page.',
                      )
              }}
            </p>
          </template>
        </div>

        <footer class="news-rss-modal__foot">
          <UiButton
            v-if="modalSignal.lat !== null && modalSignal.lon !== null"
            variant="primary"
            size="compact"
            class="news-rss__action-btn"
            @click="
              flyToSignal(modalSignal);
              closeArticleModal();
            "
          >
            <UiIcon name="navigation" :size="null" />
            {{ t('Fly to') }}
          </UiButton>
          <UiButton
            v-if="modalSignal.url"
            variant="action"
            size="compact"
            class="news-rss__action-btn news-rss__action-btn--open"
            @click="openExternalPopup(articlePreview?.url || modalSignal.url)"
          >
            <UiIcon name="picture_in_picture_alt" :size="null" />
            {{ t('Full article') }}
          </UiButton>
        </footer>
      </div>
    </dialog>
  </div>
</template>
