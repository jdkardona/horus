<script setup>
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  watch,
  watchEffect,
} from 'vue';
import { formatNumber, t } from '../../i18n/index.js';
import UiButton from '../kit/UiButton.vue';

// Visual gap between the top of #ucdp-timeline and the bottom of #command-dock.
const TIMELINE_DOCK_GAP_PX = 18;

// Floating bottom temporal bar for the UCDP Colombia layer:
//  - Top strip: mode toggle (Month / Year), year picker (in Month mode),
//    metric toggle (Events / Fatalities) and chart collapse toggle.
//  - Middle rectangle: interactive bar chart aligned 1:1 over the axis.
//  - Bottom axis: range slider + temporal labels (Jan–Dec or 1989–2024).
// Pure presentation: reads `view` from getRowControls().ucdp and communicates
// exclusively through `onParams`.
const props = defineProps({
  view: { type: Object, default: null },
  onParams: { type: Function, default: () => {} },
});

const timelineEl = ref(null);
const compact = ref(false);
const hoveredIdx = ref(-1);

const series = computed(() => props.view?.series ?? null);
const params = computed(() => props.view?.params ?? {});
const stats = computed(() => props.view?.stats ?? {});
const years = computed(() => props.view?.years ?? []);
const violenceTypes = computed(() => props.view?.violenceTypes ?? []);
const buckets = computed(() => series.value?.buckets ?? []);
const mode = computed(() => params.value.mode || 'year');
const metric = computed(() => params.value.metric || 'events');
const visible = computed(() => Boolean(props.view && buckets.value.length));

const activeIndex = computed(() => {
  const idx = series.value?.activeIndex ?? 0;
  return Math.max(0, Math.min(buckets.value.length - 1, idx));
});

const maxValue = computed(() => Math.max(1, series.value?.maxValue || 0));

const hoveredBucket = computed(() =>
  hoveredIdx.value >= 0 ? (buckets.value[hoveredIdx.value] ?? null) : null,
);

const activeBucket = computed(() => buckets.value[activeIndex.value] ?? null);

const readoutBucket = computed(() => hoveredBucket.value || activeBucket.value);

const activePeriodTitle = computed(() => {
  const b = readoutBucket.value;
  if (!b) return props.view?.periodLabel || '';
  return mode.value === 'month' ? `${t(b.label)} ${b.year}` : String(b.year);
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
  if (!next.length) return;
  props.onParams({ violenceTypes: next });
}

let resizeObserver = null;
let disposed = false;

function clearMeasuredLift() {
  const root = globalThis.document?.documentElement;
  root?.style?.removeProperty('--ucdp-timeline-lift');
}

function syncMeasuredLift() {
  const root = globalThis.document?.documentElement;
  const el = timelineEl.value;
  if (disposed || !root?.style || !visible.value || !el) {
    clearMeasuredLift();
    return;
  }
  const rectHeight =
    typeof el.getBoundingClientRect === 'function'
      ? el.getBoundingClientRect().height
      : 0;
  const height = rectHeight || el.offsetHeight || 0;
  if (height > 0) {
    root.style.setProperty(
      '--ucdp-timeline-lift',
      `${Math.ceil(height) + TIMELINE_DOCK_GAP_PX}px`,
    );
  } else {
    clearMeasuredLift();
  }
}

// Keep root classes in sync so #command-dock and credits lift smoothly above
// the floating timeline bar without colliding with #world-timeline.
function syncRootClasses(isShown, isCompact) {
  const root = globalThis.document?.documentElement;
  if (!root) return;
  root.classList.toggle('has-ucdp-timeline', Boolean(isShown));
  root.classList.toggle(
    'has-ucdp-timeline-compact',
    Boolean(isShown && isCompact),
  );
  if (!isShown) clearMeasuredLift();
}

watchEffect(() => {
  syncRootClasses(visible.value, compact.value);
});

watch(
  [timelineEl, visible, compact, mode],
  async ([el, isShown]) => {
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (disposed || !isShown || !el) {
      clearMeasuredLift();
      return;
    }
    await nextTick();
    if (disposed || !visible.value || timelineEl.value !== el) return;
    syncMeasuredLift();
    if (typeof globalThis.ResizeObserver === 'function') {
      resizeObserver = new globalThis.ResizeObserver(() => {
        syncMeasuredLift();
      });
      resizeObserver.observe(el);
    }
  },
  { flush: 'post', immediate: true },
);

onBeforeUnmount(() => {
  disposed = true;
  resizeObserver?.disconnect();
  resizeObserver = null;
  syncRootClasses(false, false);
  clearMeasuredLift();
});

function barHeightPct(bucket) {
  if (!bucket || bucket.value <= 0) return 0;
  return Math.max(4, Math.round((bucket.value / maxValue.value) * 1000) / 10);
}

function showAxisTick(bucket, index) {
  if (mode.value === 'month') return true;
  if (index === 0 || index === buckets.value.length - 1) return true;
  return bucket.year % 5 === 0;
}

function selectBucket(bucket) {
  if (!bucket) return;
  if (mode.value === 'month') {
    props.onParams({ mode: 'month', year: bucket.year, month: bucket.month });
  } else {
    props.onParams({ mode: 'year', year: bucket.year });
  }
}

function onSliderInput(event) {
  const idx = Number(event.target.value);
  if (!Number.isInteger(idx)) return;
  selectBucket(buckets.value[idx]);
}

function stepPeriod(delta) {
  const next = activeIndex.value + delta;
  if (next < 0 || next >= buckets.value.length) return;
  selectBucket(buckets.value[next]);
}

function setMode(nextMode) {
  if (nextMode === mode.value) return;
  hoveredIdx.value = -1;
  props.onParams({ mode: nextMode });
}

function setMetric(nextMetric) {
  if (nextMetric === metric.value) return;
  props.onParams({ metric: nextMetric });
}

function onYearSelect(event) {
  const nextYear = Number(event.target.value);
  if (!Number.isInteger(nextYear)) return;
  props.onParams({ year: nextYear });
}
</script>

<template>
  <section
    v-if="visible"
    id="ucdp-timeline"
    ref="timelineEl"
    class="ucdp-timeline"
    :class="{ 'is-compact': compact }"
    :aria-label="t('Colombia Conflict timeline')"
  >
    <header class="ucdp-timeline__bar">
      <div class="ucdp-timeline__title">
        <span class="ucdp-timeline__kicker">{{ t('Conflict') }}</span>
        <strong class="ucdp-timeline__period" data-ucdp-period>
          {{ activePeriodTitle }}
        </strong>
        <span v-if="readoutBucket" class="ucdp-timeline__counts">
          {{ formatNumber(readoutBucket.events) }} {{ t('events') }} ·
          <template v-if="metric === 'military'">
            {{ formatNumber(readoutBucket.military ?? 0) }}
            {{ t('military fatalities') }}
          </template>
          <template v-else>
            {{ formatNumber(readoutBucket.fatalities) }} {{ t('fatalities') }}
          </template>
        </span>
      </div>

      <div class="ucdp-timeline__controls">
        <div
          class="ucdp-timeline__seg"
          role="group"
          :aria-label="t('Time granularity')"
        >
          <button
            type="button"
            class="ucdp-timeline__seg-btn"
            :class="{ 'is-active': mode === 'month' }"
            :aria-pressed="String(mode === 'month')"
            data-ucdp-mode="month"
            @click="setMode('month')"
          >
            {{ t('Month') }}
          </button>
          <button
            type="button"
            class="ucdp-timeline__seg-btn"
            :class="{ 'is-active': mode === 'year' }"
            :aria-pressed="String(mode === 'year')"
            data-ucdp-mode="year"
            @click="setMode('year')"
          >
            {{ t('Year') }}
          </button>
        </div>

        <select
          v-if="mode === 'month' && years.length"
          class="ucdp-timeline__year-select"
          :aria-label="t('Select year')"
          :value="params.year"
          data-ucdp-year-select
          @change="onYearSelect"
        >
          <option v-for="y in years" :key="y" :value="y">{{ y }}</option>
        </select>

        <div
          class="ucdp-timeline__seg"
          role="group"
          :aria-label="t('Chart metric')"
        >
          <button
            type="button"
            class="ucdp-timeline__seg-btn"
            :class="{ 'is-active': metric === 'events' }"
            :aria-pressed="String(metric === 'events')"
            data-ucdp-metric="events"
            @click="setMetric('events')"
          >
            {{ t('Events') }}
          </button>
          <button
            type="button"
            class="ucdp-timeline__seg-btn"
            :class="{ 'is-active': metric === 'fatalities' }"
            :aria-pressed="String(metric === 'fatalities')"
            data-ucdp-metric="fatalities"
            @click="setMetric('fatalities')"
          >
            {{ t('Fatalities') }}
          </button>
          <button
            type="button"
            class="ucdp-timeline__seg-btn"
            :class="{ 'is-active': metric === 'military' }"
            :aria-pressed="String(metric === 'military')"
            data-ucdp-metric="military"
            @click="setMetric('military')"
          >
            {{ t('Military fatalities') }}
          </button>
        </div>

        <UiButton
          size="compact"
          variant="action"
          class="ucdp-timeline__collapse"
          :aria-expanded="String(!compact)"
          :label="compact ? t('Show chart') : t('Hide chart')"
          :title="compact ? t('Show chart') : t('Hide chart')"
          data-ucdp-toggle-chart
          @click="compact = !compact"
        >
          {{ compact ? '▴' : '▾' }}
        </UiButton>
      </div>
    </header>

    <!-- Bar chart rectangle seated directly above the temporal axis -->
    <div
      v-if="!compact"
      class="ucdp-timeline__chart"
      role="group"
      :aria-label="
        metric === 'military'
          ? t('Military fatalities per period')
          : metric === 'fatalities'
            ? t('Fatalities per period')
            : t('Events per period')
      "
      @mouseleave="hoveredIdx = -1"
    >
      <span class="ucdp-timeline__max" aria-hidden="true">
        {{ formatNumber(series.maxValue) }}
      </span>
      <div
        class="ucdp-timeline__bars"
        :style="{ '--ucdp-cols': buckets.length }"
      >
        <button
          v-for="(bucket, idx) in buckets"
          :key="bucket.key"
          type="button"
          class="ucdp-timeline__bar-col"
          :class="{
            'is-active': bucket.active,
            'is-hovered': hoveredIdx === idx,
          }"
          :title="`${mode === 'month' ? t(bucket.label) + ' ' + bucket.year : bucket.label}: ${formatNumber(bucket.events)} ${t('events')}, ${formatNumber(bucket.fatalities)} ${t('fatalities')}, ${formatNumber(bucket.military ?? 0)} ${t('military fatalities')}`"
          :aria-label="`${mode === 'month' ? t(bucket.label) + ' ' + bucket.year : bucket.label}: ${formatNumber(bucket.value)}`"
          :aria-pressed="String(bucket.active)"
          :data-ucdp-bar="bucket.key"
          @mouseenter="hoveredIdx = idx"
          @focus="hoveredIdx = idx"
          @blur="hoveredIdx = -1"
          @click="selectBucket(bucket)"
        >
          <span
            class="ucdp-timeline__bar-fill"
            :style="{ height: `${barHeightPct(bucket)}%` }"
          ></span>
        </button>
      </div>
    </div>

    <!-- Synchronized temporal slider + labels axis -->
    <div class="ucdp-timeline__axis">
      <button
        type="button"
        class="ucdp-timeline__step"
        :disabled="activeIndex <= 0"
        :aria-label="t('Previous period')"
        data-ucdp-prev
        @click="stepPeriod(-1)"
      >
        ‹
      </button>

      <div class="ucdp-timeline__track">
        <input
          type="range"
          class="ucdp-timeline__slider"
          :min="0"
          :max="Math.max(0, buckets.length - 1)"
          :step="1"
          :value="activeIndex"
          :aria-label="
            mode === 'month'
              ? t('Slide through months of {year}', { year: params.year })
              : t('Slide through years')
          "
          data-ucdp-slider
          @input="onSliderInput"
        />
        <div
          class="ucdp-timeline__ticks"
          :style="{ '--ucdp-cols': buckets.length }"
          aria-hidden="true"
        >
          <span
            v-for="(bucket, idx) in buckets"
            :key="`tick:${bucket.key}`"
            class="ucdp-timeline__tick"
            :class="{
              'is-active': bucket.active,
              'is-labelled': showAxisTick(bucket, idx),
            }"
          >
            {{
              showAxisTick(bucket, idx)
                ? mode === 'month'
                  ? t(bucket.label)
                  : bucket.label
                : ''
            }}
          </span>
        </div>
      </div>

      <button
        type="button"
        class="ucdp-timeline__step"
        :disabled="activeIndex >= buckets.length - 1"
        :aria-label="t('Next period')"
        data-ucdp-next
        @click="stepPeriod(1)"
      >
        ›
      </button>
    </div>

    <div
      v-if="!compact && violenceTypes.length"
      class="ucdp-timeline__legend"
      role="group"
      :aria-label="t('Type of violence')"
    >
      <button
        v-for="vt in violenceTypes"
        :key="vt.code"
        type="button"
        class="ucdp-timeline__legend-item"
        :class="{ 'is-active': isTypeActive(vt.code) }"
        :style="{ '--ucdp-color': vt.color }"
        :aria-pressed="String(isTypeActive(vt.code))"
        :title="t(vt.label)"
        @click="toggleViolenceType(vt.code)"
      >
        <svg
          v-if="vt.icon"
          viewBox="0 0 16 16"
          width="11"
          height="11"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path :d="vt.icon" />
        </svg>
        <span class="ucdp-timeline__legend-dot" aria-hidden="true"></span>
        <span>{{ t(vt.shortLabel) }}</span>
      </button>
    </div>
  </section>
</template>
