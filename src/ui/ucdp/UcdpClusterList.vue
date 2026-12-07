<script setup>
import { computed, ref } from 'vue';
import { formatNumber, t } from '../../i18n/index.js';
import UiButton from '../kit/UiButton.vue';
import UiEmpty from '../kit/UiEmpty.vue';

// Selectable cluster & period explorer for the UCDP Colombia layer inside
// CONTEXT's Lists tab. Pure presentation: reads the plain `view` snapshot
// published via `getRowControls().ucdp` and sends actions only via `onParams`.
const props = defineProps({
  view: { type: Object, default: null },
  onParams: { type: Function, default: () => {} },
});

const query = ref('');

const stats = computed(() => props.view?.stats ?? {});
const params = computed(() => props.view?.params ?? {});
const violenceTypes = computed(() => props.view?.violenceTypes ?? []);
const departments = computed(() => props.view?.departments ?? []);
const selectedEventId = computed(() => props.view?.selectedEventId ?? null);
const clusterEvents = computed(() => props.view?.clusterEvents ?? []);

const typeMap = computed(() => {
  const map = new Map();
  for (const item of violenceTypes.value) map.set(item.code, item);
  return map;
});

function typeOf(code) {
  return (
    typeMap.value.get(Number(code)) || {
      code: 1,
      shortLabel: 'State-based',
      label: 'State-based conflict',
      color: '#e07a68',
      icon: '',
    }
  );
}

const clusterFatalities = computed(() =>
  clusterEvents.value.reduce((sum, ev) => sum + (Number(ev.best) || 0), 0),
);

const filteredClusterEvents = computed(() => {
  const needle = query.value.trim().toLowerCase();
  if (!needle) return clusterEvents.value;
  return clusterEvents.value.filter((ev) => {
    const hay = [
      ev.id,
      ev.dateStart,
      ev.place,
      ev.adm1,
      ev.adm2,
      ev.sideA,
      ev.sideB,
      ev.conflictName,
      ev.violenceType,
      ev.sourceHeadline,
      ev.sourceOffice,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(needle);
  });
});

function isTypeActive(code) {
  const active = params.value.violenceTypes;
  return !Array.isArray(active) || active.includes(code);
}

function toggleViolenceType(code) {
  const current = Array.isArray(params.value.violenceTypes)
    ? [...params.value.violenceTypes]
    : [1, 2, 3];
  const exists = current.includes(code);
  const next = exists
    ? current.filter((c) => c !== code)
    : [...current, code].sort((a, b) => a - b);
  // Keep at least one violence type active so the map never empties accidentally.
  if (!next.length) return;
  props.onParams({ violenceTypes: next });
}

function onDepartmentChange(event) {
  props.onParams({ department: event.target.value || 'all' });
}

function selectEvent(eventId) {
  props.onParams({ selectEventId: eventId, focus: true, reveal: true });
}

function clearCluster() {
  query.value = '';
  props.onParams({ selectClusterIds: [], clusterId: null });
}
</script>

<template>
  <section
    v-if="view"
    class="ucdp-panel"
    :aria-label="t('Colombia Conflict (UCDP)')"
  >
    <header class="ucdp-panel__head">
      <div class="ucdp-panel__period">
        <span class="ucdp-panel__badge">{{ view.periodLabel }}</span>
        <span class="ucdp-panel__summary">
          {{ formatNumber(stats.count ?? 0) }} {{ t('events') }} ·
          {{ formatNumber(stats.fatalities ?? 0) }} {{ t('fatalities') }}
        </span>
      </div>

      <div
        class="ucdp-panel__filters"
        role="group"
        :aria-label="t('Type of violence')"
      >
        <button
          v-for="vt in violenceTypes"
          :key="vt.code"
          type="button"
          class="ucdp-type-chip"
          :class="{ 'is-active': isTypeActive(vt.code) }"
          :style="{ '--ucdp-color': vt.color }"
          :aria-pressed="String(isTypeActive(vt.code))"
          @click="toggleViolenceType(vt.code)"
        >
          <span class="ucdp-type-chip__dot" aria-hidden="true"></span>
          <span>{{ t(vt.shortLabel) }}</span>
        </button>
      </div>

      <label v-if="departments.length" class="ucdp-panel__select-row">
        <span class="ucdp-panel__select-label">{{ t('Department') }}</span>
        <select
          class="ucdp-panel__select"
          :value="params.department || 'all'"
          @change="onDepartmentChange"
        >
          <option value="all">{{ t('All departments') }}</option>
          <option v-for="dept in departments" :key="dept" :value="dept">
            {{ dept }}
          </option>
        </select>
      </label>
    </header>

    <div v-if="clusterEvents.length" class="ucdp-cluster">
      <div class="ucdp-cluster__bar">
        <div class="ucdp-cluster__title">
          <strong
            >{{ formatNumber(clusterEvents.length) }}
            {{ t('events in cluster') }}</strong
          >
          <span
            >{{ formatNumber(clusterFatalities) }}
            {{ t('fatalities (best)') }}</span
          >
        </div>
        <UiButton
          size="compact"
          variant="action"
          class="ucdp-cluster__clear"
          @click="clearCluster"
        >
          {{ t('Clear') }}
        </UiButton>
      </div>

      <div v-if="clusterEvents.length > 4" class="ucdp-cluster__search">
        <input
          v-model="query"
          type="search"
          class="ucdp-panel__select ucdp-cluster__filter-input"
          :aria-label="t('Filter cluster events')"
          :placeholder="t('Filter by place, actor, date…')"
        />
      </div>

      <ul v-if="filteredClusterEvents.length" class="ucdp-cluster__list">
        <li v-for="ev in filteredClusterEvents" :key="ev.id">
          <button
            type="button"
            class="ucdp-event-row"
            :class="{ 'is-selected': ev.id === selectedEventId }"
            :style="{ '--ucdp-color': typeOf(ev.typeOfViolence).color }"
            :data-ucdp-event-id="ev.id"
            @click="selectEvent(ev.id)"
          >
            <div class="ucdp-event-row__top">
              <span class="ucdp-event-row__type">
                <svg
                  v-if="typeOf(ev.typeOfViolence).icon"
                  viewBox="0 0 16 16"
                  width="12"
                  height="12"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <path :d="typeOf(ev.typeOfViolence).icon" />
                </svg>
                <span>{{ t(typeOf(ev.typeOfViolence).shortLabel) }}</span>
              </span>
              <span class="ucdp-event-row__date">{{
                ev.dateStart || ev.year
              }}</span>
              <span class="ucdp-event-row__deaths">
                {{ formatNumber(ev.best ?? 0) }} {{ t('fatalities') }}
              </span>
            </div>

            <div class="ucdp-event-row__place">
              {{ ev.place || ev.adm2 || ev.adm1 || 'Colombia' }}
              <span
                v-if="ev.adm1 && ev.place !== ev.adm1"
                class="ucdp-event-row__adm"
              >
                · {{ ev.adm1 }}
              </span>
            </div>

            <div v-if="ev.sideA || ev.sideB" class="ucdp-event-row__actors">
              {{ [ev.sideA, ev.sideB].filter(Boolean).join(' vs. ') }}
            </div>

            <div
              v-if="ev.sourceHeadline || ev.sources?.[0]"
              class="ucdp-event-row__source"
            >
              {{ ev.sourceHeadline || ev.sources[0] }}
            </div>
          </button>
        </li>
      </ul>

      <UiEmpty
        v-else
        class="ucdp-cluster__empty"
        :title="t('No events match this filter.')"
      />
    </div>

    <UiEmpty
      v-else
      class="ucdp-panel__hint"
      :title="t('Select a cluster on the map')"
      :description="
        t(
          'Click any numbered cluster or co-located marker in Colombia to browse its events and open each full technical sheet.',
        )
      "
    />
  </section>
</template>
