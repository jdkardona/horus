<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { msg, t } from '../../../i18n/index.js';
import {
  applyOsmCustomPreset,
  getOsmCustomStyle,
  isDefaultOsmCustomStyle,
  patchOsmCustomStyle,
  resetOsmCustomStyle,
  subscribeOsmCustomStyle,
} from '../../../maps/osmCustomStyle.js';
import UiButton from '../../kit/UiButton.vue';

const props = defineProps({
  /** Callback that reloads the active osm-custom imagery layer. */
  onRefresh: { type: Function, default: null },
});

const style = ref(getOsmCustomStyle());
const colorsExpanded = ref(false);
let unsubscribe = null;
let refreshTimer = null;

const PRESETS = [
  { id: 'openaq', label: msg('OpenAQ') },
  { id: 'positron', label: msg('Positron') },
  { id: 'tactical', label: msg('Tactical') },
  { id: 'midnight', label: msg('Midnight') },
];

const ROAD_LEVELS = [
  { id: 'minimal', label: msg('Basic') },
  { id: 'medium', label: msg('Medium') },
  { id: 'full', label: msg('Full') },
];

const COLOR_FIELDS = [
  { key: 'land', label: msg('Background') },
  { key: 'water', label: msg('Water') },
  { key: 'park', label: msg('Parks') },
  { key: 'building', label: msg('Buildings') },
  { key: 'majorRoad', label: msg('Major roads') },
  { key: 'localRoad', label: msg('Local streets') },
  { key: 'label', label: msg('Labels') },
];

const isDefault = computed(() => isDefaultOsmCustomStyle(style.value));

function triggerRefresh({ immediate = false } = {}) {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
  if (immediate) {
    props.onRefresh?.();
    return;
  }
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    props.onRefresh?.();
  }, 120);
}

function pickPreset(presetId) {
  applyOsmCustomPreset(presetId);
  triggerRefresh({ immediate: true });
}

function toggleOption(key) {
  patchOsmCustomStyle({ [key]: !style.value[key] });
  triggerRefresh({ immediate: true });
}

function setRoadDetail(level) {
  if (style.value.roadDetail === level) return;
  patchOsmCustomStyle({ roadDetail: level });
  triggerRefresh({ immediate: true });
}

function setColor(key, value) {
  patchOsmCustomStyle({ colors: { [key]: value } });
  triggerRefresh({ immediate: false });
}

function resetStyle() {
  resetOsmCustomStyle();
  triggerRefresh({ immediate: true });
}

onMounted(() => {
  unsubscribe = subscribeOsmCustomStyle((next) => {
    style.value = next;
  });
});

onBeforeUnmount(() => {
  unsubscribe?.();
  if (refreshTimer) clearTimeout(refreshTimer);
});
</script>

<template>
  <div class="osm-custom-panel" role="region" :aria-label="t('OSM 2 style')">
    <div class="osm-custom-panel__head">
      <span class="osm-custom-panel__title">{{ t('OSM 2 STYLE') }}</span>
      <UiButton
        class="osm-custom-panel__reset"
        :disabled="isDefault"
        @click="resetStyle"
      >
        {{ t('Reset') }}
      </UiButton>
    </div>

    <div class="osm-custom-panel__chips" role="group" :aria-label="t('Map palette')">
      <UiButton
        v-for="preset in PRESETS"
        :key="preset.id"
        class="osm-custom-panel__chip"
        :pressed="style.preset === preset.id"
        pressed-class="active"
        @click="pickPreset(preset.id)"
      >
        {{ t(preset.label) }}
      </UiButton>
    </div>

    <div class="osm-custom-panel__row">
      <span class="osm-custom-panel__label">{{ t('Details') }}</span>
      <div class="osm-custom-panel__chips">
        <UiButton
          class="osm-custom-panel__chip"
          :pressed="style.showLabels"
          pressed-class="active"
          @click="toggleOption('showLabels')"
        >
          {{ t('Labels') }}
        </UiButton>
        <UiButton
          class="osm-custom-panel__chip"
          :pressed="style.showBuildings"
          pressed-class="active"
          @click="toggleOption('showBuildings')"
        >
          {{ t('Buildings') }}
        </UiButton>
        <UiButton
          class="osm-custom-panel__chip"
          :pressed="style.showParks"
          pressed-class="active"
          @click="toggleOption('showParks')"
        >
          {{ t('Parks') }}
        </UiButton>
        <UiButton
          class="osm-custom-panel__chip"
          :pressed="style.showPois"
          pressed-class="active"
          @click="toggleOption('showPois')"
        >
          {{ t('Points of interest') }}
        </UiButton>
      </div>
    </div>

    <div class="osm-custom-panel__row">
      <span class="osm-custom-panel__label">{{ t('Road detail') }}</span>
      <div class="osm-custom-panel__chips" role="group" :aria-label="t('Road detail')">
        <UiButton
          v-for="level in ROAD_LEVELS"
          :key="level.id"
          class="osm-custom-panel__chip"
          :pressed="style.roadDetail === level.id"
          pressed-class="active"
          @click="setRoadDetail(level.id)"
        >
          {{ t(level.label) }}
        </UiButton>
      </div>
    </div>

    <div class="osm-custom-panel__colors-wrap">
      <UiButton
        class="osm-custom-panel__colors-toggle"
        :aria-expanded="String(colorsExpanded)"
        @click="colorsExpanded = !colorsExpanded"
      >
        <span>{{ t('Custom colors') }}</span>
        <span class="osm-custom-panel__swatches" aria-hidden="true">
          <i :style="{ background: style.colors.land }"></i>
          <i :style="{ background: style.colors.water }"></i>
          <i :style="{ background: style.colors.park }"></i>
          <i :style="{ background: style.colors.majorRoad }"></i>
        </span>
      </UiButton>
      <div v-if="colorsExpanded" class="osm-custom-panel__colors">
        <label
          v-for="field in COLOR_FIELDS"
          :key="field.key"
          class="osm-custom-panel__color-field"
        >
          <input
            type="color"
            :value="style.colors[field.key]"
            :aria-label="t(field.label)"
            @input="setColor(field.key, $event.target.value)"
          />
          <span>{{ t(field.label) }}</span>
        </label>
      </div>
    </div>
  </div>
</template>
