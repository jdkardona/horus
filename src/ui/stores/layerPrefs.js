import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import {
  bindLayerPrefs,
  createLayerPrefsController,
  isDefaultLayerPanelPrefs,
  resolveGroupOrder,
} from '../layerPanelPrefs.js';

export const useLayerPrefsStore = defineStore('horus-layer-prefs', () => {
  const controller = createLayerPrefsController();
  const open = ref(false);
  const owner = shallowRef(null);

  const orderedGroups = computed(() => {
    const { hidden, groupOrder, orderByGroup } = controller.prefs.value;
    const hiddenSet = new Set(hidden);
    const groupsByKey = new Map(
      controller.catalogGroups.value.map((group) => [group.key, group]),
    );
    const orderedKeys = resolveGroupOrder(
      controller.catalogGroups.value.map((group) => group.key),
      groupOrder,
    );
    return orderedKeys
      .map((key) => groupsByKey.get(key))
      .filter(Boolean)
      .map((group) => {
        const byId = new Map(group.items.map((item) => [item.id, item]));
        const orderedIds = resolveGroupOrder(
          group.items.map((item) => item.id),
          orderByGroup[group.key],
        );
        const items = orderedIds
          .map((id) => byId.get(id))
          .filter(Boolean)
          .map((item) => ({
            ...item,
            hidden: hiddenSet.has(item.id),
          }));
        const visibleCount = items.filter((item) => !item.hidden).length;
        return {
          key: group.key,
          label: group.label,
          items,
          visibleCount,
          totalCount: items.length,
        };
      });
  });

  const hiddenCount = computed(() => {
    let count = 0;
    for (const group of orderedGroups.value) {
      for (const item of group.items) if (item.hidden) count++;
    }
    return count;
  });

  const hasCustomization = computed(
    () => !isDefaultLayerPanelPrefs(controller.prefs.value),
  );

  function openDialog() {
    open.value = true;
  }

  function closeDialog() {
    open.value = false;
  }

  function attachControls(list = null) {
    const mount = Symbol();
    owner.value = mount;
    const unbind = list && bindLayerPrefs(list, controller);
    return () => {
      unbind?.();
      if (owner.value !== mount) return;
      owner.value = null;
      open.value = false;
    };
  }

  return {
    prefs: controller.prefs,
    catalogGroups: controller.catalogGroups,
    orderedGroups,
    hiddenCount,
    hasCustomization,
    open,
    openDialog,
    closeDialog,
    toggleHidden: controller.toggleHidden,
    setLayerHidden: controller.setLayerHidden,
    moveLayer: controller.moveLayer,
    reorderLayer: controller.reorderLayer,
    moveGroup: controller.moveGroup,
    reorderGroup: controller.reorderGroup,
    resetAll: controller.resetAll,
    attachControls,
  };
});
