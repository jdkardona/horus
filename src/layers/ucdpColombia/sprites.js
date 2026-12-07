/**
 * @module layers/ucdpColombia/sprites
 * @description Cached canvas sprites for UCDP Colombia solitary event markers
 * (distinct icon + hue per `type_of_violence`) and interactive cluster count
 * badges. Returned as data URLs so the renderer keeps one texture per look.
 */

import { violenceTypeInfo } from './model.js';

const CANVAS = 64;
const BODY = 50;
const INK = 'rgba(14, 18, 26, 0.9)';
const SELECTED = '#64d8f5';
const HOVER = '#f2f5f8';

/** Canvas pixels per logical disc pixel. */
export const SPRITE_SCALE = CANVAS / BODY;

const cache = new Map();

/**
 * Paint a solitary UCDP event marker centred at `(cx, cy)`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} typeOfViolence 1 | 2 | 3
 * @param {number} cx
 * @param {number} cy
 * @param {number} body
 */
export function paintEventMarker(ctx, typeOfViolence, cx, cy, body) {
  const style = violenceTypeInfo(typeOfViolence);
  const k = body / BODY;
  const r = body / 2;

  // Outer dark rim keeps markers legible over bright terrain or heat cores.
  ctx.beginPath();
  ctx.arc(cx, cy, r + 1.5 * k, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.85)';
  ctx.fill();

  // Dark glass fill matching Horus/GEV HUD tokens.
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = INK;
  ctx.fill();

  // Coloured violence-type ring.
  ctx.beginPath();
  ctx.arc(cx, cy, r - 2.4 * k, 0, Math.PI * 2);
  ctx.lineWidth = 3.8 * k;
  ctx.strokeStyle = style.color;
  ctx.stroke();

  // Distinct 16x16 SVG silhouette per type_of_violence.
  const icon = body * 0.52;
  ctx.save();
  ctx.translate(cx - icon / 2, cy - icon / 2);
  ctx.scale(icon / 16, icon / 16);
  const path = new Path2D(style.icon);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.85;
  ctx.strokeStyle = style.color;
  if (style.solid) {
    ctx.fillStyle = style.color;
    ctx.fill(path);
  } else {
    ctx.stroke(path);
  }
  ctx.restore();
}

/**
 * Cached data URL for a solitary UCDP event icon, or `null` when no canvas is
 * available (e.g. headless unit tests).
 * @param {{typeOfViolence: number, selected?: boolean, hovered?: boolean}} look
 * @returns {string|null}
 */
export function eventMarkerSprite({
  typeOfViolence,
  selected = false,
  hovered = false,
}) {
  const code = violenceTypeInfo(typeOfViolence).code;
  const key = `ev|${code}|${selected ? 1 : 0}|${hovered ? 1 : 0}`;
  if (cache.has(key)) return cache.get(key);

  const canvas = globalThis.document?.createElement?.('canvas');
  const ctx = canvas?.getContext?.('2d');
  if (!ctx || typeof globalThis.Path2D !== 'function') return null;

  canvas.width = canvas.height = CANVAS;
  const c = CANVAS / 2;
  paintEventMarker(ctx, code, c, c, BODY);

  if (selected || hovered) {
    ctx.beginPath();
    ctx.arc(c, c, CANVAS / 2 - 2, 0, Math.PI * 2);
    ctx.lineWidth = selected ? 3.5 : 2.2;
    ctx.strokeStyle = selected ? SELECTED : HOVER;
    ctx.stroke();
  }

  const url = canvas.toDataURL('image/png');
  cache.set(key, url);
  return url;
}

/** Compute logical badge diameter (CSS px) for a cluster of `count` events. */
export function clusterPixelSize(count) {
  const n = Math.max(2, Number(count) || 2);
  return Math.round(Math.min(44, 28 + Math.log2(n) * 2.4));
}

/**
 * Cached data URL for an interactive cluster count badge, rimmed in the
 * colour of its dominant `type_of_violence`.
 * @param {{count: number, dominantType: number, selected?: boolean}} options
 * @returns {string|null}
 */
export function clusterBadgeSprite({ count, dominantType, selected = false }) {
  const style = violenceTypeInfo(dominantType);
  const text = count > 999 ? '999+' : String(count);
  const key = `cl|${text}|${style.code}|${selected ? 1 : 0}`;
  if (cache.has(key)) return cache.get(key);

  const canvas = globalThis.document?.createElement?.('canvas');
  const ctx = canvas?.getContext?.('2d');
  if (!ctx) return null;

  canvas.width = canvas.height = CANVAS;
  const c = CANVAS / 2;
  const r = BODY / 2;

  // Soft translucent outer halo so clusters read cleanly over the heatmap.
  ctx.beginPath();
  ctx.arc(c, c, r + 5.5, 0, Math.PI * 2);
  ctx.fillStyle = `${style.color}2e`;
  ctx.fill();

  // Dark backing disc.
  ctx.beginPath();
  ctx.arc(c, c, r + 1.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.82)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(c, c, r, 0, Math.PI * 2);
  ctx.fillStyle = INK;
  ctx.fill();

  // Dominant violence-type rim.
  ctx.beginPath();
  ctx.arc(c, c, r - 2.4, 0, Math.PI * 2);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = style.color;
  ctx.stroke();

  if (selected) {
    ctx.beginPath();
    ctx.arc(c, c, CANVAS / 2 - 2, 0, Math.PI * 2);
    ctx.lineWidth = 3;
    ctx.strokeStyle = SELECTED;
    ctx.stroke();
  }

  // Crisp monospace count centred inside the badge.
  const fontSize =
    text.length >= 4
      ? 14
      : text.length === 3
        ? 17
        : text.length === 2
          ? 20
          : 22;
  ctx.fillStyle = '#f2f5f8';
  ctx.font = `700 ${fontSize}px ui-monospace, "JetBrains Mono", Menlo, monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, c, c + 1);

  const url = canvas.toDataURL('image/png');
  cache.set(key, url);
  return url;
}
