<script setup>
import { storeToRefs } from 'pinia';
import { ref, useTemplateRef } from 'vue';
import { t, tn } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiDialog from '../../kit/UiDialog.vue';
import UiIcon from '../../kit/UiIcon.vue';
import { useLayerPrefsStore } from '../../stores/layerPrefs.js';

const store = useLayerPrefsStore();
const { open, orderedGroups, hiddenCount, hasCustomization } =
  storeToRefs(store);

const root = useTemplateRef('root');
const closeBtn = useTemplateRef('closeBtn');

const drag = ref(null);
const dragOver = ref(null);
const groupDrag = ref(null);
const groupDragOver = ref(null);

const onOpened = () => closeBtn.value?.$el?.focus?.();
const onClosed = () => {
  drag.value = null;
  dragOver.value = null;
  groupDrag.value = null;
  groupDragOver.value = null;
  const dialog = root.value?.element;
  const active = document.activeElement;
  if (!active || active === document.body || dialog?.contains(active))
    document.getElementById('layer-prefs-btn')?.focus();
};

function onGroupDragStart(event, groupKey) {
  groupDrag.value = groupKey;
  groupDragOver.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', `group:${groupKey}`);
  }
}

function onGroupDragOver(event, groupKey) {
  if (!groupDrag.value) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  groupDragOver.value = groupDrag.value === groupKey ? null : groupKey;
}

function onGroupDragLeave(groupKey) {
  if (groupDragOver.value === groupKey) groupDragOver.value = null;
}

function onGroupDrop(event, groupKey) {
  if (!groupDrag.value) return;
  event.preventDefault();
  const fromKey = groupDrag.value;
  groupDrag.value = null;
  groupDragOver.value = null;
  if (fromKey && fromKey !== groupKey) store.reorderGroup(fromKey, groupKey);
}

function onGroupDragEnd() {
  groupDrag.value = null;
  groupDragOver.value = null;
}

function onDragStart(event, groupKey, id) {
  drag.value = { groupKey, id };
  dragOver.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', id);
  }
}

function onDragOver(event, groupKey, id) {
  // Reordering is strictly confined to the layer's own group.
  if (!drag.value || drag.value.groupKey !== groupKey) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  if (drag.value.id === id) {
    dragOver.value = null;
    return;
  }
  dragOver.value = { groupKey, id };
}

function onDragLeave(groupKey, id) {
  if (dragOver.value?.groupKey === groupKey && dragOver.value?.id === id)
    dragOver.value = null;
}

function onDrop(event, groupKey, id) {
  if (!drag.value || drag.value.groupKey !== groupKey) return;
  event.preventDefault();
  const fromId = drag.value.id;
  drag.value = null;
  dragOver.value = null;
  if (fromId && fromId !== id) store.reorderLayer(groupKey, fromId, id);
}

function onDragEnd() {
  drag.value = null;
  dragOver.value = null;
}
</script>

<template>
  <UiDialog
    id="layer-prefs-dialog"
    ref="root"
    class="layer-prefs-dialog"
    data-panel-surface
    aria-labelledby="layer-prefs-title"
    aria-describedby="layer-prefs-intro"
    :open="open"
    backdrop-dismiss
    @dismiss="store.closeDialog()"
    @browser-close="store.closeDialog()"
    @opened="onOpened"
    @closed="onClosed"
  >
    <header class="layer-prefs-header" data-panel-header>
      <h2 id="layer-prefs-title" class="panel-title panel-surface-title">
        {{ t('CONFIGURE LAYERS') }}
      </h2>
      <UiCloseButton
        ref="closeBtn"
        class="panel-surface-control layer-prefs-close"
        :label="t('Close layer configuration')"
        @click="store.closeDialog()"
      />
    </header>

    <div class="layer-prefs-body" data-panel-body>
      <p id="layer-prefs-intro" class="layer-prefs-intro">
        {{
          t(
            'Hide layers or reorder groups and layers. Changes apply immediately.',
          )
        }}
      </p>

      <div class="layer-prefs-toolbar">
        <span class="layer-prefs-summary" role="status" aria-live="polite">
          {{
            hiddenCount > 0
              ? tn(hiddenCount, '{count} hidden layer', '{count} hidden layers')
              : t('All layers visible')
          }}
        </span>
        <UiButton
          id="layer-prefs-reset-btn"
          class="layer-prefs-reset-btn"
          :disabled="!hasCustomization"
          @click="store.resetAll()"
        >
          <UiIcon name="restart_alt" :size="null" />
          {{ t('Reset defaults') }}
        </UiButton>
      </div>

      <div class="layer-prefs-groups ui-scroll">
        <section
          v-for="(group, groupIndex) in orderedGroups"
          :key="group.key"
          class="layer-prefs-group"
          :class="{
            'is-dragging': groupDrag === group.key,
            'is-drop-target': groupDragOver === group.key,
          }"
          :data-group="group.key"
          @dragover="onGroupDragOver($event, group.key)"
          @dragleave="onGroupDragLeave(group.key)"
          @drop="onGroupDrop($event, group.key)"
        >
          <header
            class="layer-prefs-group-head"
            :draggable="orderedGroups.length > 1 ? 'true' : undefined"
            @dragstart="onGroupDragStart($event, group.key)"
            @dragend="onGroupDragEnd"
          >
            <span class="layer-prefs-group-lead">
              <span
                v-if="orderedGroups.length > 1"
                class="layer-prefs-grip"
                aria-hidden="true"
                >⋮⋮</span
              >
              <h3 class="layer-prefs-group-title">{{ group.label }}</h3>
            </span>
            <div class="layer-prefs-group-actions">
              <span class="layer-prefs-group-count">
                {{
                  t('{visible}/{total} visible', {
                    visible: group.visibleCount,
                    total: group.totalCount,
                  })
                }}
              </span>
              <UiButton
                v-if="orderedGroups.length > 1"
                class="layer-prefs-icon-btn"
                data-action="move-group-up"
                :disabled="groupIndex === 0"
                :aria-label="t('Move group {name} up', { name: group.label })"
                :title="t('Move group up')"
                @click="store.moveGroup(group.key, -1)"
              >
                <UiIcon name="arrow_upward" :size="null" />
              </UiButton>
              <UiButton
                v-if="orderedGroups.length > 1"
                class="layer-prefs-icon-btn"
                data-action="move-group-down"
                :disabled="groupIndex === orderedGroups.length - 1"
                :aria-label="t('Move group {name} down', { name: group.label })"
                :title="t('Move group down')"
                @click="store.moveGroup(group.key, 1)"
              >
                <UiIcon name="arrow_downward" :size="null" />
              </UiButton>
            </div>
          </header>

          <ul class="layer-prefs-list">
            <li
              v-for="(item, index) in group.items"
              :key="item.id"
              class="layer-prefs-item"
              :class="{
                'is-hidden': item.hidden,
                'is-dragging':
                  drag?.groupKey === group.key && drag?.id === item.id,
                'is-drop-target':
                  dragOver?.groupKey === group.key && dragOver?.id === item.id,
              }"
              :data-layer-id="item.id"
              :draggable="group.items.length > 1 ? 'true' : undefined"
              @dragstart="onDragStart($event, group.key, item.id)"
              @dragover="onDragOver($event, group.key, item.id)"
              @dragleave="onDragLeave(group.key, item.id)"
              @drop="onDrop($event, group.key, item.id)"
              @dragend="onDragEnd"
            >
              <span
                v-if="group.items.length > 1"
                class="layer-prefs-grip"
                aria-hidden="true"
                >⋮⋮</span
              >
              <span v-else class="layer-prefs-grip layer-prefs-grip--empty" aria-hidden="true"></span>

              <span v-if="item.icon" class="layer-prefs-icon" aria-hidden="true">{{
                item.icon
              }}</span>
              <span class="layer-prefs-name">
                {{ item.name }}
                <span
                  v-if="item.enabled"
                  class="layer-prefs-active-dot"
                  :title="t('Active on globe')"
                  aria-hidden="true"
                ></span>
              </span>

              <div class="layer-prefs-controls">
                <UiButton
                  v-if="group.items.length > 1"
                  class="layer-prefs-icon-btn"
                  data-action="move-up"
                  :disabled="index === 0"
                  :aria-label="t('Move {name} up', { name: item.name })"
                  :title="t('Move up')"
                  @click="store.moveLayer(group.key, item.id, -1)"
                >
                  <UiIcon name="arrow_upward" :size="null" />
                </UiButton>
                <UiButton
                  v-if="group.items.length > 1"
                  class="layer-prefs-icon-btn"
                  data-action="move-down"
                  :disabled="index === group.items.length - 1"
                  :aria-label="t('Move {name} down', { name: item.name })"
                  :title="t('Move down')"
                  @click="store.moveLayer(group.key, item.id, 1)"
                >
                  <UiIcon name="arrow_downward" :size="null" />
                </UiButton>
                <UiButton
                  class="layer-prefs-vis-btn"
                  data-action="toggle-visibility"
                  :class="{ 'is-hidden': item.hidden }"
                  :pressed="!item.hidden"
                  :aria-label="
                    item.hidden
                      ? t('Show {name}', { name: item.name })
                      : t('Hide {name}', { name: item.name })
                  "
                  :title="item.hidden ? t('Show layer') : t('Hide layer')"
                  @click="store.toggleHidden(item.id)"
                >
                  <UiIcon
                    :name="item.hidden ? 'visibility_off' : 'visibility'"
                    :size="null"
                  />
                </UiButton>
              </div>
            </li>
          </ul>
        </section>
      </div>
    </div>

    <footer class="layer-prefs-footer" data-panel-footer>
      <span class="layer-prefs-hint">
        {{ t('Hiding an active layer turns it off on the globe.') }}
      </span>
      <UiButton
        variant="primary"
        class="gev-action-button layer-prefs-done-btn"
        @click="store.closeDialog()"
      >
        {{ t('Done') }}
      </UiButton>
    </footer>
  </UiDialog>
</template>
