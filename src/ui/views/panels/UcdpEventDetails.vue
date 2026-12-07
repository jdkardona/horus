<script setup>
import { computed, ref } from 'vue';
import { formatNumber, t } from '../../../i18n/index.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { CONTEXT_SHOW_VIEW_EVENT } from '../../contextEvents.js';
import { contextNeedle } from '../../contextSearch.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSearchField from '../../kit/UiSearchField.vue';

// Full UCDP GED technical sheet shown inside EntityCard when inspecting a
// Colombia conflict event: actors & conflict classification, fatality
// breakdown, documentary sources, and all 50 preserved UCDP CSV columns.
const props = defineProps({
  card: { type: Object, required: true },
});

const store = useEntityCardStore();
const columnFilter = ref('');

const record = computed(() => {
  void store.layerRevision;
  const id = props.card?.identity?.id;
  if (!id) return null;
  return store.layerModule('ucdp-colombia')?.getContextRecord?.(id) ?? null;
});

const hasClusterList = computed(() => {
  void store.layerRevision;
  const controls = store.layerModule('ucdp-colombia')?.getRowControls?.();
  return Boolean(controls?.ucdp?.clusterEvents?.length);
});

function backToClusterList() {
  globalThis.dispatchEvent?.(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { list: 'ucdp-colombia' },
    }),
  );
}

const dateSpan = computed(() => {
  const rec = record.value;
  if (!rec) return '';
  if (rec.dateStart && rec.dateEnd && rec.dateEnd !== rec.dateStart) {
    return `${rec.dateStart} → ${rec.dateEnd}`;
  }
  return rec.dateStart || String(rec.year ?? '');
});

const fatalityRange = computed(() => {
  const rec = record.value;
  if (!rec || rec.sourceId === 'mindefensa-terrorismo') return '—';
  if (
    rec.low !== null &&
    rec.low !== undefined &&
    rec.high !== null &&
    rec.high !== undefined &&
    rec.low !== rec.high
  ) {
    return `${formatNumber(rec.best)} (${formatNumber(rec.low)}–${formatNumber(rec.high)})`;
  }
  return formatNumber(rec.best ?? 0);
});

const rawEntries = computed(() => {
  const raw = record.value?.raw;
  if (!raw) return [];
  const needle = (columnFilter.value || contextNeedle.value || '')
    .trim()
    .toLowerCase();
  const entries = Object.entries(raw);
  if (!needle) return entries;
  return entries.filter(
    ([col, val]) =>
      col.toLowerCase().includes(needle) ||
      String(val ?? '').toLowerCase().includes(needle),
  );
});

const totalColumns = computed(() =>
  record.value?.raw ? Object.keys(record.value.raw).length : 0,
);
</script>

<template>
  <div v-if="record" class="ucdp-sheet" data-ucdp-sheet>
    <UiButton
      v-if="hasClusterList"
      variant="action"
      size="compact"
      class="ucdp-sheet__back"
      data-ucdp-back-cluster
      @click="backToClusterList"
    >
      <UiIcon name="chevron_left" :size="null" />{{ t('Back to cluster list') }}
    </UiButton>

    <section class="ucdp-sheet__block">
      <div class="ucdp-sheet__heading-row">
        <h4 class="ucdp-sheet__heading">{{ t('Conflict & Actors') }}</h4>
        <span v-if="record.sourceLabel" class="ucdp-source-badge" data-ucdp-source-badge>
          {{ t(record.sourceLabel) }}
        </span>
      </div>
      <div class="ucdp-sheet__actors">
        <span>{{ record.sideA || '—' }}</span>
        <span class="ucdp-sheet__vs">vs.</span>
        <span>{{ record.sideB || '—' }}</span>
      </div>
      <div class="ucdp-sheet__meta">
        <div>{{ t(record.violenceType) }} · {{ dateSpan }}</div>
        <div v-if="record.conflictName">{{ t(record.conflictName) }}</div>
        <div v-if="record.adm1 || record.adm2">
          {{ [record.whereCoordinates, record.adm2, record.adm1].filter((v, i, arr) => v && arr.indexOf(v) === i).join(' · ') }}
        </div>
        <div v-if="record.whereDescription && record.whereDescription !== record.whereCoordinates">
          {{ record.whereDescription }}
        </div>
      </div>
    </section>

    <section class="ucdp-sheet__block">
      <h4 class="ucdp-sheet__heading">{{ t('Fatalities breakdown') }}</h4>
      <div class="ucdp-sheet__deaths">
        <div class="ucdp-sheet__stat">
          <span>{{ t('Best estimate (low–high)') }}</span>
          <strong>{{ fatalityRange }}</strong>
        </div>
        <div v-if="record.woundedCount > 0" class="ucdp-sheet__stat">
          <span>{{ t('Wounded') }}</span>
          <strong>{{ formatNumber(record.woundedCount) }}</strong>
        </div>
        <div v-else-if="record.sourceId === 'mindefensa-terrorismo'" class="ucdp-sheet__stat">
          <span>{{ t('Reported acts') }}</span>
          <strong>{{ formatNumber(record.reportedQuantity ?? 1) }}</strong>
        </div>
        <div v-else class="ucdp-sheet__stat">
          <span>{{ t('Civilians') }}</span>
          <strong>{{ formatNumber(record.deathsCivilians) }}</strong>
        </div>
        <div class="ucdp-sheet__stat">
          <span :title="record.sideA || t('Side A')">{{ record.sideA || t('Side A') }}</span>
          <strong>{{ record.sideA ? formatNumber(record.deathsA) : '—' }}</strong>
        </div>
        <div class="ucdp-sheet__stat">
          <span :title="record.sideB || t('Side B')">{{ record.sideB || t('Side B') }}</span>
          <strong>{{ record.sideB ? formatNumber(record.deathsB) : '—' }}</strong>
        </div>
        <div v-if="record.reportedQuantity > 1" class="ucdp-sheet__stat">
          <span>{{ t('Reported acts') }}</span>
          <strong>{{ formatNumber(record.reportedQuantity) }}</strong>
        </div>
        <div v-else class="ucdp-sheet__stat">
          <span>{{ t('Unknown') }}</span>
          <strong>{{ record.sourceId === 'ucdp' ? formatNumber(record.deathsUnknown) : '—' }}</strong>
        </div>
        <div class="ucdp-sheet__stat">
          <span>{{ t('Precision (where / date)') }}</span>
          <strong>{{ record.wherePrec ?? '—' }} / {{ record.datePrec ?? '—' }}</strong>
        </div>
      </div>
    </section>

    <section class="ucdp-sheet__block" data-ucdp-details>
      <h4 class="ucdp-sheet__heading">{{ t('Event details') }}</h4>
      <dl class="ucdp-sheet__kv">
        <div class="ucdp-sheet__kv-row">
          <dt>{{ t('Event ID') }}</dt>
          <dd>{{ record.id }}</dd>
        </div>
        <div v-if="record.adm1" class="ucdp-sheet__kv-row">
          <dt>{{ t('Department') }}</dt>
          <dd>{{ record.adm1 }}</dd>
        </div>
        <div v-if="record.adm2" class="ucdp-sheet__kv-row">
          <dt>{{ t('Municipality') }}</dt>
          <dd>{{ record.adm2 }}</dd>
        </div>
        <div v-if="Number.isFinite(record.lat) && Number.isFinite(record.lon)" class="ucdp-sheet__kv-row">
          <dt>{{ t('Position') }}</dt>
          <dd>{{ record.lat.toFixed(4) }}, {{ record.lon.toFixed(4) }}</dd>
        </div>
      </dl>

      <details
        v-if="totalColumns"
        class="ucdp-sheet__raw"
        :open="Boolean(contextNeedle)"
        data-ucdp-raw
      >
        <summary>
          {{ t('All source columns ({count})', { count: formatNumber(totalColumns) }) }}
        </summary>
        <UiSearchField
          v-model="columnFilter"
          class="ucdp-cluster__search"
          :label="t('Filter UCDP columns')"
          :placeholder="t('Search column or value…')"
          :clear-label="t('Clear search')"
        />
        <dl class="ucdp-sheet__raw-list">
          <div v-for="[col, val] in rawEntries" :key="col" class="ucdp-sheet__raw-row">
            <dt>{{ col }}</dt>
            <dd>{{ val !== '' && val !== null && val !== undefined ? val : '—' }}</dd>
          </div>
        </dl>
      </details>
    </section>

    <section class="ucdp-sheet__block" data-ucdp-sources>
      <h4 class="ucdp-sheet__heading">
        {{ t('Sources') }}
        <template v-if="record.numberOfSources !== null">
          ({{ formatNumber(record.numberOfSources) }})
        </template>
      </h4>
      <div class="ucdp-sheet__meta">
        <div v-if="record.sourceHeadline"><strong>{{ record.sourceHeadline }}</strong></div>
        <div v-if="record.sourceOffice || record.sourceDate">
          {{ [record.sourceOffice, record.sourceDate].filter(Boolean).join(' · ') }}
        </div>
        <div v-if="record.sourceOriginal">
          {{ t('Original source') }}: {{ record.sourceOriginal }}
        </div>
      </div>
      <ul v-if="record.sources?.length" class="ucdp-sheet__sources">
        <li v-for="(line, idx) in record.sources" :key="idx">{{ line }}</li>
      </ul>
    </section>
  </div>
</template>
