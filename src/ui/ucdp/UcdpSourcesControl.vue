<script setup>
import { computed } from 'vue';
import { formatNumber, t } from '../../i18n/index.js';
import UiButton from '../kit/UiButton.vue';

// Compact multi-source control list lent directly underneath the Armed Conflict
// (Colombia) row in DATA LAYERS via RowPanel.vue:
//  - Line 1: Checkbox + full source name (never clipped)
//  - Line 2: Event count + "Update" button
//  - Line 3: Compact "Updated: YYYY-MM-DD · to YYYY-MM-DD" on one line
const props = defineProps({
  view: { type: Object, default: null },
  onParams: { type: Function, default: () => {} },
});

const sources = computed(() => props.view?.sources ?? []);

function formatIsoDay(iso) {
  if (!iso || typeof iso !== 'string') return '—';
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return match ? match[1] : iso;
}

function onToggle(sourceId) {
  props.onParams({ toggleSourceId: sourceId });
}

function onRefresh(sourceId) {
  props.onParams({ refreshSourceId: sourceId });
}
</script>

<template>
  <div
    v-if="sources.length"
    class="ucdp-sources"
    role="group"
    :aria-label="t('Conflict data sources')"
  >
    <div
      v-for="src in sources"
      :key="src.id"
      class="ucdp-source-item"
      :class="{ 'is-off': !src.active }"
      :data-ucdp-source="src.id"
    >
      <label class="ucdp-source-item__check">
        <input
          type="checkbox"
          :checked="src.active"
          :data-ucdp-source-toggle="src.id"
          @change="onToggle(src.id)"
        />
        <span class="ucdp-source-item__name">{{ t(src.label) }}</span>
      </label>

      <div class="ucdp-source-item__actions">
        <span class="ucdp-source-item__count">
          {{ formatNumber(src.count) }} {{ t('events') }}
        </span>
        <UiButton
          size="compact"
          variant="action"
          class="ucdp-source-item__refresh"
          :disabled="src.refreshing"
          :aria-busy="String(src.refreshing)"
          :title="
            t('Download latest data for {source}', { source: t(src.label) })
          "
          :data-ucdp-source-refresh="src.id"
          @click="onRefresh(src.id)"
        >
          {{ src.refreshing ? t('Updating…') : t('Update') }}
        </UiButton>
      </div>

      <div class="ucdp-source-item__meta">
        <span>{{
          t('Updated: {date}', { date: formatIsoDay(src.updatedAt) })
        }}</span
        ><span v-if="src.latestEventDate">
          · {{ t('to {date}', { date: src.latestEventDate }) }}</span
        >
      </div>

      <div v-if="src.error" class="ucdp-source-item__error" role="status">
        {{ src.error }}
      </div>
    </div>
  </div>
</template>
