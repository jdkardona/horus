<script setup>
import { storeToRefs } from 'pinia';
import { computed } from 'vue';
import { t, tn } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { useLayerPrefsStore } from '../../stores/layerPrefs.js';
import LayerPrefsDialog from './LayerPrefsDialog.vue';

const store = useLayerPrefsStore();
const { open, hiddenCount, hasCustomization } = storeToRefs(store);

const buttonTitle = computed(() =>
  hiddenCount.value > 0
    ? `${t('Configure layers')} · ${tn(hiddenCount.value, '{count} hidden layer', '{count} hidden layers')}`
    : t('Configure layers'),
);
</script>

<template>
  <UiButton
    id="layer-prefs-btn"
    class="layer-finder__btn"
    :class="{ active: open || hasCustomization }"
    :pressed="Boolean(open)"
    :aria-label="t('Configure layers')"
    :title="buttonTitle"
    @click="store.openDialog()"
  >
    <UiIcon name="tune" :size="null" />
  </UiButton>
  <Teleport to="body">
    <LayerPrefsDialog />
  </Teleport>
</template>
