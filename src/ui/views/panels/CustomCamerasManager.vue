<script setup>
import { computed, ref } from 'vue';
import { t } from '../../../i18n/index.js';
import { normalizeCustomCamera } from '../../cctvCustomPrefs.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import UiSelect from '../../kit/UiSelect.js';

const props = defineProps({
  cameras: { type: Array, default: () => [] },
  mapCenter: { type: Object, default: null },
});

const emit = defineEmits(['update:cameras', 'focus']);

const TYPE_OPTIONS = computed(() => [
  { value: 'youtube', label: t('YouTube Live') },
  { value: 'image', label: t('JPEG / PNG image URL') },
  { value: 'hls', label: t('HLS stream (.m3u8)') },
  { value: 'mjpeg', label: t('MJPEG stream') },
]);

const CATEGORY_OPTIONS = computed(() => [
  { value: 'custom', label: t('My Cameras') },
  { value: 'traffic', label: t('Traffic & Roads') },
  { value: 'scenic', label: t('City & Scenic') },
  { value: 'hazard', label: t('Volcanoes & Weather') },
]);

const newType = ref('youtube');
const newUrl = ref('');
const newName = ref('');
const newCity = ref('');
const newCategory = ref('custom');
const newLat = ref('');
const newLon = ref('');
const formError = ref('');

const editingId = ref(null);
const editType = ref('youtube');
const editUrl = ref('');
const editName = ref('');
const editCity = ref('');
const editCategory = ref('custom');
const editLat = ref('');
const editLon = ref('');
const editError = ref('');

function placeholderForType(type) {
  if (type === 'youtube') return 'https://www.youtube.com/watch?v=...';
  if (type === 'hls') return 'https://example.com/live/cam.m3u8';
  if (type === 'mjpeg') return 'https://example.com/mjpg/video.mjpg';
  return 'https://example.com/cam/latest.jpg';
}

function typeBadge(type) {
  if (type === 'youtube') return 'YT';
  if (type === 'hls') return 'HLS';
  if (type === 'mjpeg') return 'MJPG';
  return 'IMG';
}

function useMapCenter(target = 'new') {
  if (
    !props.mapCenter ||
    !Number.isFinite(props.mapCenter.lat) ||
    !Number.isFinite(props.mapCenter.lon)
  ) {
    return;
  }
  const latStr = props.mapCenter.lat.toFixed(5);
  const lonStr = props.mapCenter.lon.toFixed(5);
  if (target === 'edit') {
    editLat.value = latStr;
    editLon.value = lonStr;
  } else {
    newLat.value = latStr;
    newLon.value = lonStr;
  }
}

function toggleCamera(id) {
  emit(
    'update:cameras',
    props.cameras.map((cam) =>
      cam.id === id ? { ...cam, enabled: !cam.enabled } : cam,
    ),
  );
}

function removeCamera(id) {
  if (editingId.value === id) editingId.value = null;
  emit(
    'update:cameras',
    props.cameras.filter((cam) => cam.id !== id),
  );
}

function startEdit(cam) {
  editingId.value = cam.id;
  editType.value = cam.feedType || 'image';
  editUrl.value = cam.sourceUrl || cam.customUrl || cam.url || '';
  editName.value = cam.name || '';
  editCity.value = cam.city || '';
  editCategory.value = cam.category || 'custom';
  editLat.value = String(cam.lat ?? '');
  editLon.value = String(cam.lon ?? '');
  editError.value = '';
}

function cancelEdit() {
  editingId.value = null;
  editError.value = '';
}

function saveEdit(cam) {
  editError.value = '';
  const normalized = normalizeCustomCamera(
    {
      id: cam.id,
      feedType: editType.value,
      url: editUrl.value.trim(),
      name: editName.value.trim(),
      city: editCity.value.trim(),
      category: editCategory.value,
      lat: Number(editLat.value),
      lon: Number(editLon.value),
      enabled: cam.enabled,
    },
    0,
  );
  if (!normalized) {
    editError.value = t('Enter a valid URL and coordinates (lat, lon)');
    return;
  }
  emit(
    'update:cameras',
    props.cameras.map((item) => (item.id === cam.id ? normalized : item)),
  );
  editingId.value = null;
}

function addCamera() {
  formError.value = '';
  const normalized = normalizeCustomCamera(
    {
      feedType: newType.value,
      url: newUrl.value.trim(),
      name: newName.value.trim(),
      city: newCity.value.trim(),
      category: newCategory.value,
      lat: Number(newLat.value),
      lon: Number(newLon.value),
      enabled: true,
    },
    props.cameras.length,
  );
  if (!normalized) {
    formError.value = t('Enter a valid URL and coordinates (lat, lon)');
    return;
  }
  emit('update:cameras', [...props.cameras, normalized]);
  newUrl.value = '';
  newName.value = '';
  newCity.value = '';
  newLat.value = '';
  newLon.value = '';
}
</script>

<template>
  <div class="custom-cams" role="region" :aria-label="t('My Cameras')">
    <div class="custom-cams__head">
      <span class="custom-cams__title">{{ t('MY PUBLIC CAMERAS') }}</span>
    </div>

    <ul v-if="cameras.length" class="custom-cams__list">
      <li
        v-for="cam in cameras"
        :key="cam.id"
        class="custom-cams__item"
        :class="{ 'is-off': !cam.enabled }"
      >
        <div class="custom-cams__row">
          <label class="custom-cams__toggle">
            <input
              type="checkbox"
              :checked="cam.enabled"
              @change="toggleCamera(cam.id)"
            />
            <span class="custom-cams__badge" :data-type="cam.feedType">{{
              typeBadge(cam.feedType)
            }}</span>
            <span class="custom-cams__info">
              <span class="custom-cams__name">{{ cam.name }}</span>
              <span class="custom-cams__meta">
                {{ cam.city }} · {{ cam.lat.toFixed(3) }},
                {{ cam.lon.toFixed(3) }}
              </span>
            </span>
          </label>
          <div class="custom-cams__btns">
            <UiButton
              v-if="cam.enabled"
              variant="action"
              size="compact"
              class="custom-cams__icon-btn"
              :aria-label="t('Open {name}', { name: cam.name })"
              :title="t('Fly to')"
              @click="emit('focus', cam)"
            >
              <UiIcon name="my_location" :size="null" />
            </UiButton>
            <UiButton
              variant="action"
              size="compact"
              class="custom-cams__icon-btn"
              :aria-label="t('Edit {name}', { name: cam.name })"
              :title="t('Edit')"
              @click="startEdit(cam)"
            >
              <UiIcon name="settings" :size="null" />
            </UiButton>
            <UiButton
              variant="action"
              size="compact"
              tone="danger"
              class="custom-cams__icon-btn"
              :aria-label="t('Remove {name}', { name: cam.name })"
              :title="t('Remove')"
              @click="removeCamera(cam.id)"
            >
              <UiIcon name="delete" :size="null" />
            </UiButton>
          </div>
        </div>

        <form
          v-if="editingId === cam.id"
          class="custom-cams__form"
          @submit.prevent="saveEdit(cam)"
        >
          <UiSelect
            class="gev-field custom-cams__field"
            :aria-label="t('Stream type')"
            :model-value="editType"
            :options="TYPE_OPTIONS"
            @update:model-value="editType = $event"
          />
          <input
            v-model="editUrl"
            class="gev-field custom-cams__field"
            type="text"
            autocomplete="off"
            :placeholder="placeholderForType(editType)"
          />
          <div class="custom-cams__pair">
            <input
              v-model="editName"
              class="gev-field custom-cams__field"
              type="text"
              autocomplete="off"
              :placeholder="t('Camera name')"
            />
            <input
              v-model="editCity"
              class="gev-field custom-cams__field"
              type="text"
              autocomplete="off"
              :placeholder="t('City')"
            />
          </div>
          <UiSelect
            class="gev-field custom-cams__field"
            :aria-label="t('Category')"
            :model-value="editCategory"
            :options="CATEGORY_OPTIONS"
            @update:model-value="editCategory = $event"
          />
          <div class="custom-cams__coords">
            <input
              v-model="editLat"
              class="gev-field custom-cams__field"
              type="text"
              inputmode="decimal"
              :placeholder="t('Latitude')"
            />
            <input
              v-model="editLon"
              class="gev-field custom-cams__field"
              type="text"
              inputmode="decimal"
              :placeholder="t('Longitude')"
            />
            <UiButton
              v-if="mapCenter"
              type="button"
              variant="action"
              size="compact"
              class="custom-cams__icon-btn"
              :title="t('Use map center')"
              :aria-label="t('Use map center')"
              @click="useMapCenter('edit')"
            >
              <UiIcon name="my_location" :size="null" />
            </UiButton>
          </div>
          <div class="custom-cams__actions">
            <UiButton type="submit" variant="primary" size="compact">
              {{ t('Save') }}
            </UiButton>
            <UiButton
              type="button"
              variant="action"
              size="compact"
              @click="cancelEdit"
            >
              {{ t('Cancel') }}
            </UiButton>
          </div>
          <p v-if="editError" class="custom-cams__error" role="alert">
            {{ editError }}
          </p>
        </form>
      </li>
    </ul>

    <form class="custom-cams__form" @submit.prevent="addCamera">
      <UiSelect
        class="gev-field custom-cams__field"
        :aria-label="t('Stream type')"
        :model-value="newType"
        :options="TYPE_OPTIONS"
        @update:model-value="newType = $event"
      />
      <input
        v-model="newUrl"
        class="gev-field custom-cams__field"
        type="text"
        autocomplete="off"
        :placeholder="placeholderForType(newType)"
      />
      <div class="custom-cams__pair">
        <input
          v-model="newName"
          class="gev-field custom-cams__field"
          type="text"
          autocomplete="off"
          :placeholder="t('Camera name')"
        />
        <input
          v-model="newCity"
          class="gev-field custom-cams__field"
          type="text"
          autocomplete="off"
          :placeholder="t('City')"
        />
      </div>
      <UiSelect
        class="gev-field custom-cams__field"
        :aria-label="t('Category')"
        :model-value="newCategory"
        :options="CATEGORY_OPTIONS"
        @update:model-value="newCategory = $event"
      />
      <div class="custom-cams__coords">
        <input
          v-model="newLat"
          class="gev-field custom-cams__field"
          type="text"
          inputmode="decimal"
          :placeholder="t('Latitude')"
        />
        <input
          v-model="newLon"
          class="gev-field custom-cams__field"
          type="text"
          inputmode="decimal"
          :placeholder="t('Longitude')"
        />
        <UiButton
          v-if="mapCenter"
          type="button"
          variant="action"
          size="compact"
          class="custom-cams__center-btn"
          :title="t('Use map center')"
          @click="useMapCenter('new')"
        >
          <UiIcon name="my_location" :size="null" />
          {{ t('Map center') }}
        </UiButton>
      </div>
      <div class="custom-cams__actions">
        <UiButton
          type="submit"
          variant="primary"
          size="compact"
          class="custom-cams__add-btn"
        >
          <UiIcon name="add" :size="null" />
          {{ t('Add camera') }}
        </UiButton>
      </div>
      <p v-if="formError" class="custom-cams__error" role="alert">
        {{ formError }}
      </p>
    </form>
  </div>
</template>
