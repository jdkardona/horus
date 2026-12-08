<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../i18n/index.js';
import { useHudStore } from '../stores/hud.js';
import { vRootClass } from '../rail/rootClass.js';
import { vTextData } from '../rail/textData.js';

const CLOCK_ZONE_KEY = 'horus.hudClockZone';
function readClockZone() {
  try {
    return globalThis.localStorage?.getItem(CLOCK_ZONE_KEY) === 'local'
      ? 'local'
      : 'utc';
  } catch {
    return 'utc';
  }
}
function localUtcOffsetLabel() {
  const offsetMin = -new Date().getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  return mins
    ? `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`
    : `UTC${sign}${hours}`;
}
function formatLocalFromUtcStamp(stamp) {
  if (typeof stamp !== 'string') return '';
  const match = stamp.match(
    /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})Z$/,
  );
  if (!match) return stamp;
  const dt = new Date(
    Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]),
      Number(match[4]),
      Number(match[5]),
      Number(match[6]),
    ),
  );
  if (Number.isNaN(dt.getTime())) return stamp;
  const y = dt.getFullYear();
  const mo = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const h = String(dt.getHours()).padStart(2, '0');
  const mi = String(dt.getMinutes()).padStart(2, '0');
  const s = String(dt.getSeconds()).padStart(2, '0');
  return `${y}-${mo}-${d} ${h}:${mi}:${s} ${localUtcOffsetLabel()}`;
}

// The readouts, visibility, layout variant and colors IntelHUD publishes.
const hudStore = useHudStore();
const { hud } = storeToRefs(hudStore);
// The corners and edges render from mount, before IntelHUD presents them:
// the panel layout controllers register them as obstacles synchronously,
// right after IntelHUD is built.
const EMPTY = Object.freeze({ vessel: {}, sensor: [], recShown: null });
const view = computed(() => hud.value ?? EMPTY);

const clockZone = ref(readClockZone());
const clockMenuOpen = ref(false);
const localOffset = localUtcOffsetLabel();
const displayTimestamp = computed(() => {
  const raw = view.value.timestamp;
  if (!raw) return '';
  return clockZone.value === 'local' ? formatLocalFromUtcStamp(raw) : raw;
});
function selectClockZone(zone) {
  clockZone.value = zone === 'local' ? 'local' : 'utc';
  clockMenuOpen.value = false;
  try {
    globalThis.localStorage?.setItem(CLOCK_ZONE_KEY, clockZone.value);
  } catch {
    // ignore storage errors
  }
}
function onDocPointerDown(event) {
  if (!clockMenuOpen.value) return;
  if (event.target?.closest?.('.hud-clock-wrap')) return;
  clockMenuOpen.value = false;
}
// Whether the HUD is on screen: a stylesheet can give #intel-hud or a parent
// `display: none` (the Cockpit does). IntelHUD does no readout work while it
// is not, and shows current readouts as soon as it is again. A resize
// observer reports the box appearing and going; it runs after layout, so
// asking for the box costs no extra layout.
const root = ref(null);
let observer = null;
onMounted(() => {
  globalThis.document?.addEventListener('pointerdown', onDocPointerDown);
  const el = root.value;
  const Observer = el?.ownerDocument?.defaultView?.ResizeObserver;
  // Without one there is no telling: the HUD works as if displayed.
  if (!Observer) {
    hudStore.setDisplayed(true);
    return;
  }
  observer = new Observer(() =>
    hudStore.setDisplayed(el.getClientRects().length > 0),
  );
  observer.observe(el);
});
// A view that goes leaves the HUD at rest until a mounted view reports it
// displayed.
onBeforeUnmount(() => {
  globalThis.document?.removeEventListener('pointerdown', onDocPointerDown);
  observer?.disconnect();
  observer = null;
  hudStore.setDisplayed(false);
});
</script>

<template>
  <div
    id="intel-hud"
    ref="root"
    :class="{ active: hud?.active }"
    v-root-class="{
      'hud-minimal-active': Boolean(hud?.active) && hud?.variant === 'minimal',
      'hud-tactical-active':
        Boolean(hud?.active) && hud?.variant === 'tactical',
    }"
    :data-variant="hud?.variant"
    :data-hud-style="hud?.style"
    :data-time-state="hud?.timeState"
    :data-caret="hud?.caret"
    :data-recording="hud?.recording ? 'on' : undefined"
    :data-identity-accent="hud?.identityAccent ? 'on' : undefined"
    :style="hud?.colors ?? undefined"
  >
    <div class="hud-sonar" aria-hidden="true"></div>
    <div class="hud-corner hud-top-left">
      <div class="hud-bracket">┌</div>
      <div class="hud-content">
        <div class="hud-readout">
          <div class="hud-classification">
            <span class="hud-clearance-tier">{{ view.classification }}</span><template v-if="view.system">{{ ' ' }}<span class="hud-clearance-sep" aria-hidden="true">//</span>{{ ' ' }}<span class="hud-clearance-handle">{{ view.system }}</span></template>
          </div>
        </div>
        <div class="hud-summary-wrap">
          <div v-if="view.wherePrimary" class="hud-readout">
            <div class="hud-where" id="hud-where">
              <span class="hud-where-primary">{{ view.wherePrimary }}</span><span v-if="view.whereSecondary" class="hud-where-secondary">{{ ' · ' }}{{ view.whereSecondary }}</span>
            </div>
          </div>
          <div class="hud-readout"><div class="hud-summary" id="hud-summary" v-text-data="view.summary"></div></div>
        </div>
      </div>
    </div>
    <div class="hud-corner hud-top-right">
      <div class="hud-content" style="text-align: right">
        <div class="hud-readout">
          <div class="hud-rec">
            <span id="hud-rec-dot" :style="view.recShown === null ? undefined : { visibility: view.recShown ? 'visible' : 'hidden' }">●</span><template v-if="view.rec">{{ ' ' }}<span class="hud-rec-label">{{ view.rec }}</span>{{ '  ' }}</template><span class="hud-clock-wrap"><button type="button" class="hud-clock-btn" :aria-expanded="String(clockMenuOpen)" :title="t('Switch clock timezone (Local / UTC)')" @click.stop="clockMenuOpen = !clockMenuOpen"><span id="hud-timestamp" v-text-data="displayTimestamp"></span></button><span v-if="clockMenuOpen" class="hud-clock-menu" role="menu"><button type="button" role="menuitemradio" class="hud-clock-opt" :class="{ 'is-active': clockZone === 'utc' }" :aria-checked="String(clockZone === 'utc')" @click="selectClockZone('utc')">UTC (Z)</button><button type="button" role="menuitemradio" class="hud-clock-opt" :class="{ 'is-active': clockZone === 'local' }" :aria-checked="String(clockZone === 'local')" @click="selectClockZone('local')">{{ t('Local time') }} ({{ localOffset }})</button></span></span>
          </div>
        </div>
        <div v-if="view.orbital" class="hud-readout"><div class="hud-orbital">{{ view.orbital }}</div></div>
      </div>
      <div class="hud-bracket">┐</div>
    </div>
    <div class="hud-corner hud-bottom-left">
      <div class="hud-bracket">└</div>
      <div class="hud-content">
        <div class="hud-readout"><div id="hud-mgrs" v-text-data="view.mgrs"></div></div>
        <div class="hud-readout"><div id="hud-latlon" v-text-data="view.latlon"></div></div>
      </div>
    </div>
    <div class="hud-corner hud-bottom-right">
      <div class="hud-content" style="text-align: right">
        <div class="hud-readout"><div id="hud-gsd" v-text-data="view.gsd"></div></div>
        <div class="hud-readout"><div id="hud-alt" v-text-data="view.alt"></div></div>
        <div class="hud-readout"><div id="hud-ais-vessel" :class="['hud-ais-vessel', { active: view.vessel.active }]" v-text-data="view.vessel.text"></div></div>
      </div>
      <div class="hud-bracket">┘</div>
    </div>
    <div class="hud-edge hud-left-edge">
      <div class="hud-readout"><div id="hud-coll" v-text-data="view.coll"></div></div>
      <div class="hud-readout"><div id="hud-ona" v-text-data="view.ona"></div></div>
    </div>
    <div class="hud-edge hud-right-edge">
      <div v-for="line in view.sensor" :key="line" class="hud-readout"><div>{{ line }}</div></div>
    </div>
    <div class="hud-bottom-bar">
      <span class="hud-readout"><span id="hud-bottom-line" v-text-data="view.bottom"></span></span>
    </div>
  </div>
</template>
